import { useEffect, useState } from "react";
import { getRecordSourceDocument } from "@workspace/api-client-react";
import { FileImage, Loader2, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";

export function RecordSourcePreview({
  recordId,
  hasSourceDocument,
}: {
  recordId: number;
  hasSourceDocument: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [imageUrl]);

  if (!hasSourceDocument) return null;

  const showSource = async () => {
    if (imageUrl) {
      setOpen((value) => !value);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const blob = await getRecordSourceDocument(recordId, { cache: "no-store" });
      const localUrl = URL.createObjectURL(blob);
      setImageUrl(localUrl);
      setOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Nie udało się otworzyć dokumentu.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="space-y-3 border-t pt-4" data-testid="record-source-document">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Oryginalny dokument
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void showSource()}
          disabled={loading}
          aria-expanded={open}
        >
          {loading ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <FileImage className="mr-2 h-4 w-4" />
          )}
          {open ? "Ukryj dokument" : "Otwórz dokument"}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {open && imageUrl && (
        <div className="space-y-2">
          <div className="flex items-center justify-end gap-1">
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom((z) => (z === "fit" ? 75 : Math.max(25, z - 25)))} aria-label="Pomniejsz">
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom(100)}>
              {zoom === "fit" ? "Dopasuj" : `${zoom}%`}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom((z) => (z === "fit" ? 125 : Math.min(300, z + 25)))} aria-label="Powiększ">
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom("fit")} aria-label="Dopasuj do okna">
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="max-h-[70vh] overflow-auto rounded-md border bg-muted p-2">
            <img
              src={imageUrl}
              alt="Oryginalne zdjęcie dokumentu"
              style={zoom === "fit" ? undefined : { width: `${zoom}%`, maxWidth: "none" }}
              className={zoom === "fit" ? "max-h-[66vh] w-full object-contain" : "h-auto"}
            />
          </div>
        </div>
      )}
    </section>
  );
}
