import type { RecordWithTags } from "@workspace/api-client-react";

export function canEditRecords(role: string | null | undefined): boolean {
  return role === "administrator" || role === "operator";
}

export function getRecordVersionConflict(error: unknown): RecordWithTags | null {
  if (!error || typeof error !== "object") return null;

  const apiError = error as {
    status?: unknown;
    data?: {
      code?: unknown;
      current?: unknown;
    } | null;
  };
  const current = apiError.data?.current;
  if (
    apiError.status !== 409 ||
    apiError.data?.code !== "record_version_conflict" ||
    !current ||
    typeof current !== "object" ||
    !("version" in current) ||
    !("tags" in current)
  ) {
    return null;
  }

  return current as RecordWithTags;
}
