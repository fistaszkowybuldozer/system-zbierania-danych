// Non-secret upload receipts so a reselected file after reload reuses its
// retryKey. Never stores signed URLs, tokens or file bytes.
export interface ReceiptScope {
  userId: string;
  workspaceId: number;
  recordId: number;
  attachmentId?: string;
  sha256: string;
  size: number;
  contentType: string;
  fileName: string;
}

export interface UploadReceipt {
  retryKey: string;
  versionId?: string;
  bytesSent?: boolean;
  savedAt: number;
}

const PREFIX = "attachment-receipt:v1:";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function receiptKey(s: ReceiptScope): string {
  return PREFIX + [s.userId, s.workspaceId, s.recordId, s.attachmentId ?? "new", s.sha256, s.size, s.contentType, encodeURIComponent(s.fileName)].join(":");
}

function store(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function readReceipt(s: ReceiptScope, now = Date.now()): UploadReceipt | null {
  const ls = store();
  if (!ls) return null;
  try {
    const raw = ls.getItem(receiptKey(s));
    if (!raw) return null;
    const r = JSON.parse(raw) as UploadReceipt;
    if (typeof r.retryKey !== "string" || now - r.savedAt > TTL_MS) { ls.removeItem(receiptKey(s)); return null; }
    return { retryKey: r.retryKey, versionId: typeof r.versionId === "string" ? r.versionId : undefined, bytesSent: !!r.bytesSent, savedAt: r.savedAt };
  } catch { return null; }
}

export function writeReceipt(s: ReceiptScope, r: Omit<UploadReceipt, "savedAt">, now = Date.now()): void {
  const ls = store();
  if (!ls) return;
  try {
    const safe: UploadReceipt = { retryKey: r.retryKey, versionId: r.versionId, bytesSent: !!r.bytesSent, savedAt: now };
    ls.setItem(receiptKey(s), JSON.stringify(safe));
  } catch { /* quota or privacy mode: in-memory retry still works */ }
}

export function removeReceipt(s: ReceiptScope): void {
  try { store()?.removeItem(receiptKey(s)); } catch { /* ignore */ }
}

export function pruneReceipts(now = Date.now()): void {
  const ls = store();
  if (!ls) return;
  try {
    for (let i = ls.length - 1; i >= 0; i--) {
      const k = ls.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      try {
        const r = JSON.parse(ls.getItem(k) ?? "") as UploadReceipt;
        if (!(now - r.savedAt <= TTL_MS)) ls.removeItem(k);
      } catch { ls.removeItem(k); }
    }
  } catch { /* ignore */ }
}
