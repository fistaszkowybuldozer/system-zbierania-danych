import { useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListCasesQueryKey,
  getListFoldersQueryKey,
  getListRecordCasesQueryKey,
  useGetCaseImpact,
  useGetFolderImpact,
  getGetCaseImpactQueryKey,
  getGetFolderImpactQueryKey,
  useListRecordCases,
  useListRecords,
  getListRecordsQueryKey,
  type OrganizationImpact,
  type RecordWithTags,
} from "@workspace/api-client-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertCircle, Briefcase, ChevronLeft, ChevronRight, FileText, Layers, Loader2, RefreshCw } from "lucide-react";
import { apiMessage, canLinkAs, impactMatches } from "@/lib/cases";

/** Invalidate every cache that can show folder/case/link state. */
export function useInvalidateOrganization() {
  const qc = useQueryClient();
  return (opts?: { caseId?: number; recordIds?: number[] }) => {
    void qc.invalidateQueries({ queryKey: getListFoldersQueryKey() });
    void qc.invalidateQueries({ queryKey: getListCasesQueryKey() });
    // Case detail and impact keys start with /api/cases/... and /api/folders/...
    void qc.invalidateQueries({ predicate: (q) => {
      const k = q.queryKey[0];
      return typeof k === "string" && (k.startsWith("/api/cases/") || k.startsWith("/api/folders/") || /^\/api\/records\/\d+\/cases$/.test(k));
    } });
    for (const r of opts?.recordIds ?? []) void qc.invalidateQueries({ queryKey: getListRecordCasesQueryKey(r) });
  };
}

type ImpactTarget = { entity: "folder" | "case"; id: number; name: string; action: "archive" | "delete" };

