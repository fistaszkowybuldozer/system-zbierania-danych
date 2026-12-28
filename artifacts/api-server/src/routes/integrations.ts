import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  integrationAccessEventsTable,
  integrationCredentialsTable,
  runInWorkspace,
  workspaceMembersTable,
  type IntegrationScope,
} from "@workspace/db";
import recordsRouter from "./records";
import organizationRouter from "./organization";
import objectTypesRouter from "./objectTypes";
import documentVersionsRouter from "./documentVersions";
import documentAnalysesRouter from "./document-analyses";
import discussionRouter from "./discussion";
import { requireRole } from "../middlewares/auth";
import { logger } from "../lib/logger";
import mcpRouter, {
  getMcpResourceMetadataUrl,
  getMcpResourceUrl,
  verifyMcpAccessToken,
} from "./mcp";

const managementRouter: IRouter = Router();
export const integrationApiRouter: IRouter = Router();
const admin = requireRole(["administrator"]);
const RATE_LIMIT_PER_MINUTE = 120;
const MAX_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;
const uuidSchema = z.string().uuid();
const scopesSchema = z.array(z.enum([
  "records:read",
  "records:write",
  "files:download",
  "analysis:run",
])).min(1).max(4).refine((items) => new Set(items).size === items.length);
const createIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: scopesSchema,
  expiresAt: z.string().datetime({ offset: true }),
}).strict();

managementRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});
integrationApiRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

type IntegrationCredential = typeof integrationCredentialsTable.$inferSelect;

function publicCredential(row: IntegrationCredential) {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

managementRouter.get("/integrations", admin, async (req, res): Promise<void> => {
  const rows = await db.select().from(integrationCredentialsTable)
    .where(eq(integrationCredentialsTable.workspaceId, req.workspaceId!))
    .orderBy(desc(integrationCredentialsTable.createdAt));
  res.json(rows.map(publicCredential));
});

managementRouter.post("/integrations", admin, async (req, res): Promise<void> => {
  const input = createIntegrationSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: "Nieprawidłowa nazwa, zakresy lub data wygaśnięcia." });
    return;
  }
  const expiresAt = new Date(input.data.expiresAt);
  const remaining = expiresAt.getTime() - Date.now();
  if (remaining <= 0 || remaining > MAX_LIFETIME_MS) {
    res.status(400).json({ error: "Poświadczenie musi wygasnąć w ciągu najbliższych 365 dni." });
    return;
  }

  const id = randomUUID();
  const token = `int_${id}.${randomBytes(32).toString("base64url")}`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const [created] = await db.insert(integrationCredentialsTable).values({
    id,
    workspaceId: req.workspaceId!,
    createdBy: req.userId!,
    name: input.data.name,
    tokenHash,
    scopes: input.data.scopes as IntegrationScope[],
    expiresAt,
  }).returning();
  res.setHeader("Cache-Control", "no-store");
  res.status(201).json({ ...publicCredential(created), token });
});

managementRouter.post("/integrations/:id/revoke", admin, async (req, res): Promise<void> => {
  const id = uuidSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Nieprawidłowy identyfikator integracji." });
    return;
  }
  const [updated] = await db.update(integrationCredentialsTable)
    .set({ revokedAt: sql`coalesce(${integrationCredentialsTable.revokedAt}, now())` })
    .where(and(
      eq(integrationCredentialsTable.id, id.data),
      eq(integrationCredentialsTable.workspaceId, req.workspaceId!),
    ))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Nie znaleziono integracji." });
    return;
  }
  res.json(publicCredential(updated));
});

managementRouter.get("/integrations/:id/usage", admin, async (req, res): Promise<void> => {
  const id = uuidSchema.safeParse(req.params.id);
  const limit = z.coerce.number().int().min(1).max(100).default(50).safeParse(req.query.limit);
  if (!id.success || !limit.success) {
    res.status(400).json({ error: "Nieprawidłowy identyfikator lub limit." });
    return;
  }
  const [credential] = await db.select({ id: integrationCredentialsTable.id })
    .from(integrationCredentialsTable)
    .where(and(
      eq(integrationCredentialsTable.id, id.data),
      eq(integrationCredentialsTable.workspaceId, req.workspaceId!),
    ))
    .limit(1);
  if (!credential) {
    res.status(404).json({ error: "Nie znaleziono integracji." });
    return;
  }
  const rows = await db.select({
    occurredAt: integrationAccessEventsTable.occurredAt,
    method: integrationAccessEventsTable.method,
    operation: integrationAccessEventsTable.operation,
    statusCode: integrationAccessEventsTable.statusCode,
  }).from(integrationAccessEventsTable)
    .where(and(
      eq(integrationAccessEventsTable.integrationId, id.data),
      eq(integrationAccessEventsTable.workspaceId, req.workspaceId!),
    ))
    .orderBy(desc(integrationAccessEventsTable.occurredAt))
    .limit(limit.data);
  res.json(rows.map((row) => ({ ...row, occurredAt: row.occurredAt.toISOString() })));
});

