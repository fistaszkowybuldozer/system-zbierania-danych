import { useState, useEffect, useRef } from "react";
import { useLocation, useParams } from "wouter";
import { 
  useGetRecord, 
  useUpdateRecord, 
  useDeleteRecord,
  useListTags, 
  useCreateTag, 
  getListRecordsQueryKey, 
  getGetRecordsSummaryQueryKey,
  getGetRecordQueryKey,
  useGetMe,
  getGetMeQueryKey,
   getListTagsQueryKey,
   getGetRecordHistoryQueryKey,
   getListNotificationsQueryKey,
   type RecordWithTags,
   type ObjectType,
   useListObjectTypes,
} from "@workspace/api-client-react";
import { validateValues } from "@workspace/api-client-react/forms";
import { RecordTypedSection, findDefinition } from "@/components/record-typed-section";
import { TypedValuesView, VersionBadge, appendText, isTypedDraft, pickKnownValues, type TypedDraft } from "@/components/typed-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Plus, X, Trash2 } from "lucide-react";
import { Link } from "wouter";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useUser } from "@clerk/react";
import { format } from "date-fns";
import { RecordHistorySection } from "@/components/record-history-section";
import { RecordCasesSection } from "@/components/case-shared";
import { RecordSourcePreview } from "@/components/record-source-preview";
import { RecordAttachments } from "@/components/record-attachments";
import { DocumentAnalysisPanel } from "@/components/document-analysis-panel";
import { WorkflowPanel } from "@/components/workflow-panel";
import { useScopedDraft } from "@/hooks/use-scoped-draft";
import { WorkFieldsSection, type WorkFieldsValue } from "@/components/work-fields";
import { DiscussionSection } from "@/components/discussion-section";

function typedFromRecord(r: RecordWithTags, types: ObjectType[] | undefined): TypedDraft | null {
  const t = r.typedObject;
  if (!t) return null;
  const found = findDefinition(types, t.typeId, t.schemaVersion);
  return {
    typeId: t.typeId,
    schemaVersion: t.schemaVersion,
    typeName: found.type?.name ?? `Typ #${t.typeId}`,
    values: t.values,
    definition: found.version?.definition ?? null,
  };
}

