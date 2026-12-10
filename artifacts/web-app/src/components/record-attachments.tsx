import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListDocumentVersions,
  getListDocumentVersionsQueryKey,
  getGetRecordHistoryQueryKey,
  requestDocumentUpload,
  completeDocumentUpload,
  downloadDocumentVersion,
  useDeleteDocumentVersion,
  type DocumentVersion,
} from "@workspace/api-client-react";
import {
  AlertCircle, ChevronDown, Download, Eye, FilePlus2, FileStack, Info, Loader2, Paperclip, RotateCw, Trash2, Upload, X,
} from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DocumentPreviewModal } from "@/components/document-preview-modal";
import { FieldExtractionDialog } from "@/components/field-extraction-dialog";
import { FormatMatrixDialog } from "@/components/format-matrix-dialog";
import { useToast } from "@/hooks/use-toast";
import { sha256File } from "@/lib/sha256";
import { useWorkspace } from "@/lib/workspace-context";
import { pruneReceipts, readReceipt, removeReceipt, writeReceipt, type ReceiptScope } from "@/lib/upload-receipts";
import {
  ACCEPT_ATTR, formatBytes, groupVersions, resolveContentType, validateAttachment, type UploadJob,
} from "@/lib/attachments";

function supportsFieldExtraction(version: DocumentVersion | null) {
  return !!version &&
    ["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(version.contentType) &&
    version.size <= 8 * 1024 * 1024;
}

function errMessage(e: unknown, fallback: string): string {
  if (e && typeof e === "object") {
    const data = (e as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
    if (e instanceof Error && e.message) return e.message;
  }
  return fallback;
}

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
}

function putToSignedUrl(url: string, file: File, contentType: string, onProgress: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded / ev.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Serwer plików odrzucił przesyłanie (${xhr.status}).`)));
    xhr.onerror = () => reject(new Error("Przerwano połączenie podczas przesyłania pliku."));
    xhr.send(file);
  });
}

const stageLabel: Record<UploadJob["stage"], string> = {
  hashing: "Liczenie sumy SHA-256",
  requesting: "Rezerwowanie miejsca",
  uploading: "Przesyłanie",
  completing: "Potwierdzanie",
  done: "Zapisano",
  failed: "Błąd",
};

export function RecordAttachments({
  recordId,
  canEdit,
  compact = false,
}: {
  recordId: number;
  canEdit: boolean;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const query = useListDocumentVersions(recordId, {
    query: {
      enabled: recordId > 0,
      queryKey: getListDocumentVersionsQueryKey(recordId),
      staleTime: 15_000,
      refetchInterval: 45_000,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
    },
  });
  const del = useDeleteDocumentVersion();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const jobsRef = useRef<UploadJob[]>([]);
  jobsRef.current = jobs;
  const fileInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | undefined>(undefined);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<DocumentVersion | null>(null);
  const [previewVersion, setPreviewVersion] = useState<DocumentVersion | null>(null);
  const [extractionVersion, setExtractionVersion] = useState<DocumentVersion | null>(null);
  const [showFormatMatrix, setShowFormatMatrix] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const { accountId, selectedId } = useWorkspace();
  const scopeFor = (j: UploadJob): ReceiptScope | null =>
    accountId && selectedId && j.sha256
      ? { userId: accountId, workspaceId: selectedId, recordId, attachmentId: j.attachmentId, sha256: j.sha256, size: j.file.size, contentType: j.contentType, fileName: j.file.name }
      : null;

  useEffect(() => { pruneReceipts(); }, []);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: getListDocumentVersionsQueryKey(recordId) });
    void qc.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(recordId) });
  };

  const patch = (localId: string, p: Partial<UploadJob>) =>
    setJobs((list) => list.map((j) => (j.localId === localId ? { ...j, ...p } : j)));

  const run = async (initial: UploadJob) => {
    let job: UploadJob = { ...initial, error: undefined, uncertain: false, expired: false };
    const set = (p: Partial<UploadJob>) => { job = { ...job, ...p }; patch(job.localId, p); };
    const persist = () => {
      const sc = scopeFor(job);
      if (sc) writeReceipt(sc, { retryKey: job.retryKey, versionId: job.versionId, bytesSent: job.bytesSent });
    };
    const forget = () => { const sc = scopeFor(job); if (sc) removeReceipt(sc); };
    let reusedKey = !!job.recovered;
    try {
      if (!job.sha256) {
        set({ stage: "hashing", progress: 0, error: undefined, uncertain: false });
        set({ sha256: await sha256File(job.file, (f) => patch(job.localId, { progress: f })) });
        const sc = scopeFor(job);
        const receipt = sc ? readReceipt(sc) : null;
        if (receipt) {
          reusedKey = true;
          set({ retryKey: receipt.retryKey, versionId: receipt.versionId, bytesSent: receipt.bytesSent, recovered: true });
        }
      }
      if (job.bytesSent && job.versionId) {
        set({ stage: "completing", progress: 1 });
        try {
          await completeDocumentUpload(recordId, job.versionId);
          set({ stage: "done" });
          forget();
          refresh();
          return;
        } catch (e) {
          const s = statusOf(e);
          if (s === undefined || s >= 500) throw Object.assign(e as object, { uncertainStage: true });
          set({ bytesSent: false });
        }
      }
      set({ stage: "requesting", progress: 0 });
      persist();
      let res;
      try {
        res = await requestDocumentUpload(recordId, {
          retryKey: job.retryKey,
          ...(job.attachmentId ? { attachmentId: job.attachmentId } : {}),
          fileName: job.file.name,
          contentType: job.contentType,
          size: job.file.size,
          sha256: job.sha256!,
        });
      } catch (e) {
        const s = statusOf(e);
        if (s === undefined || s >= 500) throw Object.assign(e as object, { uncertainStage: true });
        if (reusedKey && (s === 409 || s === 410 || s === 404)) throw Object.assign(e as object, { expiredStage: true });
        throw e;
      }
      set({ versionId: res.versionId });
      persist();
      if (res.ready) {
        set({ stage: "done", progress: 1, bytesSent: true });
        forget();
        refresh();
        return;
      }
      if (res.uploadUrl) {
        set({ stage: "uploading", progress: 0 });
        await putToSignedUrl(res.uploadUrl, job.file, job.contentType, (f) => patch(job.localId, { progress: f }));
      }
      set({ bytesSent: true, stage: "completing", progress: 1 });
      persist();
      try {
        await completeDocumentUpload(recordId, res.versionId);
      } catch (e) {
        const s = statusOf(e);
        if (s === undefined || s >= 500) throw Object.assign(e as object, { uncertainStage: true });
        set({ bytesSent: false });
        if (s === 409 || s === 410) throw Object.assign(e as object, { expiredStage: true });
        forget();
        throw e;
      }
      set({ stage: "done" });
      forget();
      refresh();
    } catch (e) {
      const uncertain = !!(e as { uncertainStage?: boolean }).uncertainStage;
      const expired = !!(e as { expiredStage?: boolean }).expiredStage;
      if (expired) forget();
      else if (uncertain) persist();
      set({
        stage: "failed",
        uncertain,
        expired,
        error: expired
          ? "Poprzednia rezerwacja tego pliku wygasła lub jest nieważna. Rozpocznij nowe przesyłanie."
          : uncertain
            ? "Nie wiadomo, czy serwer przyjął plik. Ponów, aby dokończyć bez tworzenia duplikatu."
            : errMessage(e, "Nie udało się przesłać pliku."),
      });
      refresh();
    }
  };

  const dismiss = (j: UploadJob) => {
    const sc = scopeFor(j);
    if (sc) removeReceipt(sc);
    setJobs((l) => l.filter((x) => x.localId !== j.localId));
  };

  const startFresh = (j: UploadJob) => {
    const sc = scopeFor(j);
    if (sc) removeReceipt(sc);
    void run({ ...j, retryKey: crypto.randomUUID(), versionId: undefined, bytesSent: false, recovered: false, expired: false });
  };

  const enqueue = (files: FileList | File[], attachmentId?: string) => {
    const list = Array.from(files);
    const rejected: string[] = [];
    const created: UploadJob[] = [];
    for (const file of list) {
      const problem = validateAttachment(file.name, file.type, file.size);
      const ct = resolveContentType(file.name, file.type);
      if (problem || !ct) { rejected.push(`${file.name}: ${problem}`); continue; }
      created.push({
        localId: crypto.randomUUID(),
        file,
        contentType: ct,
        attachmentId,
        retryKey: crypto.randomUUID(),
        stage: "hashing",
        progress: 0,
      });
    }
    if (rejected.length) toast({ title: "Pominięto pliki", description: rejected.join("\n"), variant: "destructive" });
    if (!created.length) return;
    setJobs((j) => [...created, ...j]);
    // Sequential to keep memory and bandwidth predictable for large files.
    void created.reduce<Promise<void>>((p, job) => p.then(() => run(job)), Promise.resolve());
  };

  const pick = (attachmentId?: string) => {
    versionTarget.current = attachmentId;
    if (fileInput.current) {
      fileInput.current.multiple = !attachmentId;
      fileInput.current.click();
    }
  };

  const download = async (v: DocumentVersion) => {
    setDownloading(v.id);
    try {
      const blob = await downloadDocumentVersion(recordId, v.id, { cache: "no-store" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = v.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      toast({ title: "Nie udało się pobrać pliku", description: errMessage(e, "Spróbuj ponownie."), variant: "destructive" });
    } finally {
      setDownloading(null);
    }
  };

  const doDelete = () => {
    if (!confirm) return;
    const target = confirm;
    del.mutate({ id: recordId, versionId: target.id }, {
      onSuccess: () => { toast({ title: "Usunięto wersję", description: `${target.fileName} (v${target.version})` }); setConfirm(null); void refresh(); },
      onError: (e) => { toast({ title: "Nie udało się usunąć", description: errMessage(e, "Spróbuj ponownie."), variant: "destructive" }); void refresh(); },
    });
  };

  const groups = groupVersions(query.data ?? []);
  const activeJobs = jobs.filter((j) => j.stage !== "done");
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <section
      className={`space-y-3 ${compact ? "" : "border-t pt-4"}`}
      data-testid={`section-attachments-${recordId}`}
      onDragOver={canEdit ? (e) => { e.preventDefault(); setDragOver(true); } : undefined}
      onDragLeave={canEdit ? () => setDragOver(false) : undefined}
      onDrop={canEdit ? (e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files.length) enqueue(e.dataTransfer.files); } : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          <Paperclip className="h-3.5 w-3.5" /> Załączniki
          {groups.length > 0 && <span className="tabular-nums normal-case">({groups.length})</span>}
        </h2>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowFormatMatrix(true)} data-testid={`button-format-matrix-${recordId}`}>
            <Info className="mr-1.5 h-3.5 w-3.5" /> Formaty
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching} aria-label="Odśwież załączniki" data-testid={`button-refresh-attachments-${recordId}`}>
            <RotateCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
          </Button>
          {canEdit && (
            <Button type="button" variant="outline" size="sm" onClick={() => pick()} data-testid={`button-add-attachments-${recordId}`}>
              <Upload className="mr-2 h-4 w-4" /> Dodaj pliki
            </Button>
          )}
        </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        className="hidden"
        accept={ACCEPT_ATTR}
        data-testid={`input-attachment-files-${recordId}`}
        onChange={(e) => { if (e.target.files?.length) enqueue(e.target.files, versionTarget.current); e.target.value = ""; }}
      />

      {canEdit && dragOver && (
        <div className="rounded-md border border-dashed border-primary bg-primary/5 px-4 py-3 text-center text-sm text-primary">Upuść pliki, aby dodać je jako nowe załączniki</div>
      )}

      {activeJobs.length > 0 && (
        <ul className="space-y-2" data-testid="list-upload-jobs">
          {activeJobs.map((j) => (
            <li key={j.localId} className={`rounded-md border px-3 py-2 text-sm ${j.stage === "failed" ? "border-destructive/40 bg-destructive/5" : "bg-muted/30"}`} data-testid={`row-upload-${j.localId}`}>
              <div className="flex items-center gap-2">
                {j.stage === "failed" ? <AlertCircle className="h-4 w-4 shrink-0 text-destructive" /> : <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />}
                <span className="min-w-0 flex-1 truncate">{j.file.name}{j.attachmentId && <span className="text-muted-foreground"> · nowa wersja</span>}{j.recovered && <span className="text-muted-foreground"> · wznowiono</span>}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{stageLabel[j.stage]}{(j.stage === "hashing" || j.stage === "uploading") && ` ${Math.round(j.progress * 100)}%`}</span>
                {j.stage === "failed" && (
                  <>
                    {j.expired ? (
                      <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => startFresh(j)} data-testid={`button-new-transfer-${j.localId}`}>
                        <Upload className="mr-1 h-3.5 w-3.5" /> Nowe przesyłanie
                      </Button>
                    ) : (
                      <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => void run(j)} data-testid={`button-retry-upload-${j.localId}`}>
                        <RotateCw className="mr-1 h-3.5 w-3.5" /> Ponów
                      </Button>
                    )}
                    <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label="Odrzuć" onClick={() => dismiss(j)} data-testid={`button-dismiss-upload-${j.localId}`}>
                      <X className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
              {(j.stage === "hashing" || j.stage === "uploading") && (
                <div className="mt-2 h-1 overflow-hidden rounded bg-muted">
                  <div className="h-full origin-left bg-primary transition-transform" style={{ transform: `scaleX(${j.progress})` }} />
                </div>
              )}
              {j.error && <p role="alert" className="mt-1 text-xs text-destructive">{j.error}</p>}
            </li>
          ))}
        </ul>
      )}

      {query.isLoading ? (
        <div className="space-y-2" data-testid="loading-attachments">
          <Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" />
        </div>
      ) : query.isError ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <span>Nie udało się wczytać załączników. {errMessage(query.error, "")}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()} data-testid={`button-retry-attachments-${recordId}`}>Spróbuj ponownie</Button>
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground" data-testid={`empty-attachments-${recordId}`}>
          <FileStack className="h-5 w-5" />
          <span>Brak załączników.</span>
          {canEdit && <span className="text-xs">PDF, obrazy (PNG/JPG/WebP/GIF/BMP/SVG/TIFF), tekst/kod/HTML/Markdown, arkusze (CSV/TSV/XLSX/ODS), Office (DOCX/ODT/RTF/PPTX/ODP), audio/wideo do 512 MiB.</span>}
        </div>
      ) : (
        <ul className="divide-y rounded-md border" data-testid={`list-attachments-${recordId}`}>
          {groups.map((g) => {
            const open = expanded.has(g.attachmentId);
            return (
              <li key={g.attachmentId} className="px-3 py-2" data-testid={`row-attachment-${g.attachmentId}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => toggle(g.attachmentId)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm hover:text-primary" data-testid={`button-toggle-versions-${g.attachmentId}`}>
                    <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
                    <span className="truncate font-medium">{g.latest.fileName}</span>
                    <Badge variant="outline" className="shrink-0 text-[10px]">v{g.latest.version}</Badge>
                    {g.latest.legacy && <Badge variant="secondary" className="shrink-0 text-[10px]">OCR</Badge>}
                  </button>
                  <span className="text-xs text-muted-foreground tabular-nums">{formatBytes(g.latest.size)} · {g.versions.length} {g.versions.length === 1 ? "wersja" : g.versions.length < 5 ? "wersje" : "wersji"}</span>
                  <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setPreviewVersion(g.latest)} data-testid={`button-preview-latest-${g.attachmentId}`}>
                    <Eye className="mr-1 h-3.5 w-3.5" /> Podgląd
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7" disabled={downloading === g.latest.id} onClick={() => void download(g.latest)} data-testid={`button-download-latest-${g.attachmentId}`}>
                    {downloading === g.latest.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  </Button>
                  {canEdit && (
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => pick(g.attachmentId)} data-testid={`button-new-version-${g.attachmentId}`}>
                      <FilePlus2 className="mr-1 h-4 w-4" /> Nowa wersja
                    </Button>
                  )}
                </div>
                {open && (
                  <ol className="mt-2 space-y-1 border-l pl-4 ml-2" data-testid={`list-versions-${g.attachmentId}`}>
                    {g.versions.map((v) => (
                      <li key={v.id} className="flex flex-wrap items-center gap-2 text-xs" data-testid={`row-version-${v.id}`}>
                        <span className="font-medium tabular-nums">v{v.version}</span>
                        <span className="min-w-0 flex-1 truncate">{v.fileName}</span>
                        <span className="text-muted-foreground">{v.contentType}</span>
                        <span className="text-muted-foreground tabular-nums">{formatBytes(v.size)}</span>
                        <span className="text-muted-foreground">{format(new Date(v.createdAt), "dd.MM.yyyy HH:mm")}</span>
                        <span className="w-full font-mono text-[10px] text-muted-foreground break-all" title="SHA-256" data-testid={`text-sha-${v.id}`}>
                          SHA-256: {v.sha256 ?? "brak (plik historyczny)"}
                        </span>
                        <div className="flex w-full gap-1">
                          <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setPreviewVersion(v)} data-testid={`button-preview-${v.id}`}>
                            <Eye className="mr-1 h-3.5 w-3.5" /> Podgląd
                          </Button>
                          <Button type="button" size="sm" variant="outline" className="h-7" disabled={downloading === v.id} onClick={() => void download(v)} data-testid={`button-download-${v.id}`}>
                            {downloading === v.id ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />} Pobierz oryginał
                          </Button>
                          {canEdit && (v.legacy ? (
                            <span className="self-center text-muted-foreground">Plik powiązany z OCR nie może zostać usunięty osobno.</span>
                          ) : (
                            <Button type="button" size="sm" variant="ghost" className="h-7 text-destructive hover:text-destructive" onClick={() => setConfirm(v)} data-testid={`button-delete-version-${v.id}`}>
                              <Trash2 className="mr-1 h-3.5 w-3.5" /> Usuń
                            </Button>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o && !del.isPending) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Usunąć wersję pliku?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm && <>Wersja v{confirm.version} pliku „{confirm.fileName}” zostanie trwale usunięta. Pozostałe wersje pozostaną bez zmian. Rekord może być powiązany z wieloma sprawami — zmiana będzie widoczna we wszystkich.</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={del.isPending} data-testid="button-cancel-delete-version">Anuluj</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); doDelete(); }}
              disabled={del.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-version"
            >
              {del.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Usuń
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DocumentPreviewModal
        recordId={recordId}
        groups={groups}
        activeVersion={previewVersion}
        onSelectVersion={setPreviewVersion}
        onClose={() => setPreviewVersion(null)}
        onDownload={(v) => void download(v)}
        downloadingId={downloading}
        onOpenFormatMatrix={() => setShowFormatMatrix(true)}
        onExtractFields={canEdit && supportsFieldExtraction(previewVersion)
          ? () => {
              setExtractionVersion(previewVersion);
              setPreviewVersion(null);
            }
          : undefined}
      />

      <FieldExtractionDialog
        open={!!extractionVersion}
        onOpenChange={(open) => { if (!open) setExtractionVersion(null); }}
        recordId={recordId}
        documentVersion={extractionVersion}
      />

      <FormatMatrixDialog open={showFormatMatrix} onOpenChange={setShowFormatMatrix} />
    </section>
  );
}
