import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { loadSession } from "./auth.js";
import { withUserTransaction } from "./tenant-context.js";

function clean(value: unknown, max: number): string { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function slugify(value: string): string { return value.normalize("NFKD").toLocaleLowerCase("en").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80); }

export async function registerPortfolioRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/portfolio/profile", async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const data = await withUserTransaction(pool, user.id, async client => {
      const p = await client.query("SELECT id, title, slug, introduction, visibility, status, published_at, created_at, updated_at FROM applicant_portfolios WHERE applicant_user_id = $1", [user.id]);
      if (!p.rowCount) return null;
      const items = await client.query("SELECT id, title, item_type, description, external_url, display_order, created_at, updated_at FROM applicant_portfolio_items WHERE portfolio_id = $1 AND applicant_user_id = $2 ORDER BY display_order, created_at", [p.rows[0].id, user.id]);
      return { ...p.rows[0], items: items.rows };
    });
    return reply.send({ portfolio: data });
  });

  app.put<{ Body: { title: string; slug?: string; introduction?: string; visibility?: "private" | "public"; status?: "draft" | "published" } }>("/portfolio/profile", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { body: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", minLength: 1, maxLength: 160 }, slug: { type: "string", minLength: 3, maxLength: 80 }, introduction: { type: "string", maxLength: 3000 }, visibility: { type: "string", enum: ["private","public"] }, status: { type: "string", enum: ["draft","published"] } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const title = clean(request.body.title, 160);
    const slug = slugify(clean(request.body.slug || title, 160));
    const visibility = request.body.visibility ?? "private";
    const status = request.body.status ?? "draft";
    if (!title || slug.length < 3) return reply.code(400).send({ error: "Add a title and a share name with at least three letters or numbers." });
    if (status === "published" && visibility !== "public") return reply.code(400).send({ error: "A portfolio must be public before it can be published." });
    try {
      const portfolio = await withUserTransaction(pool, user.id, async client => {
        const result = await client.query(
          "INSERT INTO applicant_portfolios (applicant_user_id, title, slug, introduction, visibility, status, published_at) VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6 = 'published' THEN now() ELSE NULL END) ON CONFLICT (applicant_user_id) DO UPDATE SET title=EXCLUDED.title, slug=EXCLUDED.slug, introduction=EXCLUDED.introduction, visibility=EXCLUDED.visibility, status=EXCLUDED.status, published_at=CASE WHEN EXCLUDED.status='published' THEN COALESCE(applicant_portfolios.published_at, now()) ELSE NULL END, updated_at=now() RETURNING id,title,slug,introduction,visibility,status,published_at,created_at,updated_at",
          [user.id,title,slug,clean(request.body.introduction,3000),visibility,status]
        );
        return result.rows[0];
      });
      return reply.send({ portfolio });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") return reply.code(409).send({ error: "That portfolio share name is already in use. Choose another." });
      throw error;
    }
  });

  app.post<{ Body: { title: string; itemType: string; description?: string; externalUrl?: string; displayOrder?: number } }>("/portfolio/items", {
    schema: { body: { type: "object", additionalProperties: false, required: ["title","itemType"], properties: { title: { type: "string", minLength: 1, maxLength: 180 }, itemType: { type: "string", enum: ["project","experience","certificate","education","link","achievement"] }, description: { type: "string", maxLength: 4000 }, externalUrl: { type: "string", maxLength: 2048 }, displayOrder: { type: "integer", minimum: 0, maximum: 10000 } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    if (request.body.externalUrl && !/^https?:\/\/[^\s]+$/i.test(request.body.externalUrl)) return reply.code(400).send({ error: "Portfolio links must use a valid HTTP or HTTPS URL." });
    const item = await withUserTransaction(pool, user.id, async client => {
      const p = await client.query("SELECT id FROM applicant_portfolios WHERE applicant_user_id=$1", [user.id]);
      if (!p.rowCount) return null;
      const result = await client.query(
        "INSERT INTO applicant_portfolio_items (portfolio_id, applicant_user_id, title, item_type, description, external_url, display_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,title,item_type,description,external_url,display_order,created_at",
        [p.rows[0].id,user.id,clean(request.body.title,180),request.body.itemType,clean(request.body.description,4000),request.body.externalUrl || null,request.body.displayOrder ?? 0]
      );
      return result.rows[0];
    });
    if (!item) return reply.code(409).send({ error: "Create your portfolio before adding entries." });
    return reply.code(201).send({ item });
  });

  app.patch<{ Params: { itemId: string }; Body: { title?: string; itemType?: string; description?: string; externalUrl?: string; clearExternalUrl?: boolean; displayOrder?: number } }>("/portfolio/items/:itemId", {
    schema: {
      params: { type: "object", required: ["itemId"], properties: { itemId: { type: "string", format: "uuid" } } },
      body: { type: "object", additionalProperties: false, minProperties: 1, properties: { title: { type: "string", minLength: 1, maxLength: 180 }, itemType: { type: "string", enum: ["project","experience","certificate","education","link","achievement"] }, description: { type: "string", maxLength: 4000 }, externalUrl: { type: "string", maxLength: 2048 }, clearExternalUrl: { type: "boolean" }, displayOrder: { type: "integer", minimum: 0, maximum: 10000 } } }
    }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    if (request.body.externalUrl && !/^https?:\/\/[^\s]+$/i.test(request.body.externalUrl)) return reply.code(400).send({ error: "Portfolio links must use a valid HTTP or HTTPS URL." });
    const result = await withUserTransaction(pool, user.id, async client => client.query(
      "UPDATE applicant_portfolio_items SET title=COALESCE($3,title),item_type=COALESCE($4,item_type),description=COALESCE($5,description),external_url=CASE WHEN $6 THEN NULL WHEN $7 IS NOT NULL THEN $7 ELSE external_url END,display_order=COALESCE($8,display_order),updated_at=now() WHERE id=$1 AND applicant_user_id=$2 RETURNING id,title,item_type,description,external_url,display_order,updated_at",
      [request.params.itemId,user.id,request.body.title?clean(request.body.title,180):null,request.body.itemType??null,request.body.description===undefined?null:clean(request.body.description,4000),request.body.clearExternalUrl??false,request.body.externalUrl||null,request.body.displayOrder??null]
    ));
    if (!result.rowCount) return reply.code(404).send({ error: "Portfolio item not found." });
    return reply.send({ item: result.rows[0] });
  });

  app.delete<{ Params: { itemId: string } }>("/portfolio/items/:itemId", {
    schema: { params: { type: "object", required: ["itemId"], properties: { itemId: { type: "string", format: "uuid" } } } }
  }, async (request, reply) => {
    const user = await loadSession(pool, request);
    if (!user) return reply.code(401).send({ error: "Authentication required." });
    const deleted = await withUserTransaction(pool, user.id, async client => client.query("DELETE FROM applicant_portfolio_items WHERE id=$1 AND applicant_user_id=$2 RETURNING id", [request.params.itemId,user.id]));
    if (!deleted.rowCount) return reply.code(404).send({ error: "Portfolio item not found." });
    return reply.code(204).send();
  });

  app.get<{ Params: { slug: string } }>("/portfolio/public/:slug", {
    schema: { params: { type: "object", required: ["slug"], properties: { slug: { type: "string", minLength: 3, maxLength: 80 } } } }
  }, async (request, reply) => {
    const data = await pool.query(
      "SELECT p.title,p.slug,p.introduction,p.published_at,i.title AS item_title,i.item_type,i.description,i.external_url,i.display_order FROM applicant_portfolios p LEFT JOIN applicant_portfolio_items i ON i.portfolio_id=p.id AND i.applicant_user_id=p.applicant_user_id WHERE p.slug=$1 AND p.visibility='public' AND p.status='published' ORDER BY i.display_order,i.created_at",
      [request.params.slug]
    );
    if (!data.rowCount) return reply.code(404).send({ error: "Public portfolio not found." });
    const first = data.rows[0];
    return reply.send({ portfolio: { title: first.title, slug: first.slug, introduction: first.introduction, publishedAt: first.published_at, items: data.rows.filter(row => row.item_title).map(row => ({ title: row.item_title, type: row.item_type, description: row.description, externalUrl: row.external_url, displayOrder: row.display_order })) } });
  });
}
