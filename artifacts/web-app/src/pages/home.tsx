import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { FileText, Database, ShieldCheck, BarChart } from "lucide-react";

export default function Home() {
  return (
    <div className="flex flex-col min-h-screen">
      <header className="px-4 lg:px-6 h-14 flex items-center border-b bg-background">
        <Link href="/" className="flex items-center justify-center">
          <Database className="h-6 w-6 mr-2 text-primary" />
          <span className="font-bold text-lg">System Danych</span>
        </Link>
        <nav className="ml-auto flex gap-4 sm:gap-6">
          <Link href="/sign-in">
            <Button variant="ghost">Zaloguj się</Button>
          </Link>
          <Link href="/sign-up">
            <Button>Zarejestruj się</Button>
          </Link>
        </nav>
      </header>
      <main className="flex-1">
        <section className="w-full py-12 md:py-24 lg:py-32 xl:py-48 bg-muted/40">
          <div className="container px-4 md:px-6">
            <div className="flex flex-col items-center space-y-4 text-center">
              <div className="space-y-2">
                <h1 className="text-3xl font-bold tracking-tighter sm:text-4xl md:text-5xl lg:text-6xl/none">
                  Centralny System Zbierania Danych
                </h1>
                <p className="mx-auto max-w-[700px] text-muted-foreground md:text-xl">
                  Surowe, precyzyjne narzędzie dla firm. Zbieraj, taguj i analizuj rekordy z wielu źródeł w jednym miejscu.
                </p>
              </div>
              <div className="space-x-4">
                <Link href="/sign-in">
                  <Button size="lg">Rozpocznij pracę</Button>
                </Link>
              </div>
            </div>
          </div>
        </section>
        <section className="w-full py-12 md:py-24 lg:py-32">
          <div className="container px-4 md:px-6">
            <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-3">
              <div className="flex flex-col items-center space-y-4 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <FileText className="h-8 w-8 text-primary" />
                </div>
                <h3 className="text-xl font-bold">Wprowadzanie Danych</h3>
                <p className="text-muted-foreground">
                  Zarządzaj rekordami przez panel webowy, aplikację mobilną lub API.
                </p>
              </div>
              <div className="flex flex-col items-center space-y-4 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <BarChart className="h-8 w-8 text-primary" />
                </div>
                <h3 className="text-xl font-bold">Raportowanie</h3>
                <p className="text-muted-foreground">
                  Generuj zaawansowane raporty i analizuj trendy w czasie rzeczywistym.
                </p>
              </div>
              <div className="flex flex-col items-center space-y-4 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
                  <ShieldCheck className="h-8 w-8 text-primary" />
                </div>
                <h3 className="text-xl font-bold">Kontrola Dostępu</h3>
                <p className="text-muted-foreground">
                  Trzy poziomy uprawnień: administrator, operator i przeglądający.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>
      <footer className="flex flex-col gap-2 sm:flex-row py-6 w-full shrink-0 items-center px-4 md:px-6 border-t">
        <p className="text-xs text-muted-foreground">
          &copy; {new Date().getFullYear()} System Danych. Wszelkie prawa zastrzeżone.
        </p>
      </footer>
    </div>
  );
}
