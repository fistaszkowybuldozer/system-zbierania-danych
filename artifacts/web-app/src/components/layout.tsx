import { Link, useLocation } from "wouter";
import { useClerk, useUser } from "@clerk/react";
import {
  LayoutDashboard,
  FileText,
  BarChart2,
  Tags,
  Users,
  LogOut,
  Menu,
  Settings,
  Building2,
  ShieldAlert,
  RefreshCw,
  Layers,
  Briefcase,
  GitBranch,
  ListTodo,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NotificationBell } from "@/components/notification-bell";
import { useWorkspace, workspaceRoleLabel } from "@/lib/workspace-context";
import { useState } from "react";

interface LayoutProps {
  children: React.ReactNode;
  requireWorkspace?: boolean;
}

export function WorkspaceSelector({ className = "" }: { className?: string }) {
  const ws = useWorkspace();
  if (ws.status === "loading") return <Skeleton className={`h-9 w-48 ${className}`} />;
  if (ws.status === "error") {
    return (
      <Button variant="outline" size="sm" onClick={ws.refetch} className={className} data-testid="button-retry-workspaces">
        <RefreshCw className="mr-2 h-4 w-4" /> Ponów wczytanie przestrzeni
      </Button>
    );
  }
  const revoked = ws.status === "revoked";
  return (
    <Select
      value={ws.selectedId != null ? String(ws.selectedId) : undefined}
      onValueChange={(v) => {
        const id = Number(v);
        if (id !== ws.selectedId) ws.selectWorkspace(id);
      }}
    >
      <SelectTrigger
        className={`h-9 w-56 ${revoked ? "border-destructive text-destructive" : ""} ${className}`}
        data-testid="select-workspace"
        aria-label="Przestrzeń robocza"
      >
        <Building2 className="mr-2 h-4 w-4 shrink-0" />
        <SelectValue placeholder="Wybierz przestrzeń" />
      </SelectTrigger>
      <SelectContent>
        {revoked && ws.selectedId != null && (
          <SelectItem value={String(ws.selectedId)} disabled>
            Przestrzeń #{ws.selectedId} (brak dostępu)
          </SelectItem>
        )}
        {ws.workspaces.map((w) => (
          <SelectItem key={w.id} value={String(w.id)} data-testid={`option-workspace-${w.id}`}>
            {w.name}
          </SelectItem>
        ))}
        {ws.workspaces.length === 0 && !revoked && (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">Brak dostępnych przestrzeni</div>
        )}
      </SelectContent>
    </Select>
  );
}

