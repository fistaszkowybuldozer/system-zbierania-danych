import { useState } from "react";
import { 
  useListReportDefinitions, 
  useRunReportDefinition, 
  getRunReportDefinitionQueryKey 
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2, Play } from "lucide-react";

export default function ReportsList() {
  const { data: reports, isLoading } = useListReportDefinitions();
  const [activeReportId, setActiveReportId] = useState<number | null>(null);

  const { data: runResult, isFetching: isRunning } = useRunReportDefinition(
    activeReportId as number,
    {
      query: {
        enabled: activeReportId !== null,
        queryKey: getRunReportDefinitionQueryKey(activeReportId as number),
      },
    }
  );

  const handleRunReport = (id: number) => {
    setActiveReportId(id);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Raporty</h1>
        <p className="text-muted-foreground mt-1">Dostępne definicje raportów w systemie</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {isLoading ? (
          <>
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </>
        ) : (
          reports?.map((report) => (
            <Card key={report.id} className={activeReportId === report.id ? "border-primary" : ""}>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg">{report.name}</CardTitle>
                <CardDescription>{report.description || "Brak opisu"}</CardDescription>
              </CardHeader>
              <CardContent>
                <Button 
                  onClick={() => handleRunReport(report.id)} 
                  variant={activeReportId === report.id ? "default" : "outline"}
                  disabled={isRunning && activeReportId === report.id}
                  className="w-full"
                >
                  {isRunning && activeReportId === report.id ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="mr-2 h-4 w-4" />
                  )}
                  Uruchom
                </Button>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {activeReportId && (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Wyniki: {runResult?.report?.name || "Ładowanie..."}</CardTitle>
          </CardHeader>
          <CardContent>
            {isRunning ? (
              <div className="flex items-center justify-center p-12">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
              </div>
            ) : runResult?.data && runResult.data.length > 0 ? (
              <div className="rounded-md border overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {Object.keys(runResult.data[0]).map((key) => (
                        <TableHead key={key}>{key}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {runResult.data.map((row, i) => (
                      <TableRow key={i}>
                        {Object.values(row).map((val, j) => (
                          <TableCell key={j}>{String(val)}</TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="text-center p-12 text-muted-foreground">
                Brak danych do wyświetlenia.
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
