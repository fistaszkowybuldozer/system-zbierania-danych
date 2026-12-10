import { useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  getListDiscussionQueryKey,
  getGetCaseWorkingNoteQueryKey,
  getListDiscussionMentionCandidatesQueryKey,
  listDiscussion,
  useCreateDiscussionComment,
  useDeleteDiscussionComment,
  useEditDiscussionComment,
  useListDiscussionMentionCandidates,
  getListNotificationsQueryKey,
  type DiscussionEntityType,
  type DiscussionComment,
  type DiscussionMentionCandidate,
  useGetCaseWorkingNote,
  useSaveCaseWorkingNote,
} from "@workspace/api-client-react";
import { format } from "date-fns";
import { MessageCircle, Loader2, Send, Reply, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const PAGE_SIZE = 20;
const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

export function DiscussionSection({ entityType, entityId }: { entityType: DiscussionEntityType; entityId: number }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<DiscussionMentionCandidate[]>([]);
  const [replyTo, setReplyTo] = useState<DiscussionComment | null>(null);
  const [editing, setEditing] = useState<DiscussionComment | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const request = useRef<{ body: string; id: string } | null>(null);
  const discussionQuery = useInfiniteQuery({
    queryKey: getListDiscussionQueryKey(entityType, entityId, { limit: PAGE_SIZE }),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listDiscussion(entityType, entityId, { limit: PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (last) => last.offset + last.entries.length < last.total ? last.offset + last.entries.length : undefined,
  });
  const mentions = useCreateDiscussionComment();
  const edit = useEditDiscussionComment();
  const remove = useDeleteDiscussionComment();
  const queryKey = getListDiscussionQueryKey(entityType, entityId, { limit: PAGE_SIZE });
  const comments = useMemo(() => discussionQuery.data?.pages.flatMap((page) => page.entries) ?? [], [discussionQuery.data]);
  const mentionSearch = draft.match(/(?:^|\s)@([^\s@]{1,50})$/)?.[1] ?? "";
  const suggestions = useListDiscussionMentionCandidates(entityType, entityId, { query: mentionSearch }, {
    query: {
      queryKey: getListDiscussionMentionCandidatesQueryKey(entityType, entityId, { query: mentionSearch }),
      enabled: mentionSearch.length > 0,
    },
  });

  const addMention = (candidate: DiscussionMentionCandidate) => {
    setDraft((value) => value.replace(/(?:^|\s)@([^\s@]{1,50})$/, (match) =>
      `${match.startsWith(" ") ? " " : ""}@${candidate.displayName} `));
    setSelectedMentions((items) => items.some((item) => item.userId === candidate.userId) ? items : [...items, candidate]);
  };

  const submit = () => {
    const body = draft.trim();
    if (!body) return;
    setLocalError(null);
    const clientRequestId = request.current?.body === body ? request.current.id : newRequestId();
    request.current = { body, id: clientRequestId };
    mentions.mutate({
      entityType,
      entityId,
      data: {
        content: body,
        parentId: replyTo?.id ?? null,
        clientRequestId,
        mentionedUserIds: selectedMentions
          .filter((candidate) => body.includes(`@${candidate.displayName}`))
          .map((candidate) => candidate.userId),
      },
    }, {
      onSuccess: () => {
        setDraft("");
        setSelectedMentions([]);
        setReplyTo(null);
        request.current = null;
        void queryClient.invalidateQueries({ queryKey });
        void queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      },
      onError: () => setLocalError("Nie udało się wysłać wypowiedzi. Ponów próbę; powtórzenie nie utworzy duplikatu."),
    });
  };

  const saveEdit = (comment: DiscussionComment) => {
    edit.mutate({ commentId: comment.id, data: { content: editDraft, expectedVersion: comment.version } }, {
      onSuccess: () => {
        setEditing(null);
        void queryClient.invalidateQueries({ queryKey });
      },
      onError: () => setLocalError("Nie udało się zmienić wypowiedzi. Odśwież dyskusję i spróbuj ponownie."),
    });
  };

  const deleteComment = (comment: DiscussionComment) => {
    if (!window.confirm("Usunąć własną wypowiedź? Zostanie zachowany ślad usunięcia.")) return;
    remove.mutate({ commentId: comment.id, params: { expectedVersion: comment.version } }, {
      onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
      onError: () => setLocalError("Nie udało się usunąć wypowiedzi. Odśwież dyskusję i spróbuj ponownie."),
    });
  };

  const hasError = localError || discussionQuery.isError;
  return (
    <Card data-testid={`discussion-${entityType}-${entityId}`}>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4" />Dyskusja</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {discussionQuery.isLoading ? (
          <div role="status" className="flex justify-center py-5"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : comments.length === 0 && !discussionQuery.isError ? (
          <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">Brak wypowiedzi. Rozpocznij dyskusję w kontekście tego {entityType === "case" ? "sprawy" : "dokumentu"}.</p>
        ) : (
          <ol className="space-y-3">
            {comments.map((comment) => (
              <li key={comment.id} className={`rounded-md border p-3 ${comment.parentId ? "ml-6 bg-muted/30" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">{comment.authorName}</p>
                  <p className="text-xs text-muted-foreground">{format(new Date(comment.createdAt), "dd.MM.yyyy HH:mm")}{new Date(comment.updatedAt).getTime() > new Date(comment.createdAt).getTime() ? " · edytowano" : ""}</p>
                </div>
                {editing?.id === comment.id ? (
                  <div className="mt-2 space-y-2">
                    <Textarea value={editDraft} maxLength={10000} onChange={(event) => setEditDraft(event.target.value)} aria-label="Edytuj wypowiedź" />
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => saveEdit(comment)} disabled={edit.isPending || !editDraft.trim()}>Zapisz</Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing(null)}>Anuluj</Button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
                )}
                {!comment.deletedAt && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!comment.parentId && <Button size="sm" variant="ghost" onClick={() => { setReplyTo(comment); setEditing(null); setDraft(""); setSelectedMentions([]); }}><Reply className="mr-1 h-3.5 w-3.5" />Odpowiedz</Button>}
                    {comment.canEdit && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => { setEditing(comment); setEditDraft(comment.content); }}><Pencil className="mr-1 h-3.5 w-3.5" />Edytuj</Button>
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => deleteComment(comment)} disabled={remove.isPending}><Trash2 className="mr-1 h-3.5 w-3.5" />Usuń</Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {discussionQuery.isError && !localError && (
          <div role="alert" className="space-y-2 text-sm text-destructive">Nie udało się pobrać dyskusji.
            <Button size="sm" variant="outline" onClick={() => void discussionQuery.refetch()}>Spróbuj ponownie</Button>
          </div>
        )}
        {discussionQuery.hasNextPage && (
          <Button variant="outline" size="sm" className="w-full" disabled={discussionQuery.isFetchingNextPage} onClick={() => void discussionQuery.fetchNextPage()}>
            {discussionQuery.isFetchingNextPage && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Pokaż starsze wypowiedzi
          </Button>
        )}
        {replyTo && <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2 text-xs">Odpowiedź dla {replyTo.authorName}<Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>Anuluj</Button></div>}
        <div className="relative space-y-2">
          <Textarea
            value={draft}
            maxLength={10000}
            placeholder="Napisz wypowiedź. Wpisz @, aby oznaczyć osobę."
            onChange={(event) => setDraft(event.target.value)}
            aria-label="Nowa wypowiedź"
            data-testid="discussion-composer"
          />
          {mentionSearch && (
            <div className="absolute bottom-full left-0 z-10 mb-1 max-h-48 w-full overflow-auto rounded-md border bg-popover shadow-md" role="listbox" aria-label="Osoby do oznaczenia">
              {suggestions.isLoading ? <p className="p-3 text-xs text-muted-foreground">Wyszukiwanie…</p>
                : suggestions.isError ? <p className="p-3 text-xs text-destructive">Nie udało się pobrać osób.</p>
                : suggestions.data?.length ? suggestions.data.map((candidate) => (
                  <button key={candidate.userId} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => addMention(candidate)}>{candidate.displayName}</button>
                )) : <p className="p-3 text-xs text-muted-foreground">Brak osób z dostępem do tego kontekstu.</p>}
            </div>
          )}
          {replyTo === null && selectedMentions.length > 0 && <p className="text-xs text-muted-foreground">Oznaczeni: {selectedMentions.map((candidate) => candidate.displayName).join(", ")}</p>}
          <div className="flex justify-end"><Button onClick={submit} disabled={!draft.trim() || mentions.isPending} data-testid="discussion-send">{mentions.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Wyślij</Button></div>
        </div>
        {hasError && <p role="alert" className="text-sm text-destructive">{localError ?? "Nie udało się wykonać operacji."}</p>}
      </CardContent>
    </Card>
  );
}

export function CaseWorkingNoteSection({ caseId }: { caseId: number }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useGetCaseWorkingNote(caseId, { query: { queryKey: getGetCaseWorkingNoteQueryKey(caseId), enabled: caseId > 0 } });
  const save = useSaveCaseWorkingNote();
  const note = query.data?.note;
  const value = draft ?? note?.content ?? "";
  const dirty = !!note && value !== note.content;
  const saveNote = () => {
    if (!note || !dirty) return;
    setError(null);
    save.mutate({ id: caseId, data: { content: value, expectedVersion: note.version } }, {
      onSuccess: () => {
        setDraft(null);
        void queryClient.invalidateQueries({ queryKey: getGetCaseWorkingNoteQueryKey(caseId) });
      },
      onError: () => {
        setError("Notatka zmieniła się lub nie mogła zostać zapisana. Odśwież historię przed kolejną próbą.");
        void queryClient.invalidateQueries({ queryKey: getGetCaseWorkingNoteQueryKey(caseId) });
      },
    });
  };
  return (
    <Card data-testid="case-working-note">
      <CardHeader className="pb-3"><CardTitle className="text-base">Notatka robocza</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {query.isLoading ? <div role="status" className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div>
          : query.isError || !note ? <div role="alert" className="text-sm text-destructive">Nie udało się pobrać notatki. <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Ponów</Button></div>
          : <>
            <Textarea value={value} maxLength={50000} onChange={(event) => setDraft(event.target.value)} placeholder="Dodaj notatkę roboczą do sprawy" aria-label="Notatka robocza sprawy" />
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">Wersja {note.version}{note.updatedByName ? ` · ${note.updatedByName}` : ""}</p>
              <Button onClick={saveNote} disabled={!dirty || save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz notatkę</Button>
            </div>
            {error && <div role="alert" className="space-y-1 text-sm text-destructive">{error}<Button size="sm" variant="outline" onClick={() => { setDraft(null); void query.refetch(); }}>Wczytaj aktualną wersję</Button></div>}
            {(query.data?.history.length ?? 0) > 0 && (
              <details className="rounded border p-3">
                <summary className="cursor-pointer text-sm font-medium">Historia notatki ({query.data?.history.length ?? 0})</summary>
                <ol className="mt-3 space-y-3">
                  {(query.data?.history ?? []).map((revision) => <li key={revision.id} className="border-l-2 pl-3">
                    <p className="text-xs font-medium">Wersja {revision.version} · {revision.actorName} · {format(new Date(revision.createdAt), "dd.MM.yyyy HH:mm")}</p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{revision.content || "Pusta notatka"}</p>
                  </li>)}
                </ol>
              </details>
            )}
          </>}
      </CardContent>
    </Card>
  );
}
