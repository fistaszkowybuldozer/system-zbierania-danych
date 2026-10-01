import { useGetRecordHistory, getGetRecordHistoryQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, History } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import {
  historyActorName,
  historyActionVerb,
  historyChangeDetails,
} from "@/lib/record-history";

export function RecordHistorySection({ recordId }: { recordId: number }) {
  const { data, isLoading, isError, refetch } = useGetRecordHistory(recordId, {
    query: {
      enabled: !!recordId,
      queryKey: getGetRecordHistoryQueryKey(recordId),
    },
  });

  const entries = data?.entries ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="h-4 w-4" />
          Historia zmian
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : isError ? (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>Nie udało się pobrać historii zmian.</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>Spróbuj ponownie</Button>
          </div>
        ) : entries.length === 0 ? (
          <p className="text-sm italic text-muted-foreground">
            Brak odnotowanych zmian.
          </p>
        ) : (
          <ol className="space-y-4">
            {entries.map((entry) => {
              const details = historyChangeDetails(entry);
              return (
                <li key={entry.id} className="relative break-words border-l-2 pl-4">
                  <span className="absolute -left-[5px] top-1 h-2 w-2 rounded-full bg-primary" />
                  <p className="text-sm font-medium">
                    {historyActionVerb(entry)} przez {historyActorName(entry)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(new Date(entry.createdAt), "dd.MM.yyyy HH:mm")}
                  </p>
                  {details.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {details.map((line, i) => (
                        <li key={i} className="whitespace-pre-wrap text-xs text-muted-foreground">
                          {line.length > 500 ? (
                            <details>
                              <summary className="cursor-pointer">Zobacz pełną zmianę</summary>
                              <p className="mt-1">{line}</p>
                            </details>
                          ) : line}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
