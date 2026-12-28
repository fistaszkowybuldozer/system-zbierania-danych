import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListIntegrationsQueryKey,
  getListIntegrationUsageQueryKey,
  useCreateIntegration,
  useListIntegrationUsage,
  useListIntegrations,
  useRevokeIntegration,
  type IntegrationCredentialCreated,
  type IntegrationScope,
} from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Check, Clipboard, KeyRound, Loader2, RefreshCw, ShieldOff } from "lucide-react";

const AVAILABLE_SCOPES: { value: IntegrationScope; label: string; detail: string }[] = [
  { value: "records:read", label: "Odczyt", detail: "Rekordy, typy, sprawy i powiązania" },
  { value: "records:write", label: "Zapis", detail: "Tworzenie i aktualizacja danych" },
  { value: "files:download", label: "Pobieranie plików", detail: "Oryginalne wersje załączników" },
  { value: "analysis:run", label: "Analiza AI", detail: "Uruchamianie i odczyt zadań AI" },
];

function defaultExpiry() {
  const date = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function IntegrationUsage({ id }: { id: string }) {
  const params = { limit: 50 };
  const usage = useListIntegrationUsage(id, params, {
    query: { enabled: !!id, queryKey: getListIntegrationUsageQueryKey(id, params) },
  });
  if (!id) return null;
  return (
    <div className="mt-3 rounded-md border p-3">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-medium">Ostatnie użycie</p>
        <Button size="sm" variant="ghost" onClick={() => void usage.refetch()} aria-label="Odśwież historię użycia">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>
      {usage.isLoading ? <p className="text-sm text-muted-foreground">Ładowanie…</p> :
        usage.error ? <p role="alert" className="text-sm text-destructive">Nie udało się wczytać historii użycia.</p> :
        (usage.data?.length ?? 0) === 0 ? <p className="text-sm text-muted-foreground">Brak zarejestrowanych żądań.</p> :
        <ul className="max-h-56 space-y-1 overflow-y-auto text-xs">
          {usage.data?.map((event, index) => (
            <li key={`${event.occurredAt}-${index}`} className="flex flex-wrap items-center gap-x-2 rounded bg-muted/40 px-2 py-1.5">
              <time dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString()}</time>
              <code>{event.method} {event.operation}</code>
              <Badge variant={event.statusCode >= 400 ? "destructive" : "secondary"}>{event.statusCode}</Badge>
            </li>
          ))}
        </ul>}
      <p className="mt-2 text-xs text-muted-foreground">Historia zapisuje ścieżkę operacji i kod odpowiedzi, bez treści dokumentów ani kluczy.</p>
    </div>
  );
}