export default function RecordEdit() {
  const { id } = useParams();
  return <RecordEditForm key={id} />;
}
function RecordEditForm() {
  const { id: idStr } = useParams();
  const id = Number(idStr);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });

  const savedDraft = useScopedDraft(`edit-record:${id}`, {
    title: "", content: "", location: "", selectedTagIds: [] as number[], expectedVersion: null as number | null,
    typed: null as TypedDraft | null,
    workFields: { assigneeId: null, dueAt: null, dueTimezone: null, priority: null } as WorkFieldsValue,
  });
  const { title, content, location, selectedTagIds, expectedVersion } = savedDraft.draft;
  const workFields = savedDraft.draft.workFields ?? {
    assigneeId: null, dueAt: null, dueTimezone: null, priority: null,
  };
  const setWorkFields = (value: WorkFieldsValue) =>
    savedDraft.setDraft((d) => ({ ...d, workFields: value }));
  const typed = isTypedDraft(savedDraft.draft.typed) ? savedDraft.draft.typed : null;
  const setTyped = (value: TypedDraft | null) => savedDraft.setDraft((d) => ({ ...d, typed: value }));
  const [showTypedErrors, setShowTypedErrors] = useState(false);
  const objectTypes = useListObjectTypes();
  const setTitle = (value: string) => savedDraft.setDraft((d) => ({ ...d, title: value }));
  const setContent = (value: string) => savedDraft.setDraft((d) => ({ ...d, content: value }));
  const setStorageLocation = (value: string) => savedDraft.setDraft((d) => ({ ...d, location: value }));
  const setExpectedVersion = (value: number) => savedDraft.setDraft((d) => ({ ...d, expectedVersion: value }));
  const setSelectedTagIds = (value: number[] | ((previous: number[]) => number[])) =>
    savedDraft.setDraft((d) => ({ ...d, selectedTagIds: typeof value === "function" ? value(d.selectedTagIds) : value }));
  const [newTagName, setNewTagName] = useState("");
  const [conflictRecord, setConflictRecord] = useState<RecordWithTags | null>(null);
  const initializedRecordId = useRef<number | null>(null);
  
  const { data: tags } = useListTags();
  const { data: record, isLoading, error, refetch } = useGetRecord(id, {
    query: { enabled: !!id, queryKey: getGetRecordQueryKey(id) } 
  });
  const updateRecord = useUpdateRecord();
  const deleteRecord = useDeleteRecord();
  const createTag = useCreateTag();

  useEffect(() => {
    if (record && initializedRecordId.current !== id) {
      initializedRecordId.current = id;
      if (expectedVersion === null) savedDraft.setDraft({
        title: record.title, content: record.content, location: record.location ?? "",
        selectedTagIds: record.tags.map((t) => t.id), expectedVersion: record.version,
        typed: typedFromRecord(record, objectTypes.data),
        workFields: {
          assigneeId: record.assigneeId ?? null,
          dueAt: record.dueAt ?? null,
          dueTimezone: record.dueTimezone ?? null,
          priority: record.priority ?? null,
        },
      });
      setConflictRecord(null);
    }
  }, [id, record]);

  // Older drafts saved before typed objects existed: adopt the record's pinned values.
  useEffect(() => {
    if (!record?.typedObject) return;
    savedDraft.setDraft((d) => (d.typed ? d : { ...d, typed: typedFromRecord(record, objectTypes.data) }));
  }, [record]);

  // Backfill the definition snapshot once types arrive; never touches values.
  useEffect(() => {
    const types = objectTypes.data;
    if (!types) return;
    savedDraft.setDraft((d) => {
      const t = isTypedDraft(d.typed) ? d.typed : null;
      if (!t || t.definition) return d;
      const found = findDefinition(types, t.typeId, t.schemaVersion);
      if (!found.version) return d;
      return { ...d, typed: { ...t, typeName: found.type?.name ?? t.typeName, definition: found.version.definition } };
    });
  }, [objectTypes.data]);

  const buildTypedObject = (): { ok: true; value?: { typeId: number; schemaVersion: number; values: Record<string, string | number | string[] | null> } } | { ok: false } => {
    if (!typed || !typed.definition) return { ok: true };
    try {
      const values = validateValues(typed.definition, pickKnownValues(typed.definition, typed.values));
      return { ok: true, value: { typeId: typed.typeId, schemaVersion: typed.schemaVersion, values } };
    } catch (err) {
      setShowTypedErrors(true);
      toast({ title: "Popraw pola formularza", description: err instanceof Error ? err.message : "Nieprawidłowe wartości.", variant: "destructive" });
      return { ok: false };
    }
  };

  const toggleTag = (tagId: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((t) => t !== tagId) : [...prev, tagId]
    );
  };

  const handleCreateTag = async (e: React.KeyboardEvent | React.MouseEvent) => {
    if ("key" in e && e.key !== "Enter") return;
    e.preventDefault();
    if (!newTagName.trim()) return;
    try {
      const tag = await createTag.mutateAsync({ data: { name: newTagName.trim() } });
      setSelectedTagIds((prev) => [...prev, tag.id]);
      setNewTagName("");
      queryClient.invalidateQueries({ queryKey: getListTagsQueryKey() });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się utworzyć tagu.", variant: "destructive" });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      toast({ title: "Błąd", description: "Tytuł i treść są wymagane.", variant: "destructive" });
      return;
    }
    if (expectedVersion === null) return;
    const built = buildTypedObject();
    if (!built.ok) return;

    const saveDraft = async (version: number) => updateRecord.mutateAsync({
      id,
      data: {
        expectedVersion: version, title, content, location: location || null, tagIds: selectedTagIds,
        ...workFields,
        ...(built.value ? { typedObject: built.value } : {}),
      },
    });
    try {
      await saveDraft(expectedVersion);
      savedDraft.clear();
      queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetRecordQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      toast({ title: "Sukces", description: "Zapisano zmiany." });
      setLocation("/records");
    } catch (error) {
      const apiError = error as { status?: number; data?: unknown };
      const payload = apiError.data as {
        code?: string;
        current?: RecordWithTags;
      } | null;
      if (
        apiError.status === 409 &&
        payload?.code === "record_version_conflict" &&
        payload.current
      ) {
        setConflictRecord(payload.current);
        queryClient.setQueryData(getGetRecordQueryKey(id), payload.current);
        return;
      }
      toast({ title: "Błąd", description: "Wystąpił błąd podczas aktualizacji.", variant: "destructive" });
    }
  };

  const loadConflictVersion = () => {
    if (!conflictRecord) return;
    setTitle(conflictRecord.title);
    setContent(conflictRecord.content);
    setStorageLocation(conflictRecord.location ?? "");
    setSelectedTagIds(conflictRecord.tags.map((tag) => tag.id));
    setExpectedVersion(conflictRecord.version);
    setTyped(typedFromRecord(conflictRecord, objectTypes.data));
    setWorkFields({
      assigneeId: conflictRecord.assigneeId ?? null,
      dueAt: conflictRecord.dueAt ?? null,
      dueTimezone: conflictRecord.dueTimezone ?? null,
      priority: conflictRecord.priority ?? null,
    });
    setShowTypedErrors(false);
    setConflictRecord(null);
  };

  const reapplyDraftToConflictVersion = async () => {
    if (!conflictRecord) return;
    const built = buildTypedObject();
    if (!built.ok) return;
    const versionToApply = conflictRecord.version;
    setExpectedVersion(versionToApply);
    try {
      await updateRecord.mutateAsync({
        id,
        data: {
          expectedVersion: versionToApply,
          title,
          content,
          location: location || null,
          tagIds: selectedTagIds,
          ...workFields,
          ...(built.value ? { typedObject: built.value } : {}),
        },
      });
      savedDraft.clear();
      queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetRecordQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(id) });
      queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      toast({ title: "Sukces", description: "Zapisano zmiany." });
      setLocation("/records");
    } catch (error) {
      const apiError = error as { status?: number; data?: unknown };
      const payload = apiError.data as {
        code?: string;
        current?: RecordWithTags;
      } | null;
      if (
        apiError.status === 409 &&
        payload?.code === "record_version_conflict" &&
        payload.current
      ) {
        setConflictRecord(payload.current);
        queryClient.setQueryData(getGetRecordQueryKey(id), payload.current);
        return;
      }
      toast({ title: "Błąd", description: "Nie udało się ponownie zapisać szkicu.", variant: "destructive" });
    }
  };

  const handleDelete = async () => {
    try {
      await deleteRecord.mutateAsync({ id });
      queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetRecordsSummaryQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
      toast({ title: "Sukces", description: "Rekord został usunięty." });
      setLocation("/records");
    } catch {
      toast({ title: "Błąd", description: "Nie udało się usunąć rekordu.", variant: "destructive" });
    }
  };

  if (isLoading) {
    return <div className="flex justify-center py-10"><Loader2 className="h-8 w-8 animate-spin" /></div>;
  }

  if (!record) {
    if (error && error.status !== 404) {
      return <div role="alert" className="space-y-3 text-center py-10">
        <p>Nie udało się pobrać rekordu.</p>
        <Button variant="outline" onClick={() => void refetch()}>Spróbuj ponownie</Button>
      </div>;
    }
    return <div className="space-y-4 max-w-3xl mx-auto">
      <Link href="/records"><Button variant="outline"><ArrowLeft className="mr-2 h-4 w-4" />Wróć do rekordów</Button></Link>
      <p>Rekord został usunięty lub nie istnieje. Zachowana historia zmian jest dostępna poniżej.</p>
      <RecordHistorySection recordId={id} />
    </div>;
  }

  const viewerTyped = typedFromRecord(record, objectTypes.data);
  const conflictTyped = conflictRecord ? typedFromRecord(conflictRecord, objectTypes.data) : null;
  const schemaDiffers = !!conflictRecord && (
    (conflictRecord.typedObject?.typeId ?? null) !== (typed?.typeId ?? record.typedObject?.typeId ?? null) ||
    (conflictRecord.typedObject?.schemaVersion ?? null) !== (typed?.schemaVersion ?? record.typedObject?.schemaVersion ?? null)
  );

  const canEdit = me?.role === "administrator" || me?.role === "operator";
  const canDelete = me?.role === "administrator";

  // Read-only view for viewers
  if (!canEdit) {
    return (
      <div className="space-y-4 max-w-3xl mx-auto">
        <div className="flex items-center gap-4">
          <Link href="/records">
            <Button variant="outline" size="icon">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Podgląd rekordu</h1>
        </div>

        <WorkflowPanel entityType="record" entityId={id} />

        <Card>
          <CardContent className="pt-6 space-y-6">
            <RecordSourcePreview
              recordId={id}
              hasSourceDocument={record.hasSourceDocument}
            />
            <RecordAttachments recordId={id} canEdit={false} />
            <DocumentAnalysisPanel
              sources={[{ recordId: id, title: record.title }]}
              canWrite={false}
            />
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Tytuł</p>
              <p className="text-base font-medium">{record.title}</p>
            </div>

            {viewerTyped && (
              <div className="space-y-3 rounded-lg border bg-primary/[0.03] p-4" data-testid="view-typed-object">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-sm">{viewerTyped.typeName}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono">v{viewerTyped.schemaVersion}</span>
                  {(() => { const v = findDefinition(objectTypes.data, viewerTyped.typeId, viewerTyped.schemaVersion).version; return v ? <VersionBadge status={v.status} /> : null; })()}
                </div>
                <TypedValuesView definition={viewerTyped.definition} values={viewerTyped.values} />
              </div>
            )}

            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Treść</p>
              <p className="text-sm whitespace-pre-wrap">{record.content}</p>
            </div>

            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Lokalizacja dokumentu</p>
              <p className="text-sm whitespace-pre-wrap break-words">{record.location || "Nie podano"}</p>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Tagi</p>
              <div className="flex flex-wrap gap-2">
                {record.tags.length === 0 ? (
                  <span className="text-sm text-muted-foreground italic">Brak tagów</span>
                ) : (
                  record.tags.map((tag) => (
                    <Badge key={tag.id} style={{ backgroundColor: tag.color, color: "white" }}>
                      {tag.name}
                    </Badge>
                  ))
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 pt-2 border-t">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Źródło</p>
                <Badge variant="outline">{record.source}</Badge>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Data utworzenia</p>
                <p className="text-sm">{format(new Date(record.createdAt), "dd.MM.yyyy HH:mm")}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <RecordCasesSection recordId={id} />
        <DiscussionSection entityType="record" entityId={id} />
        <RecordHistorySection recordId={id} />
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      {savedDraft.error && <p role="alert" className="text-destructive">{savedDraft.error}</p>}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link href="/records">
            <Button variant="outline" size="icon">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Edycja rekordu</h1>
        </div>
        
        {canDelete && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" size="icon">
                <Trash2 className="h-4 w-4" />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Czy na pewno chcesz usunąć ten rekord?</AlertDialogTitle>
                <AlertDialogDescription>
                  Tej operacji nie można cofnąć. Spowoduje to trwałe usunięcie danych.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Anuluj</AlertDialogCancel>
                <AlertDialogAction
                  onClick={handleDelete}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  Usuń
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>

      <WorkflowPanel entityType="record" entityId={id} />

      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-6">
            {conflictRecord && (
              <Alert variant="destructive">
                <AlertTitle>Rekord został zmieniony podczas edycji</AlertTitle>
                <AlertDescription className="space-y-3">
                  <p>
                    Twój szkic pozostał w formularzu. Poniżej znajduje się aktualna wersja
                    rekordu (wersja {conflictRecord.version}).
                  </p>
                  <div className="space-y-2 rounded-md border bg-background p-3">
                    <p><span className="font-medium">Tytuł: </span>{conflictRecord.title}</p>
                    <p className="whitespace-pre-wrap break-words"><span className="font-medium">Lokalizacja: </span>{conflictRecord.location || "Nie podano"}</p>
                    <div>
                      <p className="font-medium">Treść:</p>
                      <p className="max-h-32 overflow-auto whitespace-pre-wrap">
                        {conflictRecord.content || "Brak treści"}
                      </p>
                    </div>
                    {conflictTyped && (
                      <div className="border-t pt-2">
                        <p className="font-medium">Pola: {conflictTyped.typeName} v{conflictTyped.schemaVersion}</p>
                        <TypedValuesView definition={conflictTyped.definition} values={conflictTyped.values} />
                      </div>
                    )}
                    <p>
                      <span className="font-medium">Tagi: </span>
                      {conflictRecord.tags.length > 0
                        ? conflictRecord.tags.map((tag) => tag.name).join(", ")
                        : "Brak tagów"}
                    </p>
                  </div>
                  <p>Wybierz, czy wczytać tę wersję, czy ponownie zastosować swój szkic.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={loadConflictVersion}
                    >
                      Odrzuć szkic i wczytaj aktualną wersję
                    </Button>
                    {schemaDiffers ? (
                      <p className="basis-full text-xs">
                        Aktualna wersja rekordu używa innego typu lub wersji formularza. Konwersja schematu nie jest możliwa i nie odbywa się automatycznie — wczytaj aktualną wersję i kontynuuj edycję przypiętej wersji.
                      </p>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => void reapplyDraftToConflictVersion()}
                        disabled={updateRecord.isPending}
                      >
                        Ponownie zastosuj mój szkic
                      </Button>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            )}
            <RecordSourcePreview
              recordId={id}
              hasSourceDocument={record.hasSourceDocument}
            />
            <RecordAttachments recordId={id} canEdit />
            <DocumentAnalysisPanel
              sources={[{ recordId: id, title: record.title }]}
              canWrite={canEdit}
            />
            {(typed || record.typedObject) && (
              <RecordTypedSection
                mode="edit"
                typed={typed}
                onChange={setTyped}
                types={objectTypes.data}
                typesLoading={objectTypes.isLoading}
                typesError={!!objectTypes.error}
                onRetryTypes={() => void objectTypes.refetch()}
                onAppendContent={(text) => savedDraft.setDraft((d) => ({ ...d, content: appendText(d.content, text) }))}
                showErrors={showTypedErrors}
              />
            )}
            <div className="space-y-2">
              <Label htmlFor="title">Tytuł</Label>
              <Input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Wprowadź tytuł rekordu..."
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="content">Treść</Label>
              <Textarea
                id="content"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Szczegóły rekordu..."
                className="min-h-[150px]"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="location">Lokalizacja dokumentu (opcjonalnie)</Label>
              <Textarea id="location" value={location} onChange={(e) => setStorageLocation(e.target.value)} maxLength={1000} placeholder="Np. archiwum, półka 2, teczka A lub folder na USB" />
              <p className="text-xs text-muted-foreground">Maks. 1000 znaków. Usuń opis, aby wyczyścić lokalizację. Nie otwiera plików.</p>
            </div>
            <WorkFieldsSection
              value={workFields}
              onChange={setWorkFields}
              recordId={id}
              existingAssigneeName={record.assigneeName}
              existingAssigneeActive={record.assigneeActive}
              deadlineStatus={record.deadlineStatus}
            />
            <div className="space-y-3">
              <Label>Tagi</Label>
              
              <div className="flex flex-wrap gap-2 mb-3">
                {tags?.map((tag) => {
                  const isSelected = selectedTagIds.includes(tag.id);
                  return (
                    <Badge
                      key={tag.id}
                      variant={isSelected ? "default" : "outline"}
                      className="px-3 py-1 cursor-pointer"
                      style={isSelected ? { backgroundColor: tag.color, color: 'white' } : { borderColor: tag.color, color: tag.color }}
                      onClick={() => toggleTag(tag.id)}
                    >
                      {tag.name}
                      {isSelected && <X className="ml-1 h-3 w-3 inline" />}
                    </Badge>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 max-w-sm">
                <Input
                  placeholder="Nowy tag..."
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={handleCreateTag}
                />
                <Button 
                  type="button" 
                  variant="secondary" 
                  onClick={handleCreateTag}
                  disabled={!newTagName.trim() || createTag.isPending}
                >
                  {createTag.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                </Button>
              </div>
            </div>

            <div className="flex justify-end pt-4">
              <Button type="submit" disabled={updateRecord.isPending || expectedVersion === null}>
                {updateRecord.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Zapisz zmiany
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <RecordCasesSection recordId={id} />
      <DiscussionSection entityType="record" entityId={id} />
      <RecordHistorySection recordId={id} />
    </div>
  );
}
