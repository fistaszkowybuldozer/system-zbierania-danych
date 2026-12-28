import express, { type Express } from "express";
import { FormInputError } from "./lib/object-forms";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";
import router from "./routes";
import { logger } from "./lib/logger";
import { mcpRootDiscoveryRouter } from "./routes/mcp";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

// CORS: allow only explicitly configured origins (comma-separated in CORS_ORIGINS env var).
// Falls back to a safe deny-all in production and open-local for development.
const rawOrigins = process.env["CORS_ORIGINS"] ?? "";
const allowedOrigins: string[] = rawOrigins
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    credentials: true,
    origin: (origin, callback) => {
      // Allow requests with no Origin header (server-to-server, curl, etc.)
      if (!origin) return callback(null, true);
      if (process.env["NODE_ENV"] !== "production") {
        // In development allow any origin for convenience
        return callback(null, true);
      }
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      callback(new Error(`CORS: origin '${origin}' not in allowlist`));
    },
  }),
);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })),
);

app.use("/.well-known", mcpRootDiscoveryRouter);
app.use("/api", router);
app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof FormInputError) {
    res.status(400).json({ error: error.message });
    return;
  }
  const cause = (error as { cause?: { code?: string }; code?: string })?.cause ?? error as { code?: string };
  const denied = cause?.code === "42501";
  req.log.error({ code: cause?.code ?? "request_failed" }, "API request failed");
  if (!res.headersSent) res.status(denied ? 404 : 503).json({ error: denied ? "Not found" : "Service unavailable" });
});

export default app;
