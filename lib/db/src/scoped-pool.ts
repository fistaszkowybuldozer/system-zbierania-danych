import pg from "pg";
import { workspaceContext, type WorkspaceContext } from "./workspace-context";

async function configure(client: pg.PoolClient, scope: WorkspaceContext) {
  await client.query("SET LOCAL ROLE workspace_runtime");
  await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)",
    [scope.userId, String(scope.workspaceId)]);
}

/**
 * Every scoped statement runs as a non-owner database role. Transaction-local
 * settings cannot leak between pooled connections, even on errors or cancellation.
 * Drizzle transactions retain their connection and configure it just after BEGIN.
 */
export function scopedPool(pool: pg.Pool): pg.Pool {
  return new Proxy(pool, {
    get(target, prop) {
      if (prop === "query") return async (...args: unknown[]) => {
        const scope = workspaceContext.getStore();
        if (!scope) return Reflect.apply(target.query, target, args);
        const client = await target.connect();
        try {
          await client.query("BEGIN");
          await configure(client, scope);
          const result = await Reflect.apply(client.query, client, args);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      };
      if (prop === "connect") return async () => {
        const client = await target.connect();
        const scope = workspaceContext.getStore();
        if (!scope) return client;
        return new Proxy(client, {
          get(connection, key) {
            if (key === "query") return async (...args: unknown[]) => {
              const result = await Reflect.apply(connection.query, connection, args);
              const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
              if (/^begin\b/i.test(text ?? "")) await configure(connection, scope);
              return result;
            };
            const value = Reflect.get(connection, key);
            return typeof value === "function" ? value.bind(connection) : value;
          },
        });
      };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
