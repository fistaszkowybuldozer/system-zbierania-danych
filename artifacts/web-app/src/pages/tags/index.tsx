import { useState } from "react";
import { 
  useListTags, 
  useCreateTag, 
  useUpdateTag, 
  useDeleteTag,
  getListTagsQueryKey,
  useGetMe,
  getGetMeQueryKey,
} from "@workspace/api-client-react";
import type { Tag } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { History, Loader2, Plus, Save, Trash2, Edit2, X } from "lucide-react";
import { useUser } from "@clerk/react";
import {
  EntityHistoryDialog,
  type EntityHistorySelection,
} from "@/components/entity-history-dialog";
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

export default function TagsManage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });

  const { data: tags, isLoading } = useListTags();
  const createTag = useCreateTag();
  const updateTag = useUpdateTag();
  const deleteTag = useDeleteTag();

  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("#3b82f6");
  
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState("");
  const [historySelection, setHistorySelection] =
    useState<EntityHistorySelection | null>(null);

  const isAdmin = me?.role === "administrator";
  const canEdit = me?.role === "administrator" || me?.role === "operator";

  const handleCreate = async () => {
    if (!newTagName.trim()) return;
    try {
      await createTag.mutateAsync({
        data: { name: newTagName.trim(), color: newTagColor }
      });
      setNewTagName("");
      setNewTagColor("#3b82f6");
      queryClient.invalidateQueries({ queryKey: getListTagsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["entity-history", "tag"] });
      toast({ title: "Sukces", description: "Tag dodany pomyślnie." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się dodać tagu.", variant: "destructive" });
    }
  };

  const startEdit = (tag: Tag) => {
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditColor(tag.color);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const handleSave = async (id: number) => {
    if (!editName.trim()) return;
    try {
      await updateTag.mutateAsync({
        id,
        data: { name: editName.trim(), color: editColor }
      });
      setEditingId(null);
      queryClient.invalidateQueries({ queryKey: getListTagsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["entity-history", "tag"] });
      toast({ title: "Sukces", description: "Tag zaktualizowany." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się zaktualizować tagu.", variant: "destructive" });
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await deleteTag.mutateAsync({ id });
      queryClient.invalidateQueries({ queryKey: getListTagsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["entity-history", "tag"] });
      toast({ title: "Sukces", description: "Tag usunięty." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się usunąć tagu.", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Zarządzanie tagami</h1>
          <p className="text-muted-foreground mt-1">Konfiguruj dostępne tagi dla rekordów</p>
        </div>
        {canEdit && (
          <Button
            variant="outline"
            onClick={() => setHistorySelection({ kind: "all" })}
          >
            <History className="mr-2 h-4 w-4" />
            Historia tagów
          </Button>
        )}
      </div>

      {canEdit && (
        <Card>
          <CardHeader>
            <CardTitle>Nowy tag</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-end gap-4">
              <div className="space-y-2 flex-1">
                <label className="text-sm font-medium">Nazwa</label>
                <Input 
                  value={newTagName} 
                  onChange={(e) => setNewTagName(e.target.value)} 
                  placeholder="np. Pilne"
                  onKeyDown={(e) => e.key === "Enter" && handleCreate()}
                />
              </div>
              <div className="space-y-2 w-24">
                <label className="text-sm font-medium">Kolor</label>
                <div className="flex h-10 w-full overflow-hidden rounded-md border border-input bg-transparent px-1 py-1">
                  <input
                    type="color"
                    value={newTagColor}
                    onChange={(e) => setNewTagColor(e.target.value)}
                    className="h-full w-full cursor-pointer bg-transparent border-0"
                  />
                </div>
              </div>
              <Button onClick={handleCreate} disabled={!newTagName.trim() || createTag.isPending}>
                {createTag.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
                Dodaj
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Podgląd</TableHead>
                    <TableHead className="w-full">Nazwa</TableHead>
                    <TableHead>Kolor</TableHead>
                    {canEdit && <TableHead className="text-right">Akcje</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(tags?.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={canEdit ? 4 : 3} className="text-center text-muted-foreground h-24">
                        Brak tagów
                      </TableCell>
                    </TableRow>
                  ) : (
                    tags?.map((tag) => (
                      <TableRow key={tag.id}>
                        <TableCell>
                          <Badge style={{ backgroundColor: tag.id === editingId ? editColor : tag.color, color: 'white' }}>
                            {tag.id === editingId ? editName || "Pusty" : tag.name}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {editingId === tag.id ? (
                            <Input value={editName} onChange={e => setEditName(e.target.value)} />
                          ) : (
                            tag.name
                          )}
                        </TableCell>
                        <TableCell>
                          {editingId === tag.id ? (
                            <div className="flex h-10 w-16 overflow-hidden rounded-md border border-input bg-transparent px-1 py-1">
                              <input
                                type="color"
                                value={editColor}
                                onChange={(e) => setEditColor(e.target.value)}
                                className="h-full w-full cursor-pointer bg-transparent border-0"
                              />
                            </div>
                          ) : (
                            <span className="font-mono text-sm">{tag.color}</span>
                          )}
                        </TableCell>
                        {canEdit && (
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-2">
                              {editingId === tag.id ? (
                                <>
                                  <Button variant="ghost" size="icon" onClick={() => handleSave(tag.id)}>
                                    <Save className="h-4 w-4" />
                                  </Button>
                                  <Button variant="ghost" size="icon" onClick={cancelEdit}>
                                    <X className="h-4 w-4" />
                                  </Button>
                                </>
                              ) : (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`Historia tagu ${tag.name}`}
                                    title={`Historia tagu ${tag.name}`}
                                    onClick={() =>
                                      setHistorySelection({
                                        kind: "entity",
                                        id: tag.id,
                                        name: tag.name,
                                      })
                                    }
                                  >
                                    <History className="h-4 w-4" />
                                  </Button>
                                  <Button variant="ghost" size="icon" onClick={() => startEdit(tag)}>
                                    <Edit2 className="h-4 w-4" />
                                  </Button>
                                  {isAdmin && (
                                    <AlertDialog>
                                      <AlertDialogTrigger asChild>
                                        <Button variant="ghost" size="icon" className="text-destructive">
                                          <Trash2 className="h-4 w-4" />
                                        </Button>
                                      </AlertDialogTrigger>
                                      <AlertDialogContent>
                                        <AlertDialogHeader>
                                          <AlertDialogTitle>Czy usunąć tag?</AlertDialogTitle>
                                          <AlertDialogDescription>
                                            Spowoduje to usunięcie powiązania tego tagu ze wszystkimi rekordami.
                                          </AlertDialogDescription>
                                        </AlertDialogHeader>
                                        <AlertDialogFooter>
                                          <AlertDialogCancel>Anuluj</AlertDialogCancel>
                                          <AlertDialogAction onClick={() => handleDelete(tag.id)} className="bg-destructive text-destructive-foreground">Usuń</AlertDialogAction>
                                        </AlertDialogFooter>
                                      </AlertDialogContent>
                                    </AlertDialog>
                                  )}
                                </>
                              )}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <EntityHistoryDialog
        entityType="tag"
        selection={historySelection}
        onClose={() => setHistorySelection(null)}
        onShowAll={() => setHistorySelection({ kind: "all" })}
        onSelectEntity={(entry) =>
          setHistorySelection({
            kind: "entity",
            id: entry.entityId,
            name: entry.entityName,
          })
        }
      />
    </div>
  );
}
