import { useState } from "react";
import {
  getGetNotificationPreferencesQueryKey,
  getListNotificationsQueryKey,
  useGetNotificationPreferences,
  useListTags,
  useUpdateNotificationPreferences,
  type Tag,
} from "@workspace/api-client-react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useQueryClient } from "@tanstack/react-query";

const preferenceOptions: {
  key: "created" | "updated" | "deleted";
  title: string;
  description: string;
}[] = [
  {
    key: "created",
    title: "Nowy rekord",
    description: "Gdy ktoś utworzy rekord.",
  },
  {
    key: "updated",
    title: "Zmiana rekordu",
    description: "Gdy ktoś edytuje rekord.",
  },
  {
    key: "deleted",
    title: "Usunięty rekord",
    description: "Gdy ktoś usunie rekord.",
  },
];

export default function NotificationSettings() {
  const queryClient = useQueryClient();
  const {
    data: tags,
    isLoading: tagsLoading,
    isError: tagsError,
    refetch: refetchTags,
  } = useListTags();
  const {
    data: preferences,
    isLoading,
    isError,
    refetch,
  } = useGetNotificationPreferences({
    query: { queryKey: getGetNotificationPreferencesQueryKey() },
  });
  const updatePreferences = useUpdateNotificationPreferences();
  const [saveError, setSaveError] = useState<string | null>(null);

  const changePreference = async (
    key: "created" | "updated" | "deleted",
    checked: boolean,
  ) => {
    setSaveError(null);
    try {
      await updatePreferences.mutateAsync({ data: { [key]: checked } });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getGetNotificationPreferencesQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getListNotificationsQueryKey(),
        }),
      ]);
    } catch {
      setSaveError("Nie udało się zapisać ustawienia. Spróbuj ponownie.");
    }
  };

  const changeTag = async (tag: Tag, checked: boolean) => {
    if (!preferences) return;
    const selectedTagIds = new Set(preferences.tagIds);
    if (checked) selectedTagIds.add(tag.id);
    else selectedTagIds.delete(tag.id);
    setSaveError(null);
    try {
      await updatePreferences.mutateAsync({
        data: { tagIds: [...selectedTagIds].sort((a, b) => a - b) },
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getGetNotificationPreferencesQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getListNotificationsQueryKey(),
        }),
      ]);
    } catch {
      setSaveError("Nie udało się zapisać ustawienia. Spróbuj ponownie.");
    }
  };

  return (
    <section className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Preferencje powiadomień
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Wybierz, które zmiany w rekordach mają pojawiać się w Twojej aktywności.
          Twoje własne zmiany nie są pokazywane.
        </p>
      </div>

      <div className="divide-y rounded-lg border bg-background">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Wczytywanie zapisanych ustawień…
          </div>
        ) : isError || !preferences ? (
          <div role="alert" className="space-y-3 p-5 text-sm">
            <p className="text-destructive">
              Nie udało się pobrać zapisanych ustawień.
            </p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Spróbuj ponownie
            </Button>
          </div>
        ) : (
          preferenceOptions.map((option) => (
            <div
              key={option.key}
              className="flex items-center justify-between gap-4 p-4"
            >
              <div>
                <p className="text-sm font-medium">{option.title}</p>
                <p className="text-sm text-muted-foreground">
                  {option.description}
                </p>
              </div>
              <Switch
                checked={preferences[option.key] ?? false}
                onCheckedChange={(checked) =>
                  void changePreference(option.key, checked)
                }
                disabled={updatePreferences.isPending}
                aria-label={option.title}
              />
            </div>
          ))
        )}
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">Tagi</h2>
          <p className="text-sm text-muted-foreground">
            Bez wybranych tagów zobaczysz zmiany ze wszystkich obszarów.
          </p>
        </div>
        <div className="divide-y rounded-lg border bg-background">
          {tagsLoading ? (
            <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Wczytywanie tagów…
            </div>
          ) : tagsError ? (
            <div role="alert" className="space-y-3 p-5 text-sm">
              <p className="text-destructive">Nie udało się pobrać tagów.</p>
              <Button variant="outline" size="sm" onClick={() => void refetchTags()}>
                Spróbuj ponownie
              </Button>
            </div>
          ) : tags?.length ? (
            tags.map((tag) => (
              <div
                key={tag.id}
                className="flex items-center justify-between gap-4 p-4"
              >
                <p className="text-sm font-medium">{tag.name}</p>
                <Switch
                  checked={preferences?.tagIds.includes(tag.id) ?? false}
                  onCheckedChange={(checked) => void changeTag(tag, checked)}
                  disabled={!preferences || updatePreferences.isPending}
                  aria-label={`Powiadomienia dla tagu ${tag.name}`}
                />
              </div>
            ))
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              Nie ma jeszcze żadnych tagów.
            </p>
          )}
        </div>
      </section>

      {updatePreferences.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Zapisywanie ustawienia…
        </p>
      )}
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
    </section>
  );
}
