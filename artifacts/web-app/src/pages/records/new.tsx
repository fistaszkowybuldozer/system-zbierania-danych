import { useState } from "react";
import { useLocation } from "wouter";
import { useCreateRecord, useListObjectTypes, useListTags, useCreateTag, getListRecordsQueryKey, getGetRecordsSummaryQueryKey, getListTagsQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Plus, X } from "lucide-react";
import { Link } from "wouter";
import { useScopedDraft } from "@/hooks/use-scoped-draft";
import { validateValues } from "@workspace/api-client-react/forms";
import { RecordTypedSection } from "@/components/record-typed-section";
import { appendText, isTypedDraft, pickKnownValues, type TypedDraft } from "@/components/typed-form";
import { WorkFieldsSection, type WorkFieldsValue } from "@/components/work-fields";

export default function RecordNew() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const savedDraft = useScopedDraft("new-record", { title: "", content: "", location: "", selectedTagIds: [] as number[], typed: null as TypedDraft | null });
  const { title, content, location, selectedTagIds } = savedDraft.draft;
  const typed = isTypedDraft(savedDraft.draft.typed) ? savedDraft.draft.typed : null;
  const setTyped = (value: TypedDraft | null) => savedDraft.setDraft((d) => ({ ...d, typed: value }));
  const [showTypedErrors, setShowTypedErrors] = useState(false);
  const objectTypes = useListObjectTypes();
  const setTitle = (value: string) => savedDraft.setDraft((d) => ({ ...d, title: value }));
  const setContent = (value: string) => savedDraft.setDraft((d) => ({ ...d, content: value }));
  const setStorageLocation = (value: string) => savedDraft.setDraft((d) => ({ ...d, location: value }));
  const setSelectedTagIds = (value: number[] | ((previous: number[]) => number[])) =>
    savedDraft.setDraft((d) => ({ ...d, selectedTagIds: typeof value === "function" ? value(d.selectedTagIds) : value }));
  const [newTagName, setNewTagName] = useState("");
  const [workFields, setWorkFields] = useState<WorkFieldsValue>({
    assigneeId: null,
    dueAt: null,
    dueTimezone: null,
    priority: null,
  });

  const { data: tags } = useListTags();
  const createRecord = useCreateRecord();
  const createTag = useCreateTag();

  const toggleTag = (id: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  };

  const handleCreateTag = async (e: React.KeyboardEvent | React.MouseEvent) => {
    if ("key" in e && e.key !== "Enter") return;
    e.preventDefault();
    
    if (!newTagName.trim()) return;

    try {
      const tag = await createTag.mutateAsync({
        data: { name: newTagName.trim() }
      });
      setSelectedTagIds((prev) => [...prev, tag.id]);
      setNewTagName("");
      queryClient.invalidateQueries({ queryKey: getListTagsQueryKey() });
    } catch (err) {
      toast({
        title: "Błąd",
        description: "Nie udało się utworzyć tagu.",
        variant: "destructive"
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!title.trim() || !content.trim()) {
      toast({
        title: "Błąd",
        description: "Tytuł i treść są wymagane.",
        variant: "destructive"
      });
      return;
    }

    let typedObject: { typeId: number; schemaVersion: number; values: Record<string, string | number | string[] | null> } | undefined;
    if (typed) {
      if (!typed.definition) {
        toast({ title: "Błąd", description: "Brak definicji formularza. Ponów pobieranie typów.", variant: "destructive" });
        return;
      }
      try {
        const values = validateValues(typed.definition, pickKnownValues(typed.definition, typed.values));
        typedObject = { typeId: typed.typeId, schemaVersion: typed.schemaVersion, values };
      } catch (err) {
        setShowTypedErrors(true);
        toast({ title: "Popraw pola formularza", description: err instanceof Error ? err.message : "Nieprawidłowe wartości.", variant: "destructive" });
        return;
      }
    }

    try {
      await createRecord.mutateAsync({
        data: {
          ...(typedObject ? { typedObject } : {}),
          title,
          content,
          location: location || null,
          source: "web_form",
          tagIds: selectedTagIds,
          ...workFields,
        }
      });
      
      queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetRecordsSummaryQueryKey() });
      
      toast({ title: "Sukces", description: "Rekord dodany pomyślnie." });
      savedDraft.clear();
      setLocation("/records");
    } catch (err) {
      toast({
        title: "Błąd",
        description: "Wystąpił błąd podczas dodawania rekordu.",
        variant: "destructive"
      });
    }
  };

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      {savedDraft.error && <p role="alert" className="text-destructive">{savedDraft.error}</p>}
      <div className="flex items-center gap-4">
        <Link href="/records">
          <Button variant="outline" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Dodaj nowy rekord</h1>
      </div>

      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-6">
            <RecordTypedSection
              mode="new"
              typed={typed}
              onChange={setTyped}
              types={objectTypes.data}
              typesLoading={objectTypes.isLoading}
              typesError={!!objectTypes.error}
              onRetryTypes={() => void objectTypes.refetch()}
              onAppendContent={(text) => savedDraft.setDraft((d) => ({ ...d, content: appendText(d.content, text) }))}
              showErrors={showTypedErrors}
            />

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
              <p className="text-xs text-muted-foreground">Opis miejsca przechowywania, maks. 1000 znaków. Nie otwiera plików.</p>
            </div>
            <WorkFieldsSection value={workFields} onChange={setWorkFields} />
            <div className="space-y-3">
              <Label>Tagi</Label>
              
              <div className="flex flex-wrap gap-2 mb-3">
                {tags?.map((tag) => {
                  const isSelected = selectedTagIds.includes(tag.id);
                  return (
                    <Badge
                      key={tag.id}
                      variant={isSelected ? "default" : "outline"}
                      className="cursor-pointer px-3 py-1"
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
              <Button type="submit" disabled={createRecord.isPending}>
                {createRecord.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Zapisz rekord
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
