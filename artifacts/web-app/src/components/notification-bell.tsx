import { useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Bell } from "lucide-react";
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
  const queryClient = useQueryClient();
  const { data } = useListNotifications({
    query: { queryKey: getListNotificationsQueryKey() },
  });
  const markRead = useMarkNotificationsRead();

  const entries = data?.entries ?? [];
  const unreadCount = data?.unreadCount ?? 0;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next && unreadCount > 0) {
      markRead.mutate(undefined, {
        onSuccess: () => {
          queryClient.invalidateQueries({
            queryKey: getListNotificationsQueryKey(),
          });
        },
      });
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label="Powiadomienia"
        >
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-destructive-foreground">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 p-0" align="end">
        <div className="border-b px-4 py-3">
          <h2 className="text-sm font-semibold">Powiadomienia</h2>
          <p className="text-xs text-muted-foreground">
            Ostatnia aktywność w systemie
          </p>
        </div>
        <ScrollArea className="max-h-96">
          {entries.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Brak aktywności do wyświetlenia.
            </p>
          ) : (
            <div className="divide-y">
              {entries.map((entry) => {
                const details = historyChangeDetails(entry);
                const body = (
                  <div className="space-y-1 px-4 py-3">
                    <p className="truncate text-sm font-medium">
                      {entry.recordTitle}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {historyActionVerb(entry)} przez{" "}
                      {historyActorName(entry)}
                    </p>
                    {details.map((line, i) => (
                      <p key={i} className="text-xs text-muted-foreground">
                        {line}
                      </p>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      {format(new Date(entry.createdAt), "dd.MM.yyyy HH:mm")}
                    </p>
                  </div>
                );

                if (entry.action === "deleted") {
                  return (
                    <div key={entry.id} className="opacity-80">
                      {body}
                    </div>
                  );
                }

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
