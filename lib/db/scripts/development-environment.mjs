import { pathToFileURL } from "node:url";

export function assertDevelopmentEnvironment(env = process.env) {
  // REPLIT_ENVIRONMENT describes the platform, not whether this app is deployed.
  // Never change inherited markers to make a database operation pass this guard.
  if (env.NODE_ENV === "production" || env.REPLIT_DEPLOYMENT === "1") {
    throw new Error("Database setup is forbidden in a production application or deployment.");
  }
  if (!env.REPLIT_DEV_DOMAIN?.trim()) {
    throw new Error("Database setup requires a Replit development workspace.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertDevelopmentEnvironment();
}