function getRequiredScopes(method: string, path: string): IntegrationScope[] | null {
  if (path === "/mcp" && ["GET", "POST", "DELETE"].includes(method)) return [];
  const id = "[1-9]\\d*";
  const uuid = "[0-9a-f-]{36}";
  const is = (pattern: string) => new RegExp(`^${pattern}$`, "i").test(path);
  if (method === "GET" && (
    is("/records") || is(`/records/${id}`) || is(`/records/${id}/history`) ||
    is(`/records/${id}/cases`) || is("/cases") || is(`/cases/${id}`) ||
    is("/object-types")
  )) return ["records:read"];
  if (method === "GET" && (
    is(`/records/${id}/source`) ||
    is(`/records/${id}/attachments/${uuid}`) ||
    is(`/records/${id}/attachments/${uuid}/preview`) ||
    is(`/records/${id}/attachments/${uuid}/preview/page/${id}`) ||
    is(`/records/${id}/attachments/${uuid}/stream`)
  )) return ["files:download"];
  if (method === "GET" && (
    is(`/records/${id}/attachments`) ||
    is("/folders") ||
    is("/document-analyses") ||
    is(`/document-analyses/${uuid}`)
  )) return path.startsWith("/document-analyses") ? ["analysis:run"] : ["records:read"];
  if (method === "POST" && (
    is("/records") || is("/cases") ||
    is(`/records/${id}/attachments`) ||
    is(`/records/${id}/attachments/${uuid}/complete`) ||
    is("/object-types") ||
    is(`/object-types/${id}/versions`) ||
    is(`/object-types/${id}/versions/${id}/status`)
  )) return ["records:write"];
  if ((method === "PUT" && (
    is(`/records/${id}`) || is(`/cases/${id}`) ||
    is(`/cases/${id}/links`) || is(`/object-types/${id}`) ||
    is(`/object-types/${id}/versions/${id}/status`)
  )) || (method === "DELETE" && is(`/cases/${id}/links`))) return ["records:write"];
  if (method === "DELETE" && is(`/records/${id}/attachments/${uuid}`)) return ["records:write"];
  if (method === "POST" && (
    is("/document-analyses") || is(`/document-analyses/${uuid}/retry`)
  )) return ["analysis:run"];
  if (method === "POST" && is(`/document-analyses/${uuid}/save`)) {
    return ["analysis:run", "records:write"];
  }
  return null;
}

function safeOperation(path: string) {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":uuid")
    .replace(/[0-9]{1,10}/g, ":id")
    .slice(0, 120);
}

function registerAudit(req: Request, res: Response, integration: IntegrationCredential) {
  const operation = safeOperation(req.path);
  res.once("finish", () => {
    void runInWorkspace({ userId: integration.createdBy, workspaceId: integration.workspaceId }, async () => {
      await db.insert(integrationAccessEventsTable).values({
        id: randomUUID(),
        workspaceId: integration.workspaceId,
        integrationId: integration.id,
        method: req.method,
        operation,
        statusCode: res.statusCode,
      });
    }).catch((error) => {
      logger.error({ err: error, integrationId: integration.id }, "Integration usage audit could not be recorded");
    });
  });
}

