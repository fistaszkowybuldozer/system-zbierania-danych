import { Link, useLocation } from "wouter";
import { useClerk, useUser } from "@clerk/react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import {
  LayoutDashboard,
  FileText,
  BarChart2,
  Tags,
  Users,
  LogOut,
  Menu,
  Settings,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { NotificationBell } from "@/components/notification-bell";
import { useState } from "react";

interface LayoutProps {
  children: React.ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const [location] = useLocation();
  const { signOut } = useClerk();
  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const navigation = [
    { name: "Pulpit", href: "/dashboard", icon: LayoutDashboard },
    { name: "Rekordy", href: "/records", icon: FileText },
    { name: "Raporty", href: "/reports", icon: BarChart2 },
    { name: "Powiadomienia", href: "/settings/notifications", icon: Settings },
  ];

  if (me?.role === "administrator" || me?.role === "operator") {
    navigation.push({ name: "Tagi", href: "/tags", icon: Tags });
  }

  if (me?.role === "administrator") {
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
            <div className="text-xs uppercase mt-1 text-primary">{me?.role}</div>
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
          <div className="flex-1 overflow-auto">
            <NavLinks />
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content */}
      <div className="flex flex-1 flex-col">
        <header className="flex h-14 items-center gap-4 border-b bg-background px-4 lg:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setIsMobileMenuOpen(true)}
          >
            <Menu className="h-5 w-5" />
            <span className="sr-only">Toggle menu</span>
          </Button>
          <div className="flex flex-1 items-center justify-end">
            <NotificationBell />
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6 lg:p-8">
          <div className="mx-auto max-w-6xl">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
