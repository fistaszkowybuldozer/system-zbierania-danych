import { Feather } from "@expo/vector-icons";
import {
  getGetCaseWorkingNoteQueryKey,
  getListDiscussionQueryKey,
  getListDiscussionMentionCandidatesQueryKey,
  getListNotificationsQueryKey,
  listDiscussion,
  useCreateDiscussionComment,
  useDeleteDiscussionComment,
  useEditDiscussionComment,
  useGetCaseWorkingNote,
  useListDiscussionMentionCandidates,
  useSaveCaseWorkingNote,
  type DiscussionComment,
  type DiscussionEntityType,
  type DiscussionMentionCandidate,
} from "@workspace/api-client-react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import React, { useRef, useState } from "react";
import { ActivityIndicator, Alert, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useColors } from "@/hooks/useColors";

const PAGE_SIZE = 20;
const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

export function DiscussionSection({ entityType, entityId }: { entityType: DiscussionEntityType; entityId: number }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<DiscussionMentionCandidate[]>([]);
  const [replyTo, setReplyTo] = useState<DiscussionComment | null>(null);
  const [editing, setEditing] = useState<DiscussionComment | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ body: string; id: string } | null>(null);
  const queryKey = getListDiscussionQueryKey(entityType, entityId, { limit: PAGE_SIZE });
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listDiscussion(entityType, entityId, { limit: PAGE_SIZE, offset: pageParam }),
    getNextPageParam: (last) => last.offset + last.entries.length < last.total ? last.offset + last.entries.length : undefined,
  });
  const create = useCreateDiscussionComment();
  const edit = useEditDiscussionComment();
  const remove = useDeleteDiscussionComment();
  const mentionSearch = draft.match(/(?:^|\s)@([^\s@]{1,50})$/)?.[1] ?? "";
  const candidates = useListDiscussionMentionCandidates(entityType, entityId, { query: mentionSearch }, {
    query: {
      queryKey: getListDiscussionMentionCandidatesQueryKey(entityType, entityId, { query: mentionSearch }),
      enabled: mentionSearch.length > 0,
    },
  });
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? [];
  const card = { borderWidth: 1 as const, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 8, padding: 14, gap: 12 };
  const input = { borderWidth: 1 as const, borderColor: colors.border, borderRadius: 6, padding: 10, color: colors.text, backgroundColor: colors.background, minHeight: 44 };

  const addMention = (candidate: DiscussionMentionCandidate) => {
    setDraft((value) => value.replace(/(?:^|\s)@([^\s@]{1,50})$/, (match) =>
      `${match.startsWith(" ") ? " " : ""}@${candidate.displayName} `));
    setSelectedMentions((items) => items.some((item) => item.userId === candidate.userId) ? items : [...items, candidate]);
  };

  const submit = () => {
    const body = draft.trim();
    if (!body) return;
    setError(null);
    const clientRequestId = request.current?.body === body ? request.current.id : newRequestId();
    request.current = { body, id: clientRequestId };
    create.mutate({
      entityType,
      entityId,
      data: {
        content: body,
        parentId: replyTo?.id ?? null,
        clientRequestId,
        mentionedUserIds: selectedMentions.filter((person) => body.includes(`@${person.displayName}`)).map((person) => person.userId),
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
      onError: () => setError("Nie udało się wysłać. Ponów próbę; powtórzenie nie utworzy duplikatu."),
    });
  };

  const saveEdit = (comment: DiscussionComment) => edit.mutate(
    { commentId: comment.id, data: { content: editDraft, expectedVersion: comment.version } },
    {
      onSuccess: () => { setEditing(null); void queryClient.invalidateQueries({ queryKey }); },
      onError: () => setError("Wypowiedź zmieniła się lub nie mogła zostać zapisana. Odśwież dyskusję."),
    },
  );
  const deleteComment = (comment: DiscussionComment) => Alert.alert(
    "Usunąć wypowiedź?",
    "Ślad usunięcia pozostanie w historii.",
    [
      { text: "Anuluj", style: "cancel" },
      { text: "Usuń", style: "destructive", onPress: () => remove.mutate(
        { commentId: comment.id, params: { expectedVersion: comment.version } },
        {
          onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
          onError: () => setError("Nie udało się usunąć. Odśwież dyskusję i spróbuj ponownie."),
        },
      ) },
    ],
  );

  return (
    <View style={card} testID={`discussion-${entityType}-${entityId}`}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: "700" }}>Dyskusja</Text>
      {query.isLoading ? <ActivityIndicator color={colors.primary} />
        : query.isError ? <View style={{ gap: 8 }}>
          <Text accessibilityRole="alert" style={{ color: colors.destructive }}>Nie udało się pobrać dyskusji.</Text>
          <Action label="Spróbuj ponownie" colors={colors} onPress={() => void query.refetch()} />
        </View>
        : entries.length === 0 ? <Text style={{ color: colors.mutedForeground }}>Brak wypowiedzi. Rozpocznij dyskusję w kontekście {entityType === "case" ? "sprawy" : "dokumentu"}.</Text>
          : entries.map((comment) => (
            <View key={comment.id} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, padding: 10, gap: 7, marginLeft: comment.parentId ? 14 : 0 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ color: colors.text, fontWeight: "600", flexShrink: 1 }}>{comment.authorName}</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{new Date(comment.createdAt).toLocaleString()}</Text>
              </View>
              {editing?.id === comment.id ? (
                <>
                  <TextInput value={editDraft} onChangeText={setEditDraft} multiline maxLength={10000} accessibilityLabel="Edytuj wypowiedź" style={[input, { minHeight: 80, textAlignVertical: "top" }]} />
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Action label="Zapisz" colors={colors} onPress={() => saveEdit(comment)} disabled={edit.isPending || !editDraft.trim()} />
                    <Action label="Anuluj" colors={colors} onPress={() => setEditing(null)} />
                  </View>
                </>
              ) : <Text selectable style={{ color: colors.text, lineHeight: 21 }}>{comment.content}</Text>}
              {!comment.deletedAt && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
                {!comment.parentId && <TouchableOpacity onPress={() => { setReplyTo(comment); setEditing(null); setDraft(""); setSelectedMentions([]); }} accessibilityRole="button" accessibilityLabel="Odpowiedz">
                  <Text style={{ color: colors.primary }}>Odpowiedz</Text>
                </TouchableOpacity>}
                {comment.canEdit && <>
                  <TouchableOpacity onPress={() => { setEditing(comment); setEditDraft(comment.content); }} accessibilityRole="button"><Text style={{ color: colors.primary }}>Edytuj</Text></TouchableOpacity>
                  <TouchableOpacity onPress={() => deleteComment(comment)} accessibilityRole="button"><Text style={{ color: colors.destructive }}>Usuń</Text></TouchableOpacity>
                </>}
              </View>}
            </View>
          ))}
      {query.hasNextPage && <Action label={query.isFetchingNextPage ? "Pobieranie…" : "Pokaż starsze wypowiedzi"} colors={colors} onPress={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage} />}
      {replyTo && <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: colors.mutedForeground }}>Odpowiedź dla {replyTo.authorName}</Text>
        <TouchableOpacity onPress={() => setReplyTo(null)}><Text style={{ color: colors.primary }}>Anuluj</Text></TouchableOpacity>
      </View>}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        multiline
        maxLength={10000}
        placeholder="Napisz wypowiedź. Wpisz @, aby oznaczyć osobę."
        placeholderTextColor={colors.mutedForeground}
        accessibilityLabel="Nowa wypowiedź"
        testID="discussion-composer"
        style={[input, { minHeight: 92, textAlignVertical: "top" }]}
      />
      {mentionSearch !== "" && <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, overflow: "hidden" }}>
        {candidates.isLoading ? <ActivityIndicator style={{ padding: 10 }} color={colors.primary} />
          : candidates.isError ? <Text style={{ color: colors.destructive, padding: 10 }}>Nie udało się pobrać osób.</Text>
            : candidates.data?.length ? candidates.data.map((person) => (
              <TouchableOpacity key={person.userId} onPress={() => addMention(person)} style={{ padding: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Text style={{ color: colors.text }}>{person.displayName}</Text>
              </TouchableOpacity>
            )) : <Text style={{ color: colors.mutedForeground, padding: 10 }}>Brak osób z dostępem do tego kontekstu.</Text>}
      </View>}
      {!!selectedMentions.length && <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Oznaczeni: {selectedMentions.map((person) => person.displayName).join(", ")}</Text>}
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>}
      <Action label={create.isPending ? "Wysyłanie…" : "Wyślij"} colors={colors} onPress={submit} disabled={!draft.trim() || create.isPending} icon="send" />
    </View>
  );
}