integrationApiRouter.use(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const authorization = req.get("Authorization") ?? "";
  const integrationTokenMatch =
    /^Bearer (int_([0-9a-f-]{36})\.([A-Za-z0-9_-]{43}))$/i.exec(authorization);
  const mcpTokenMatch =
    /^Bearer (mcp_([0-9a-f-]{36})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43}))$/i.exec(authorization);
  if (
    (!integrationTokenMatch && !mcpTokenMatch) ||
    (req.path === "/mcp" && !mcpTokenMatch)
  ) {
    if (req.path === "/mcp") {
      const metadataUrl = getMcpResourceMetadataUrl(req);
      if (metadataUrl) {
        res.setHeader(
          "WWW-Authenticate",
          `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`,
        );
      }
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const rawId = integrationTokenMatch?.[2] ?? mcpTokenMatch?.[2];
  const id = uuidSchema.safeParse(rawId);
  if (!id.success) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const presentedTokenHash = integrationTokenMatch
    ? createHash("sha256").update(integrationTokenMatch[1]!).digest("hex")
    : undefined;
  const credentialConditions = [
    eq(integrationCredentialsTable.id, id.data),
    isNull(integrationCredentialsTable.revokedAt),
    gt(integrationCredentialsTable.expiresAt, new Date()),
    ...(presentedTokenHash ? [eq(integrationCredentialsTable.tokenHash, presentedTokenHash)] : []),
  ];
  const [credential] = await db.select().from(integrationCredentialsTable)
    .where(and(...credentialConditions))
    .limit(1);
  if (!credential) {
    if (req.path === "/mcp") {
      const metadataUrl = getMcpResourceMetadataUrl(req);
      if (metadataUrl) res.setHeader("WWW-Authenticate", `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`);
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const accessClaims = mcpTokenMatch
    ? verifyMcpAccessToken(
        mcpTokenMatch[0]!.replace(/^Bearer /i, ""),
        credential.tokenHash,
        getMcpResourceUrl(req) ?? "",
        credential.scopes,
      )
    : undefined;
  if (mcpTokenMatch && (!accessClaims || accessClaims.integrationId !== credential.id)) {
    if (req.path === "/mcp") {
      const metadataUrl = getMcpResourceMetadataUrl(req);
      if (metadataUrl) {
        res.setHeader(
          "WWW-Authenticate",
          `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`,
        );
      }
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const grantedScopes = accessClaims?.scopes ?? credential.scopes;
  const tokenHash = credential.tokenHash;

  const [member] = await db.select({ role: workspaceMembersTable.role })
    .from(workspaceMembersTable)
    .where(and(
      eq(workspaceMembersTable.workspaceId, credential.workspaceId),
      eq(workspaceMembersTable.userId, credential.createdBy),
    ))
    .limit(1);
  if (!member) {
    if (req.path === "/mcp") {
      const metadataUrl = getMcpResourceMetadataUrl(req);
      if (metadataUrl) res.setHeader("WWW-Authenticate", `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`);
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const [usage] = await db.update(integrationCredentialsTable).set({
    lastUsedAt: sql`now()`,
    rateWindowAt: sql`CASE WHEN ${integrationCredentialsTable.rateWindowAt} <= now() - interval '1 minute' THEN now() ELSE ${integrationCredentialsTable.rateWindowAt} END`,
    rateWindowCount: sql`CASE WHEN ${integrationCredentialsTable.rateWindowAt} <= now() - interval '1 minute' THEN 1 ELSE ${integrationCredentialsTable.rateWindowCount} + 1 END`,
  }).where(and(
    eq(integrationCredentialsTable.id, credential.id),
    eq(integrationCredentialsTable.tokenHash, tokenHash),
    isNull(integrationCredentialsTable.revokedAt),
    gt(integrationCredentialsTable.expiresAt, new Date()),
  )).returning({ rateWindowCount: integrationCredentialsTable.rateWindowCount });
  if (!usage) {
    if (req.path === "/mcp") {
      const metadataUrl = getMcpResourceMetadataUrl(req);
      if (metadataUrl) res.setHeader("WWW-Authenticate", `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`);
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  req.userId = credential.createdBy;
  req.userRole = member.role as "administrator" | "operator" | "viewer";
  req.globalRole = req.userRole;
  req.workspaceId = credential.workspaceId;
  req.integrationId = credential.id;
  req.integrationScopes = grantedScopes;
  registerAudit(req, res, credential);

  if (usage.rateWindowCount > RATE_LIMIT_PER_MINUTE) {
    res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "Integration rate limit exceeded." });
    return;
  }

  const requiredScopes = getRequiredScopes(req.method, req.path);
  if (!requiredScopes || requiredScopes.some((scope) => !grantedScopes.includes(scope))) {
    res.status(403).json({ error: "Insufficient integration scope." });
    return;
  }
  runInWorkspace({ userId: credential.createdBy, workspaceId: credential.workspaceId }, next);
});

integrationApiRouter.use(mcpRouter);
integrationApiRouter.use(recordsRouter);
integrationApiRouter.use(organizationRouter);
integrationApiRouter.use(objectTypesRouter);
integrationApiRouter.use(documentVersionsRouter);
integrationApiRouter.use(documentAnalysesRouter);
integrationApiRouter.use(discussionRouter);

export default managementRouter;
