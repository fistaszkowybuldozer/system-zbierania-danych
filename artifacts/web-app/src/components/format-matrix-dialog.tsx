import { useListPreviewFormats, getListPreviewFormatsQueryKey } from "@workspace/api-client-react";
import { FileCheck2, Info, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes } from "@/lib/attachments";

const SUPPORT_META = {
  native: { label: "Natywny podgląd", variant: "default" as const },
  conversion: { label: "Konwersja prywatna", variant: "secondary" as const },
  download_only: { label: "Tylko pobranie", variant: "outline" as const },
};

export function FormatMatrixDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const query = useListPreviewFormats({
    query: {
      enabled: open,
      queryKey: getListPreviewFormatsQueryKey(),
      staleTime: 5 * 60_000,
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] flex flex-col" data-testid="dialog-format-matrix">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileCheck2 className="h-5 w-5 text-primary" />
            Macierz obsługiwanych formatów i limitów podglądu
          </DialogTitle>
          <DialogDescription>
            Wszystkie podglądy i konwersje działają prywatnie w aplikacji bez wysyłania dokumentów do zewnętrznych usług.
            Pliki są sprawdzane według rzeczywistej sygnatury, nie wyłącznie rozszerzenia.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-auto rounded-md border">
          {query.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Wczytywanie macierzy formatów...
            </div>
          ) : query.isError ? (
            <div className="flex flex-col items-center gap-2 py-10 text-sm text-destructive">
              <span>Nie udało się pobrać listy formatów.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
                Spróbuj ponownie
              </Button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-muted/95 backdrop-blur border-b">
                <tr>
                  <th className="px-3 py-2 font-medium">Kategoria / Format</th>
                  <th className="px-3 py-2 font-medium">Rozszerzenia</th>
                  <th className="px-3 py-2 font-medium">Tryb</th>
                  <th className="px-3 py-2 font-medium">Limity podglądu</th>
                  <th className="px-3 py-2 font-medium">Uwagi</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(query.data ?? []).map((entry) => {
                  const badge = SUPPORT_META[entry.support];
                  const limitParts: string[] = [];
                  if (entry.limits.maxPreviewBytes > 0) {
                    limitParts.push(`do ${formatBytes(entry.limits.maxPreviewBytes)}`);
                  }
                  if (entry.limits.maxPages) limitParts.push(`max ${entry.limits.maxPages} str.`);
                  if (entry.limits.maxRows && entry.limits.maxCols) {
                    limitParts.push(`max ${entry.limits.maxRows}×${entry.limits.maxCols}`);
                  }
                  if (entry.limits.maxSlides) limitParts.push(`max ${entry.limits.maxSlides} slajdów`);
                  if (entry.limits.timeoutMs) limitParts.push(`timeout ${Math.round(entry.limits.timeoutMs / 1000)} s`);
                  return (
                    <tr key={entry.id} data-testid={`format-row-${entry.id}`}>
                      <td className="px-3 py-2 align-top">
                        <div className="font-medium text-foreground">{entry.label}</div>
                        <div className="text-[11px] text-muted-foreground">{entry.category}</div>
                      </td>
                      <td className="px-3 py-2 align-top font-mono text-[11px] text-muted-foreground">
                        {entry.extensions.join(", ")}
                      </td>
                      <td className="px-3 py-2 align-top whitespace-nowrap">
                        <Badge variant={badge.variant} className="text-[10px]">
                          {badge.label}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 align-top text-muted-foreground">
                        {limitParts.length > 0 ? limitParts.join(" · ") : "Pobranie oryginału"}
                      </td>
                      <td className="px-3 py-2 align-top text-muted-foreground">
                        {entry.notes}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Info className="h-3.5 w-3.5 shrink-0" />
            Maksymalny rozmiar przesyłanego załącznika: 512 MiB. Formuły, makra i skrypty nigdy nie są uruchamiane.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Zamknij
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
