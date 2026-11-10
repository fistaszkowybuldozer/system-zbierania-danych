import { Router, type IRouter } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, objectTypesTable, objectTypeVersionsTable } from "@workspace/db";
import { CreateObjectTypeBody, UpdateObjectTypeBody, SaveObjectTypeVersionBody, SetObjectTypeVersionStatusBody,
  ListObjectTypesResponse, UpdateObjectTypeResponse,
  SetObjectTypeVersionStatusResponse } from "@workspace/api-zod";
import { validateDefinition, type FormDefinition } from "@workspace/api-client-react/forms";
import { requireRole } from "../middlewares/auth";

const router: IRouter = Router();
const admin = requireRole(["administrator"]);
const validId = (value: unknown) => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647;
async function response(type: typeof objectTypesTable.$inferSelect) {
  const versions = await db.select().from(objectTypeVersionsTable)
    .where(eq(objectTypeVersionsTable.typeId, type.id)).orderBy(desc(objectTypeVersionsTable.version));
  return { id: type.id, name: type.name, position: type.position, retired: !!type.retired, versions };
}
router.get("/object-types", async (_req, res): Promise<void> => {
  const types = await db.select().from(objectTypesTable).orderBy(asc(objectTypesTable.position), asc(objectTypesTable.id));
  res.json(ListObjectTypesResponse.parse(await Promise.all(types.map(response))));
});
router.post("/object-types", admin, async (req, res): Promise<void> => {
  const parsed = CreateObjectTypeBody.safeParse(req.body);
  if (!parsed.success || !parsed.data.name.trim()) { res.status(400).json({ error: "Sprawdź nazwę i kolejność typu." }); return; }
  const [row] = await db.insert(objectTypesTable).values({ ...parsed.data, retired: parsed.data.retired ? 1 : 0 }).returning();
  res.status(201).json(UpdateObjectTypeResponse.parse(await response(row)));
});
router.put("/object-types/:id", admin, async (req, res): Promise<void> => {
  const parsed = UpdateObjectTypeBody.safeParse(req.body);
  if (!validId(req.params.id) || !parsed.success || !parsed.data.name.trim()) { res.status(400).json({ error: "Nieprawidłowy typ." }); return; }
  const [row] = await db.update(objectTypesTable).set({ ...parsed.data, retired: parsed.data.retired ? 1 : 0 })
    .where(eq(objectTypesTable.id, Number(req.params.id))).returning();
  if (!row) { res.status(404).json({ error: "Nie znaleziono typu." }); return; }
  res.json(UpdateObjectTypeResponse.parse(await response(row)));
});
router.post("/object-types/:id/versions", admin, async (req, res): Promise<void> => {
  const parsed = SaveObjectTypeVersionBody.safeParse(req.body);
  if (!validId(req.params.id) || !parsed.success) { res.status(400).json({ error: "Nieprawidłowy formularz." }); return; }
  try { validateDefinition(parsed.data.definition as FormDefinition); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  const row = await db.transaction(async (tx) => {
    const [type] = await tx.select().from(objectTypesTable).where(eq(objectTypesTable.id, Number(req.params.id))).for("update");
    if (!type) return null;
    const [latest] = await tx.select().from(objectTypeVersionsTable).where(eq(objectTypeVersionsTable.typeId, type.id))
      .orderBy(desc(objectTypeVersionsTable.version)).limit(1);
    const [version] = await tx.insert(objectTypeVersionsTable).values({
      typeId: type.id, version: (latest?.version ?? 0) + 1, status: "draft", definition: parsed.data.definition,
    }).returning();
    return version;
  });
  if (!row) { res.status(404).json({ error: "Nie znaleziono typu." }); return; }
  res.status(201).json(SetObjectTypeVersionStatusResponse.parse(row));
});
router.put("/object-types/:id/versions/:version/status", admin, async (req, res): Promise<void> => {
  const parsed = SetObjectTypeVersionStatusBody.safeParse(req.body);
  if (!validId(req.params.id) || !validId(req.params.version) || !parsed.success) { res.status(400).json({ error: "Nieprawidłowa wersja." }); return; }
  const [row] = await db.update(objectTypeVersionsTable).set({ status: parsed.data.status }).where(and(
    eq(objectTypeVersionsTable.typeId, Number(req.params.id)),
    eq(objectTypeVersionsTable.version, Number(req.params.version)),
  )).returning();
  if (!row) { res.status(404).json({ error: "Nie znaleziono wersji." }); return; }
  res.json(SetObjectTypeVersionStatusResponse.parse(row));
});
export default router;
