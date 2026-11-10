import { AsyncLocalStorage } from "node:async_hooks";

export type WorkspaceContext = { userId: string; workspaceId: number };
export const workspaceContext = new AsyncLocalStorage<WorkspaceContext>();
// Drizzle builders are lazy thenables. Await them INSIDE the context; returning
// a builder for a caller to await later would execute it outside authorization.
export const runInWorkspace = <T>(context: WorkspaceContext, work: () => T | PromiseLike<T>): Promise<T> =>
  workspaceContext.run(context, async () => await work());
