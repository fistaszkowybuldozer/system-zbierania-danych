import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { format } from "date-fns";
import { Bell, Loader2 } from "lucide-react";
import {
  useListNotifications,
  useMarkNotificationsRead,
  getListNotificationsQueryKey,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  historyActorName,
  historyActionVerb,
  historyChangeDetails,
} from "@/lib/record-history";

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [location] = useLocation();
  const previousLocation = useRef(location);
  const { data, isLoading, isError, refetch } = useListNotifications({
    query: { queryKey: getListNotificationsQueryKey() },
  });
  const markRead = useMarkNotificationsRead();

  useEffect(() => {
    if (previousLocation.current !== location) {
      previousLocation.current = location;
      setOpen(false);
      void refetch();
    }
  }, [location, refetch]);

  const entries = data?.entries ?? [];
  const reminders = data?.reminders ?? [];
  const mentions = data?.mentions ?? [];
  const unreadCount = data?.unreadCount ?? 0;

  const refreshPanel = async () => {
    setPanelError(null);
    setRefreshing(true);
    try {
      const feed = await refetch();
      if (feed.isError || !feed.data) {
        setPanelError("Nie udało się pobrać powiadomień.");
        return;
      }
      // Acknowledge only the snapshot actually loaded, not newer arrivals.
      await markRead.mutateAsync({ data: { readThrough: feed.data.readThrough } });
      await refetch();
    } catch {
      setPanelError("Nie udało się oznaczyć powiadomień jako przeczytane.");
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next && !refreshing) void refreshPanel();
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={unreadCount > 0 ? `Powiadomienia: ${unreadCount} nieprzeczytanych` : "Powiadomienia"}
        >
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-destructive-foreground">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[calc(100vw-2rem)] p-0" align="end">
        <div className="border-b px-4 py-3">
          <h2 className="text-sm font-semibold">Powiadomienia</h2>
          <p className="text-xs text-muted-foreground">
            Ostatnia aktywność w systemie
          </p>
        </div>
        {(panelError || isError) && (
          <div role="alert" className="border-b px-4 py-3 text-sm text-destructive">
            <p>{panelError ?? "Nie udało się pobrać powiadomień."}</p>
            <Button variant="outline" size="sm" onClick={() => void refreshPanel()} disabled={refreshing} className="mt-2">
              Spróbuj ponownie
            </Button>
          </div>
        )}
        <ScrollArea className="h-96">
          {isLoading || refreshing ? (
            <div role="status" className="flex justify-center gap-2 px-4 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Pobieranie powiadomień…
            </div>
          ) : entries.length === 0 && reminders.length === 0 && mentions.length === 0 && !isError && !panelError ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Brak aktywności do wyświetlenia.
            </p>
          ) : (
            <div className="divide-y">
              {mentions.map((mention) => (
                <Link
                  key={`mention-${mention.id}`}
                  href={mention.entityType === "case" ? `/cases/${mention.entityId}` : `/records/${mention.entityId}`}
                  onClick={() => setOpen(false)}
                >
                  <div className="cursor-pointer space-y-1 px-4 py-3 transition-colors hover:bg-muted/50">
                    <p className="truncate text-sm font-medium">{mention.entityTitle}</p>
                    <p className="text-xs text-primary">{mention.actorName} oznaczył(a) Cię w dyskusji</p>
                    <p className="text-xs text-muted-foreground">{format(new Date(mention.createdAt), "dd.MM.yyyy HH:mm")}</p>
                  </div>
                </Link>
              ))}
              {reminders.map((reminder) => (
                <Link
                  key={`reminder-${reminder.id}`}
                  href={reminder.entityType === "case" ? `/cases/${reminder.entityId}` : `/records/${reminder.entityId}`}
                  onClick={() => setOpen(false)}
                >
                  <div className="cursor-pointer space-y-1 px-4 py-3 transition-colors hover:bg-muted/50">
                    <p className="text-sm font-medium">{reminder.entityTitle}</p>
                    <p className="text-xs text-primary">{reminder.message}</p>
                    <p className="text-xs text-muted-foreground">
                      {reminder.workflowStatusLabel ? `${reminder.workflowStatusLabel} · ` : ""}
                      {format(new Date(reminder.createdAt), "dd.MM.yyyy HH:mm")}
                    </p>
                  </div>
                </Link>
              ))}
              {entries.map((entry) => {
                const details = historyChangeDetails(entry);
                const body = (
                  <div className="space-y-1 break-words px-4 py-3">
                    <p className="truncate text-sm font-medium">
                      {entry.recordTitle}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {historyActionVerb(entry)} przez{" "}
                      {historyActorName(entry)}
                    </p>
                    {details.map((line, i) => (
                      <p key={i} className="line-clamp-2 text-xs text-muted-foreground">
                        {line}
                      </p>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      {format(new Date(entry.createdAt), "dd.MM.yyyy HH:mm")}
                    </p>
                  </div>
                );

                return (
                  <Link
                    key={entry.id}
                    href={`/records/${entry.recordId}`}
                    onClick={() => setOpen(false)}
                  >
                    <div className="cursor-pointer transition-colors hover:bg-muted/50">
                      {body}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
