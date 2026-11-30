-- FutureChange Stage B: applicant-owned portfolio with explicit public publishing.
CREATE TABLE applicant_portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'My Portfolio' CHECK (length(title) BETWEEN 1 AND 160),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 3 AND 80),
  introduction text NOT NULL DEFAULT '' CHECK (length(introduction) <= 3000),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, applicant_user_id),
  CHECK ((status = 'published' AND visibility = 'public' AND published_at IS NOT NULL) OR status = 'draft')
);
CREATE TABLE applicant_portfolio_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id uuid NOT NULL,
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  item_type text NOT NULL CHECK (item_type IN ('project','experience','certificate','education','link','achievement')),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  external_url text CHECK (external_url IS NULL OR external_url ~ '^https?://'),
  display_order integer NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (portfolio_id, applicant_user_id) REFERENCES applicant_portfolios(id, applicant_user_id) ON DELETE CASCADE
);
CREATE INDEX idx_portfolio_items_owner_order ON applicant_portfolio_items(applicant_user_id, portfolio_id, display_order, created_at);
COMMENT ON TABLE applicant_portfolios IS 'Applicant-owned portfolio. Public exposure requires explicit public visibility and published status.';
COMMENT ON TABLE applicant_portfolio_items IS 'Applicant-owned portfolio entries; public queries return items only through a published public portfolio.';
