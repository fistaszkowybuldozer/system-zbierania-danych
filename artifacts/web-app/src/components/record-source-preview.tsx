import { useEffect, useState } from "react";
import { useAuth } from "@clerk/react";
import { FileImage, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function RecordSourcePreview({
  recordId,
  hasSourceDocument,
}: {
  recordId: number;
  hasSourceDocument: boolean;
}) {
  const { getToken } = useAuth();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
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
      const token = await getToken();
      if (!token) throw new Error("Zaloguj się ponownie, aby otworzyć dokument.");
      const response = await fetch(`/api/records/${recordId}/source`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Nie udało się pobrać oryginalnego dokumentu.");
      const localUrl = URL.createObjectURL(await response.blob());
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
        <img
          src={imageUrl}
          alt="Oryginalne zdjęcie dokumentu"
          className="max-h-[70vh] w-full rounded-md border bg-muted object-contain"
        />
      )}
    </section>
  );
}