function WorkspaceBlocked() {
  const ws = useWorkspace();
  const canManage = ws.globalAdministrator;
  if (ws.status === "loading") {
    return (
      <div className="space-y-4" data-testid="status-workspace-loading">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  const content =
    ws.status === "error"
      ? { title: "Nie udało się wczytać przestrzeni roboczych", body: "Sprawdź połączenie i spróbuj ponownie." }
      : ws.status === "revoked"
        ? {
            title: "Brak dostępu do wybranej przestrzeni",
            body: `Twoje członkostwo w przestrzeni #${ws.selectedId} zostało cofnięte lub przestrzeń nie istnieje. Dane z tej przestrzeni zostały ukryte. Wybierz inną przestrzeń w selektorze powyżej.`,
          }
        : {
            title: "Nie należysz do żadnej przestrzeni",
            body: "Poproś administratora przestrzeni o dodanie Twojego adresu e-mail. Dostęp pojawi się automatycznie.",
          };
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-lg border bg-background p-8 text-center" data-testid="status-workspace-blocked">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <ShieldAlert className="h-6 w-6" />
      </div>
      <h2 className="text-lg font-semibold">{content.title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{content.body}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={ws.refetch} data-testid="button-refresh-access">
          <RefreshCw className="mr-2 h-4 w-4" /> Sprawdź ponownie
        </Button>
        {canManage && (
          <Link href="/settings/workspaces">
            <Button data-testid="link-manage-workspaces">Zarządzaj przestrzeniami</Button>
          </Link>
        )}
      </div>
    </div>
  );
}

export function Layout({ children, requireWorkspace = true }: LayoutProps) {
  const [location] = useLocation();
  const { signOut } = useClerk();
  const { user } = useUser();
  const ws = useWorkspace();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const navigation = [
    { name: "Pulpit", href: "/dashboard", icon: LayoutDashboard },
    { name: "Rekordy", href: "/records", icon: FileText },
    { name: "Sprawy", href: "/cases", icon: Briefcase },
    { name: "Moje zadania", href: "/my-tasks", icon: ListTodo },
    { name: "Raporty", href: "/reports", icon: BarChart2 },
    { name: "Powiadomienia", href: "/settings/notifications", icon: Settings },
  ];

  if (ws.role === "administrator" || ws.role === "operator") {
    navigation.push({ name: "Tagi", href: "/tags", icon: Tags });
  }

  if (ws.role === "administrator") {
    navigation.push({ name: "Typy obiektów", href: "/admin/object-types", icon: Layers });
    navigation.push({ name: "Procesy zatwierdzania", href: "/admin/workflows", icon: GitBranch });
  }

  if (ws.role === "administrator" || ws.globalAdministrator) {
    navigation.push({ name: "Przestrzenie", href: "/settings/workspaces", icon: Building2 });
  }

  if (ws.globalAdministrator) {
    navigation.push({ name: "Użytkownicy", href: "/admin/users", icon: Users });
  }

  const NavLinks = () => (
    <nav className="flex flex-col gap-1 p-4">
      {navigation.map((item) => {
        const isActive = location.startsWith(item.href);
        return (
          <Link key={item.name} href={item.href}>
            <Button
              variant={isActive ? "secondary" : "ghost"}
              className={`w-full justify-start ${isActive ? "font-semibold" : ""}`}
              onClick={() => setIsMobileMenuOpen(false)}
            >
              <item.icon className="mr-2 h-4 w-4" />
              {item.name}
            </Button>
          </Link>
        );
      })}
    </nav>
  );

  const roleText = ws.role
    ? `${workspaceRoleLabel[ws.role]} w: ${ws.activeWorkspace?.name ?? ""}`
    : ws.status === "revoked"
      ? "Brak dostępu do przestrzeni"
      : ws.status === "none"
        ? "Bez przestrzeni"
        : "";

  const blocked = requireWorkspace && ws.status !== "ready";

  return (
    <div className="flex min-h-screen w-full bg-muted/40">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 flex-col border-r bg-background lg:flex">
        <div className="flex h-14 items-center border-b px-6">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold">
            <div className="flex h-6 w-6 items-center justify-center rounded bg-primary text-primary-foreground">
              <BarChart2 className="h-4 w-4" />
            </div>
            <span>System Danych</span>
          </Link>
        </div>
        <div className="flex-1 overflow-auto">
          <NavLinks />
        </div>
        <div className="border-t p-4">
          <div className="mb-4 px-2 text-sm text-muted-foreground truncate">
            {user?.primaryEmailAddress?.emailAddress}
            <div className="text-xs mt-1 text-primary truncate" data-testid="text-workspace-role" title={roleText}>
              {roleText}
            </div>
            {ws.globalAdministrator && (
              <div className="text-[11px] mt-0.5 uppercase tracking-wide">Administrator globalny</div>
            )}
          </div>
          <Button
            variant="outline"
            className="w-full justify-start text-muted-foreground"
            onClick={() => signOut()}
          >
            <LogOut className="mr-2 h-4 w-4" />
            Wyloguj się
          </Button>
        </div>
      </aside>

      {/* Mobile Sidebar */}
      <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
        <SheetContent side="left" className="w-64 p-0">
          <div className="flex h-14 items-center border-b px-6">
            <span className="font-semibold">System Danych</span>
          </div>
          <div className="px-4 pt-4 text-xs text-primary">{roleText}</div>
          <div className="flex-1 overflow-auto">
            <NavLinks />
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 border-b bg-background px-4 lg:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setIsMobileMenuOpen(true)}
          >
            <Menu className="h-5 w-5" />
            <span className="sr-only">Toggle menu</span>
          </Button>
          <WorkspaceSelector className="max-w-[60vw]" />
          {ws.role && (
            <span className="hidden rounded border px-2 py-0.5 text-xs text-muted-foreground sm:inline" data-testid="badge-workspace-role">
              {workspaceRoleLabel[ws.role]}
            </span>
          )}
          <div className="flex flex-1 items-center justify-end">
            {ws.status === "ready" && <NotificationBell key={ws.scopeKey} />}
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6 lg:p-8">
          <div className="mx-auto max-w-6xl" key={ws.scopeKey}>
            {blocked ? <WorkspaceBlocked /> : children}
          </div>
        </main>
      </div>
    </div>
  );
}
