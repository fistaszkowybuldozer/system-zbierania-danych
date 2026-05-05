import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { rolesTable } from "@workspace/db/schema";
import { requireAuth } from "../middlewares/auth";

const router: IRouter = Router();

// GET /roles — list all roles (any authenticated user)
router.get("/roles", requireAuth, async (_req, res) => {
  const roles = await db.select().from(rolesTable).orderBy(rolesTable.id);
  res.json(roles);
});

export default router;