function ImpactBody({ impact, target }: { impact: OrganizationImpact; target: ImpactTarget }) {
  const folderDeleteBlocked = target.entity === "folder" && target.action === "delete" && (impact.childFolders > 0 || impact.cases > 0);
  return (
    <div className="space-y-3 text-sm" data-testid="impact-preview">
      <p className="rounded-md border bg-muted/40 px-3 py-2" data-testid="text-impact-message">{impact.message}</p>
      <dl className="grid grid-cols-3 gap-2 text-center">
        {target.entity === "folder" && <>
          <div className="rounded-md border p-2"><dt className="text-[11px] uppercase text-muted-foreground">Podfoldery</dt><dd className="font-mono text-lg" data-testid="impact-child-folders">{impact.childFolders}</dd></div>
          <div className="rounded-md border p-2"><dt className="text-[11px] uppercase text-muted-foreground">Sprawy</dt><dd className="font-mono text-lg" data-testid="impact-cases">{impact.cases}</dd></div>
        </>}
        <div className="rounded-md border p-2"><dt className="text-[11px] uppercase text-muted-foreground">Widoczne powiązania</dt><dd className="font-mono text-lg" data-testid="impact-links">{impact.visibleLinks}</dd></div>
      </dl>
      {target.action === "archive" && <p className="text-muted-foreground">Archiwizacja dotyczy tylko tego elementu. {target.entity === "folder" ? "Podfoldery, sprawy i rekordy pozostają bez zmian." : "Powiązania z rekordami zostają zachowane."} Można ją cofnąć przyciskiem Przywróć.</p>}
      {target.action === "delete" && target.entity === "case" && <p className="text-muted-foreground">Usunięcie sprawy usuwa jej powiązania. Same rekordy nie są usuwane ani kopiowane.</p>}
      {folderDeleteBlocked && <p role="alert" className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive"><AlertCircle className="h-4 w-4 shrink-0" />Folder nie jest pusty. Najpierw przenieś lub usuń jego zawartość.</p>}
    </div>
  );
}

export function ImpactConfirmDialog({ target, currentVersion, onClose, onConfirm, pending, error }: {
  /** Version of the entity data the confirm handler will submit (live, not snapshotted). */
  currentVersion: number | undefined;
  target: ImpactTarget | null; onClose: () => void; onConfirm: (version: number) => void; pending: boolean; error: string | null;
}) {
  const open = !!target;
  const fid = target?.entity === "folder" ? target.id : 0;
  const cid = target?.entity === "case" ? target.id : 0;
  const folderImpact = useGetFolderImpact(fid, { query: { enabled: open && !!fid, queryKey: getGetFolderImpactQueryKey(fid), staleTime: 0 } });
  const caseImpact = useGetCaseImpact(cid, { query: { enabled: open && !!cid, queryKey: getGetCaseImpactQueryKey(cid), staleTime: 0 } });
  const q = target?.entity === "folder" ? folderImpact : caseImpact;
  const impact = q.data;
  const invalidate = useInvalidateOrganization();
  const stale = !!impact && !impactMatches(currentVersion, impact.version);
  const blocked = !!impact && target?.entity === "folder" && target.action === "delete" && (impact.childFolders > 0 || impact.cases > 0);
  const verb = target?.action === "archive" ? "Archiwizuj" : "Usuń";
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <AlertDialogContent data-testid="dialog-impact">
        <AlertDialogHeader>
          <AlertDialogTitle>{verb} {target?.entity === "folder" ? "folder" : "sprawę"}: {target?.name}</AlertDialogTitle>
          <AlertDialogDescription>Sprawdź skutki według serwera przed potwierdzeniem.</AlertDialogDescription>
        </AlertDialogHeader>
        {q.isLoading || q.isFetching && !impact ? (
          <div className="space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-16 w-full" /></div>
        ) : q.isError ? (
          <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
            {apiMessage(q.error, "Nie udało się pobrać skutków operacji.")}
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}><RefreshCw className="mr-1 h-3.5 w-3.5" />Ponów</Button>
          </div>
        ) : impact && target ? <ImpactBody impact={impact} target={target} /> : null}
        {stale && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="text-impact-stale">Dane zmieniły się od otwarcia. Odśwież i potwierdź ponownie.<Button size="sm" variant="outline" onClick={() => { invalidate(); void q.refetch(); }} data-testid="button-impact-refresh"><RefreshCw className="mr-1 h-3.5 w-3.5" />Odśwież</Button></div>}
        {error && <p role="alert" className="text-sm text-destructive" data-testid="text-impact-error">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Anuluj</AlertDialogCancel>
          <Button variant={target?.action === "delete" ? "destructive" : "default"} disabled={!impact || q.isError || q.isFetching || pending || blocked || stale}
            onClick={() => impact && onConfirm(impact.version)} data-testid="button-confirm-impact">
            {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{verb}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
export type { ImpactTarget };

const PAGE = 20;

/** Pages through ALL records (server paging), never only the first page. */
export function RecordPickerDialog({ open, onClose, linked, onPick, pendingKey }: {
  open: boolean; onClose: () => void;
  linked: Set<string>; onPick: (record: RecordWithTags, kind: "document" | "object") => void; pendingKey: string | null;
}) {
  const [page, setPage] = useState(0);
  const params = { limit: PAGE, offset: page * PAGE };
  const q = useListRecords(params, { query: { enabled: open, queryKey: getListRecordsQueryKey(params) } });
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl" data-testid="dialog-record-picker">
        <DialogHeader>
          <DialogTitle>Powiąż rekord ze sprawą</DialogTitle>
          <DialogDescription>Rekord nie jest kopiowany. Jako obiekt można powiązać tylko rekordy z typem obiektu.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-1.5 overflow-y-auto pr-1">
          {q.isLoading ? Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)
            : q.isError ? <div role="alert" className="flex items-center gap-2 py-6 text-sm text-destructive">Nie udało się pobrać rekordów.<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Ponów</Button></div>
            : !q.data?.records.length ? <p className="py-10 text-center text-sm text-muted-foreground">Brak dostępnych rekordów.</p>
            : q.data.records.map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-md border px-3 py-2" data-testid={`row-pick-record-${r.id}`}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{r.title}</p>
                  <p className="text-xs text-muted-foreground">#{r.id}{r.typedObject ? ` · typ #${r.typedObject.typeId}` : " · bez typu"}</p>
                </div>
                {(["document", "object"] as const).map((kind) => {
                  const key = `${r.id}:${kind}`;
                  const already = linked.has(key);
                  const allowed = canLinkAs(kind, r);
                  return (
                    <Button key={kind} size="sm" variant={already ? "secondary" : "outline"} disabled={already || !allowed || pendingKey !== null}
                      title={!allowed ? "Rekord nie ma typu obiektu" : undefined}
                      aria-label={`Powiąż rekord ${r.title} jako ${kind === "document" ? "dokument" : "obiekt"}`}
                      onClick={() => onPick(r, kind)} data-testid={`button-link-${kind}-${r.id}`}>
                      {pendingKey === key ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : kind === "document" ? <FileText className="mr-1 h-3.5 w-3.5" /> : <Layers className="mr-1 h-3.5 w-3.5" />}
                      {already ? "Powiązano" : kind === "document" ? "Dokument" : "Obiekt"}
                    </Button>
                  );
                })}
              </div>
            ))}
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Strona {page + 1} z {pages}</span>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" disabled={page === 0 || q.isFetching} onClick={() => setPage((p) => p - 1)} aria-label="Poprzednia strona" data-testid="button-picker-prev"><ChevronLeft className="h-4 w-4" /></Button>
            <Button size="sm" variant="outline" disabled={page + 1 >= pages || q.isFetching} onClick={() => setPage((p) => p + 1)} aria-label="Następna strona" data-testid="button-picker-next"><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Reciprocal list on the record page: visible cases linking this record. */
export function RecordCasesSection({ recordId }: { recordId: number }) {
  const q = useListRecordCases(recordId, { query: { enabled: recordId > 0, queryKey: getListRecordCasesQueryKey(recordId) } });
  return (
    <Card data-testid="section-record-cases">
      <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Briefcase className="h-4 w-4 text-primary" />Sprawy z tym rekordem</CardTitle></CardHeader>
      <CardContent>
        {q.isLoading ? <div className="space-y-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-2/3" /></div>
          : q.isError ? <div role="alert" className="flex items-center gap-2 text-sm text-destructive">Nie udało się pobrać spraw.<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Ponów</Button></div>
          : !q.data?.length ? <p className="text-sm text-muted-foreground">Rekord nie jest powiązany z żadną widoczną sprawą. <Link href="/cases" className="text-primary underline-offset-2 hover:underline">Przejdź do spraw</Link></p>
          : <ul className="divide-y">
            {q.data.map((c) => (
              <li key={c.id}>
                <Link href={`/cases/${c.id}`} className="flex items-center justify-between gap-2 py-2 text-sm hover:text-primary" data-testid={`link-record-case-${c.id}`}>
                  <span className="truncate">{c.subject}</span>
                  {c.archived && <Badge variant="outline">Zarchiwizowana</Badge>}
                </Link>
              </li>
            ))}
          </ul>}
      </CardContent>
    </Card>
  );
}
