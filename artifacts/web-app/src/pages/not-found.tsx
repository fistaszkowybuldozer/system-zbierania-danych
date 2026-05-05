import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { FileSearch } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-muted/40">
      <div className="text-center space-y-4 px-4">
        <FileSearch className="h-12 w-12 text-muted-foreground mx-auto" />
        <h1 className="text-3xl font-bold tracking-tight">Strona nie istnieje</h1>
        <p className="text-muted-foreground max-w-sm mx-auto">
          Nie znaleźliśmy strony, której szukasz. Sprawdź adres URL lub wróć do pulpitu.
        </p>
        <Link href="/dashboard">
          <Button className="mt-2">Wróć do pulpitu</Button>
        </Link>
      </div>
    </div>
  );
}
