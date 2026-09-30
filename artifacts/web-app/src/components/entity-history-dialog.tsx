import {
  getReportDefinitionHistory,
  getReportDefinitionHistoryById,
  getTagHistory,
  getTagHistoryById,
  type AuditedEntityType,
  type EntityHistoryEntry,
} from "@workspace/api-client-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EntityHistoryPanel } from "@/components/entity-history-panel";

export type EntityHistorySelection =
  | { kind: "all" }
  | { kind: "entity"; id: number; name: string };

export function EntityHistoryDialog({
  entityType,
  selection,
  onClose,
  onShowAll,
  onSelectEntity,
}: {
  entityType: AuditedEntityType;
  selection: EntityHistorySelection | null;
  onClose: () => void;
  onShowAll: () => void;
  onSelectEntity: (entry: EntityHistoryEntry) => void;
}) {
  const historyQuery = useInfiniteQuery({
    queryKey: [
      "entity-history",
      entityType,
      selection?.kind === "entity" ? selection.id : "all",
    ],
    enabled: selection !== null,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      if (!selection) throw new Error("History selection is missing");
      const params = { limit: 50, offset: pageParam };

      if (entityType === "tag") {
        return selection.kind === "entity"
          ? getTagHistoryById(selection.id, params)
          : getTagHistory(params);
      }
      return selection.kind === "entity"
        ? getReportDefinitionHistoryById(selection.id, params)
        : getReportDefinitionHistory(params);
    },
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.entries.length;
      return nextOffset < lastPage.total ? nextOffset : undefined;
    },
  });

  const entries =
    historyQuery.data?.pages.flatMap((page) => page.entries) ?? [];
  const entityLabel = entityType === "tag" ? "tagu" : "raportu";
  const title =
    selection?.kind === "entity"
      ? `Historia ${entityLabel}: ${selection.name}`
      : entityType === "tag"
        ? "Historia tagów"
        : "Historia definicji raportów";

  return (
    <Dialog
      open={selection !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {selection?.kind === "entity" && (
            <Button
              className="w-fit px-0"
              variant="link"
              onClick={onShowAll}
            >
              Wróć do całej historii
            </Button>
          )}
          <DialogDescription>
            Zdarzenia obejmują dodanie, zmianę i usunięcie{" "}
            {entityType === "tag" ? "tagów" : "definicji raportów"}.
          </DialogDescription>
        </DialogHeader>
        <EntityHistoryPanel
          entries={entries}
          isLoading={historyQuery.isLoading}
          isError={historyQuery.isError}
          hasMore={historyQuery.hasNextPage}
          isFetchingMore={historyQuery.isFetchingNextPage}
          onLoadMore={() => void historyQuery.fetchNextPage()}
          onOpenEntity={
            selection?.kind === "all" ? onSelectEntity : undefined
          }
        />
      </DialogContent>
    </Dialog>
  );
}