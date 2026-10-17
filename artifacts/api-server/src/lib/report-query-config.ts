import { z } from "zod";

export const reportQueryConfigSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("count_by_tag") }).strict(),
  z.object({ type: z.literal("count_by_source") }).strict(),
  z.object({ type: z.literal("count_by_month") }).strict(),
  z
    .object({
      type: z.literal("records_by_tag"),
      tagId: z.number().int().positive().safe(),
    })
    .strict(),
]);

export type ReportQueryConfig = z.infer<typeof reportQueryConfigSchema>;