export function IntegrationsPanel() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const list = useListIntegrations();
  const createIntegration = useCreateIntegration();
  const revokeIntegration = useRevokeIntegration();
  const [name, setName] = useState("");
  const [expiresAt, setExpiresAt] = useState(defaultExpiry);
  const [scopes, setScopes] = useState<IntegrationScope[]>(["records:read"]);
  const [newCredential, setNewCredential] = useState<IntegrationCredentialCreated | null>(null);
  const [selectedUsageId, setSelectedUsageId] = useState("");
  const [copied, setCopied] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: getListIntegrationsQueryKey() });
  const toggleScope = (scope: IntegrationScope) => {
    setScopes((current) => current.includes(scope)
      ? current.filter((item) => item !== scope)
      : [...current, scope]);
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const created = await createIntegration.mutateAsync({
        data: { name: name.trim(), scopes, expiresAt: new Date(expiresAt).toISOString() },
      });
      setNewCredential(created);
      setName("");
      setCopied(false);
      await refresh();
      toast({ title: "Integracja utworzona", description: "Skopiuj klucz teraz. Nie będzie ponownie wyświetlony." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się utworzyć poświadczenia.", variant: "destructive" });
    }
  };

  const revoke = async (id: string, label: string) => {
    if (!window.confirm(`Cofnąć dostęp integracji „${label}”? Klucz przestanie działać od razu.`)) return;
    try {
      await revokeIntegration.mutateAsync({ id });
      await refresh();
      toast({ title: "Dostęp cofnięty", description: "Kolejne żądania z tym kluczem będą odrzucane." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się cofnąć dostępu.", variant: "destructive" });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><KeyRound className="h-5 w-5" />Integracje API</CardTitle>
        <p className="text-sm text-muted-foreground">
          Twórz klucze ograniczone do tej przestrzeni i podłączaj je do API v1 lub klientów MCP.
          Klucz zobaczysz tylko raz; serwer przechowuje jego skrót.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        <section aria-label="Konfiguracja serwera MCP" data-testid="section-mcp-connection" className="space-y-2 rounded-md border p-4">
          <h3 className="font-medium">Serwer MCP</h3>
          <p className="text-sm text-muted-foreground">
            Użyj poświadczenia integracji jako sekretu OAuth klienta. Token dostępu MCP jest wydawany na maksymalnie 15 minut.
          </p>
          <dl className="grid gap-2 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted-foreground">Adres Streamable HTTP</dt>
            <dd><code data-testid="text-mcp-endpoint" className="break-all">{window.location.origin}/api/v1/mcp</code></dd>
            <dt className="text-muted-foreground">Metadane OAuth</dt>
            <dd><code data-testid="text-mcp-oauth-discovery" className="break-all">{window.location.origin}/.well-known/oauth-authorization-server/api</code></dd>
            <dt className="text-muted-foreground">Metadane zasobu</dt>
            <dd><code data-testid="text-mcp-resource-discovery" className="break-all">{window.location.origin}/.well-known/oauth-protected-resource/api</code></dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            Identyfikator klienta to ID integracji. Wydawaj tylko niezbędne zakresy; cofnięcie integracji unieważnia także jej tokeny MCP.
          </p>
        </section>
        <form onSubmit={(event) => void create(event)} className="space-y-4 rounded-md border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="integration-name">Nazwa</Label>
              <Input id="integration-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Np. Import faktur" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="integration-expiry">Wygasa</Label>
              <Input id="integration-expiry" type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} required />
              <p className="text-xs text-muted-foreground">Maksymalnie 365 dni od utworzenia.</p>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Zakresy dostępu</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {AVAILABLE_SCOPES.map((scope) => (
                <label key={scope.value} className="flex cursor-pointer items-start gap-2 rounded-md border p-2.5">
                  <input type="checkbox" checked={scopes.includes(scope.value)} onChange={() => toggleScope(scope.value)} className="mt-1" />
                  <span><span className="block text-sm font-medium">{scope.label}</span><span className="text-xs text-muted-foreground">{scope.detail}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" disabled={!name.trim() || scopes.length === 0 || createIntegration.isPending}>
            {createIntegration.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
            Utwórz poświadczenie
          </Button>
        </form>

        {newCredential && (
          <section aria-label="Nowy klucz integracji" className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium">Skopiuj klucz integracji teraz</p>
              <Button type="button" size="sm" variant="outline" onClick={async () => {
                await navigator.clipboard.writeText(newCredential.token);
                setCopied(true);
              }}>
                {copied ? <Check className="mr-2 h-4 w-4" /> : <Clipboard className="mr-2 h-4 w-4" />}
                {copied ? "Skopiowano" : "Kopiuj"}
              </Button>
            </div>
            <code className="block break-all rounded bg-background p-2 text-xs">{newCredential.token}</code>
            <p className="text-xs text-muted-foreground">Po zamknięciu tego widoku nie będzie można odzyskać tego tokenu.</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => setNewCredential(null)}>Zamknij podgląd klucza</Button>
          </section>
        )}

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-medium">Istniejące integracje</h3>
            <Button size="sm" variant="ghost" onClick={() => void list.refetch()} aria-label="Odśwież integracje"><RefreshCw className="h-4 w-4" /></Button>
          </div>
          {list.isLoading ? <p className="text-sm text-muted-foreground">Ładowanie…</p> :
            list.error ? <div role="alert" className="flex items-center gap-2 text-sm text-destructive"><span>Nie udało się wczytać integracji.</span><Button size="sm" variant="outline" onClick={() => void list.refetch()}>Ponów</Button></div> :
            (list.data?.length ?? 0) === 0 ? <p className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">Nie utworzono jeszcze żadnych integracji.</p> :
            <ul className="space-y-3">
              {list.data?.map((credential) => {
                const expired = new Date(credential.expiresAt).getTime() <= Date.now();
                const inactive = !!credential.revokedAt || expired;
                return (
                  <li key={credential.id} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{credential.name}</p>
                          <Badge variant={inactive ? "secondary" : "default"}>{credential.revokedAt ? "Cofnięta" : expired ? "Wygasła" : "Aktywna"}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">Wygaśnięcie: {new Date(credential.expiresAt).toLocaleString()} · Ostatnie użycie: {credential.lastUsedAt ? new Date(credential.lastUsedAt).toLocaleString() : "brak"}</p>
                        <div className="flex flex-wrap gap-1">{credential.scopes.map((scope) => <Badge key={scope} variant="outline">{scope}</Badge>)}</div>
                      </div>
                      <div className="flex gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => setSelectedUsageId(selectedUsageId === credential.id ? "" : credential.id)}>
                          Historia użycia
                        </Button>
                        {!inactive && <Button type="button" size="sm" variant="destructive" disabled={revokeIntegration.isPending} onClick={() => void revoke(credential.id, credential.name)}>
                          <ShieldOff className="mr-1.5 h-4 w-4" />Cofnij
                        </Button>}
                      </div>
                    </div>
                    {selectedUsageId === credential.id && <IntegrationUsage id={credential.id} />}
                  </li>
                );
              })}
            </ul>}
        </section>
        <p className="text-xs text-muted-foreground">Limit: 120 żądań na minutę dla każdego klucza. Treści żądań i odpowiedzi nie trafiają do historii użycia.</p>
      </CardContent>
    </Card>
  );
}
