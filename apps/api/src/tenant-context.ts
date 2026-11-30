import type { Pool, PoolClient } from "pg";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Run tenant-scoped database work with a transaction-local authenticated user.
 * The user ID must come from a verified server-side session, never request input.
 * All tenant queries in the callback must use the provided client, not Pool.query.
 */
export type UserTransactionOptions = { isMasterOwner?: boolean };

export async function withUserTransaction<T>(
  pool: Pool,
  authenticatedUserId: string,
  operation: (client: PoolClient) => Promise<T>,
  options: UserTransactionOptions = {}
): Promise<T> {
  if (!UUID_PATTERN.test(authenticatedUserId)) {
    throw new Error("A valid authenticated user ID is required.");
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query(
      "SELECT set_config('app.current_user_id', $1, true), set_config('app.is_master_owner', $2, true)",
      [authenticatedUserId, options.isMasterOwner ? "true" : "false"]
    );
    const result = await operation(client);
    await client.query("COMMIT");
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original operation error; the client is released below.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}