export function CaseWorkingNoteSection({ caseId }: { caseId: number }) {
  const colors = useColors();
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
        setError("Notatka zmieniła się. Wczytaj aktualną wersję przed kolejną próbą.");
        void queryClient.invalidateQueries({ queryKey: getGetCaseWorkingNoteQueryKey(caseId) });
      },
    });
  };
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 14, gap: 10 }} testID="case-working-note">
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: "700" }}>Notatka robocza</Text>
      {query.isLoading ? <ActivityIndicator color={colors.primary} />
        : query.isError || !note ? <View style={{ gap: 8 }}>
          <Text accessibilityRole="alert" style={{ color: colors.destructive }}>Nie udało się pobrać notatki.</Text>
          <Action label="Ponów" colors={colors} onPress={() => void query.refetch()} />
        </View>
        : <>
          <TextInput
            value={value}
            onChangeText={setDraft}
            multiline
            maxLength={50000}
            accessibilityLabel="Notatka robocza sprawy"
            placeholder="Dodaj notatkę roboczą do sprawy"
            placeholderTextColor={colors.mutedForeground}
            style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, minHeight: 110, padding: 10, textAlignVertical: "top", color: colors.text, backgroundColor: colors.background }}
          />
          <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Wersja {note.version}{note.updatedByName ? ` · ${note.updatedByName}` : ""}</Text>
          <Action label={save.isPending ? "Zapisywanie…" : "Zapisz notatkę"} colors={colors} onPress={saveNote} disabled={!dirty || save.isPending} />
          {!!error && <View style={{ gap: 8 }}>
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>
            <Action label="Wczytaj aktualną wersję" colors={colors} onPress={() => { setDraft(null); void query.refetch(); }} />
          </View>}
          {!!query.data?.history.length && <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10, gap: 8 }}>
            <Text style={{ color: colors.text, fontWeight: "600" }}>Historia notatki</Text>
            {(query.data?.history ?? []).map((revision) => (
              <View key={revision.id} style={{ borderLeftWidth: 2, borderLeftColor: colors.primary, paddingLeft: 9, gap: 3 }}>
                <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>Wersja {revision.version} · {revision.actorName} · {new Date(revision.createdAt).toLocaleString()}</Text>
                <Text selectable style={{ color: colors.text }}>{revision.content || "Pusta notatka"}</Text>
              </View>
            ))}
          </View>}
        </>}
    </View>
  );
}

function Action({ label, onPress, colors, disabled, icon }: {
  label: string;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
  disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>["name"];
}) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" style={{
      minHeight: 42, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 7,
      borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: 12,
      backgroundColor: disabled ? colors.background : colors.card, opacity: disabled ? 0.55 : 1,
    }}>
      {icon && <Feather name={icon} size={15} color={colors.primary} />}
      <Text style={{ color: colors.primary, fontWeight: "600" }}>{label}</Text>
    </TouchableOpacity>
  );
}
