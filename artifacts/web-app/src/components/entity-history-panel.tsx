import type {
  EntityHistoryChanges,
  EntityHistoryEntry,
} from "@workspace/api-client-react";
import { format } from "date-fns";
import { History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

const fieldLabels: Record<keyof EntityHistoryChanges, string> = {
  name: "Nazwa",
  color: "Kolor",
  description: "Opis",
  queryConfig: "Konfiguracja raportu",
};

function actionLabel(entry: EntityHistoryEntry) {
  const entity = entry.entityType === "tag" ? "Tag" : "Raport";
  const verb = {
    created: "dodany",
    updated: "zaktualizowany",
    deleted: "usunięty",
  }[entry.action];
  return `${entity} ${verb}`;
}

function changesList(changes: EntityHistoryChanges | null) {
  return Object.entries(changes ?? {}) as [
    keyof EntityHistoryChanges,
    { from: string; to: string },
  ][];
}

export function EntityHistoryPanel({
  entries,
  isLoading,
  isError,
  hasMore,
  isFetchingMore,
  onLoadMore,
  onOpenEntity,
}: {
  entries: EntityHistoryEntry[] | undefined;
  isLoading: boolean;
  isError: boolean;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  onLoadMore?: () => void;
  onOpenEntity?: (entry: EntityHistoryEntry) => void;
}) {
  if (isLoading && !entries?.length) {
    return (
      <div className="flex justify-center py-8" role="status" aria-label="Ładowanie historii">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isError && !entries?.length) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p className="text-sm text-destructive" role="alert">
          Nie udało się wczytać historii zmian.
        </p>
        {onLoadMore && (
          <Button
            variant="outline"
            size="sm"
            disabled={isFetchingMore}
            onClick={onLoadMore}
          >
            {isFetchingMore && (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            )}
            Spróbuj ponownie
          </Button>
        )}
      </div>
    );
  }

  if (!entries?.length) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
        <History className="h-5 w-5" />
        <p>Brak odnotowanych zmian.</p>
      </div>
    );
  }

  return (
    <div className="max-h-[65vh] overflow-y-auto pr-2">
      {isError && (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3"
          role="alert"
        >
          <p className="text-xs text-destructive">
            Nie udało się pobrać starszych wpisów. Wczytane wpisy są zachowane.
          </p>
          {onLoadMore && (
            <Button
              variant="outline"
              size="sm"
              disabled={isFetchingMore}
              onClick={onLoadMore}
            >
              {isFetchingMore && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Spróbuj ponownie
            </Button>
          )}
        </div>
      )}
      <ol className="space-y-5">
        {entries.map((entry) => {
          const changes = changesList(entry.changes);
          return (
            <li key={entry.id} className="relative border-l-2 border-primary/30 pl-4">
              <span className="absolute -left-[5px] top-1 h-2 w-2 rounded-full bg-primary" />
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="text-sm font-medium">
                  {actionLabel(entry)}: {entry.entityName}
                </p>
                <time
                  className="text-xs text-muted-foreground"
                  dateTime={entry.createdAt}
                >
                  {format(new Date(entry.createdAt), "dd.MM.yyyy HH:mm")}
                </time>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Autor: {entry.actorName}
              </p>
              {onOpenEntity && (
                <button
                  type="button"
                  className="mt-1 text-xs text-primary underline-offset-4 hover:underline"
                  onClick={() => onOpenEntity(entry)}
                >
                  Pokaż pełną historię tego elementu
                </button>
              )}
              {changes.length > 0 ? (
                <ul className="mt-2 space-y-2">
                  {changes.map(([field, change]) => (
                    <li key={field} className="text-xs">
                      <span className="font-medium">{fieldLabels[field]}:</span>
                      {field === "queryConfig" ? (
                        <div className="mt-1 grid gap-2 sm:grid-cols-2">
                          <div>
                            <p className="mb-1 text-muted-foreground">Przed</p>
                            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2">
                              {change.from || "—"}
                            </pre>
                          </div>
                          <div>
                            <p className="mb-1 text-muted-foreground">Po</p>
                            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2">
                              {change.to || "—"}
                            </pre>
                          </div>
                        </div>
                      ) : (
                        <span className="ml-1 break-words text-muted-foreground">
                          {change.from || "—"} → {change.to || "—"}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : entry.action === "deleted" ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Zachowano wpis historii po usunięciu elementu.
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {hasMore && onLoadMore && !isError && (
        <div className="flex justify-center py-4">
          <Button
            variant="outline"
            size="sm"
            disabled={isFetchingMore}
            onClick={onLoadMore}
          >
            {isFetchingMore && (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            )}
            Pokaż starsze wpisy
          </Button>
        </div>
      )}
    </div>
  );
}