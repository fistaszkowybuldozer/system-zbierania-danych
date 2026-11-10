/** Pure helpers for folders/cases. No React, no network — testable with node --test. */
export type FolderLike = { id: number; name: string; parentId: number | null; archived: boolean };

export type FolderNode<F extends FolderLike> = { folder: F; depth: number };

/** Depth-first flattened tree. Orphans (parent hidden or missing) are shown at root. */
export function flattenFolderTree<F extends FolderLike>(folders: F[], includeArchived: boolean): FolderNode<F>[] {
  const visible = folders.filter((f) => includeArchived || !f.archived);
  const ids = new Set(visible.map((f) => f.id));
  const byParent = new Map<number | null, F[]>();
  for (const f of visible) {
    const key = f.parentId != null && ids.has(f.parentId) ? f.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), f]);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.name.localeCompare(b.name, "pl"));
  const out: FolderNode<F>[] = [];
  const seen = new Set<number>();
  const walk = (parent: number | null, depth: number) => {
    for (const f of byParent.get(parent) ?? []) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The folder itself and every descendant — invalid move targets. */
export function folderAndDescendants(folders: FolderLike[], id: number): Set<number> {
  const out = new Set<number>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parentId != null && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

export function folderPath(folders: FolderLike[], id: number | null): string[] {
  const path: string[] = [];
  const seen = new Set<number>();
  let cur = id;
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    const f = folders.find((x) => x.id === cur);
    if (!f) { path.unshift(`Folder #${cur}`); break; }
    path.unshift(f.name);
    cur = f.parentId;
  }
  return path;
}

/**
 * Decide the description after a template re-render on a NEW case.
 * The template only fills the description while it is empty or still equal to
 * the last auto-generated text. Manually typed text is never overwritten.
 */
export function nextTemplateDescription(current: string, lastAuto: string | null, rendered: string): { description: string; lastAuto: string | null; blocked: boolean } {
  const untouched = current.trim() === "" || (lastAuto !== null && current === lastAuto);
  if (untouched) return { description: rendered, lastAuto: rendered, blocked: false };
  return { description: current, lastAuto, blocked: rendered !== current };
}

export function canLinkAs(kind: "document" | "object", record: { typedObject?: unknown | null }): boolean {
  return kind === "document" || !!record.typedObject;
}

export function apiStatus(e: unknown): number | null {
  return e && typeof e === "object" && "status" in e && typeof (e as { status: unknown }).status === "number" ? (e as { status: number }).status : null;
}

export function apiMessage(e: unknown, fallback = "Operacja nie powiodła się."): string {
  if (e && typeof e === "object") {
    const data = (e as { data?: unknown }).data;
    if (data && typeof data === "object") {
      const d = data as { error?: unknown; message?: unknown };
      if (typeof d.message === "string" && d.message) return d.message;
      if (typeof d.error === "string" && d.error) return d.error;
    }
    if (apiStatus(e) === 409) return "Dane zostały zmienione w międzyczasie. Wczytano aktualną wersję.";
    if (apiStatus(e) === 403) return "Brak uprawnień do tej operacji.";
    if (apiStatus(e) === 404) return "Element nie istnieje lub nie masz do niego dostępu.";
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

/** True when the folder or any ancestor is archived (invalid move/assign destination). */
export function isArchivedPath(folders: FolderLike[], id: number): boolean {
  const seen = new Set<number>();
  let cur: number | null = id;
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    const f = folders.find((x) => x.id === cur);
    if (!f) return false;
    if (f.archived) return true;
    cur = f.parentId;
  }
  return false;
}

/** Valid destinations: active folders without archived ancestors, minus excluded ids. */
export function folderDestinations<F extends FolderLike>(folders: F[], excluded: Set<number> = new Set()): FolderNode<F>[] {
  return flattenFolderTree(folders, false).filter((n) => !excluded.has(n.folder.id) && !isArchivedPath(folders, n.folder.id));
}

/** Impact preview is only confirmable when it describes the same version the UI holds. */
export function impactMatches(loadedVersion: number | undefined, impactVersion: number | undefined): boolean {
  return loadedVersion != null && impactVersion != null && loadedVersion === impactVersion;
}
