import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db, objectTypesTable, objectTypeVersionsTable } from "@workspace/db";
import { validateDefinition, validateValues, type FormDefinition, type TypedObject } from "@workspace/api-client-react/forms";

export const typedObjectSchema = z.object({
  typeId: z.number().int().positive(),
  schemaVersion: z.number().int().positive(),
  values: z.record(z.string(), z.union([z.string(), z.number().finite(), z.array(z.string()), z.null()])),
}).strict();
export class FormInputError extends Error {}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function validateTypedObject(tx: Transaction, typed: TypedObject, existing?: TypedObject | null, accepted = false) {
  try {
    if (existing && (existing.typeId !== typed.typeId || existing.schemaVersion !== typed.schemaVersion))
      throw new Error("Zmiana wersji lub typu wymaga jawnej akceptacji konwersji.");
    // Conversion is deliberately not implemented: historical schemas remain editable.
    // An acceptance flag cannot silently discard or reinterpret historic values.
    void accepted;
    const [type] = await tx.select().from(objectTypesTable).where(eq(objectTypesTable.id, typed.typeId));
    const [version] = await tx.select().from(objectTypeVersionsTable).where(and(
      eq(objectTypeVersionsTable.typeId, typed.typeId),
      eq(objectTypeVersionsTable.version, typed.schemaVersion),
    ));
    const pinned = existing?.typeId === typed.typeId && existing.schemaVersion === typed.schemaVersion;
    if (!type || !version || (!pinned && (type.retired !== 0 || version.status !== "published")))
      throw new Error("Typ lub wersja formularza nie jest dostępna do nowych zapisów.");
    const definition = version.definition as FormDefinition;
    validateDefinition(definition);
    validateValues(definition, typed.values);
  } catch (error) {
    throw new FormInputError(error instanceof Error ? error.message : "Nieprawidłowy formularz.");
  }
}
