import { useState, useRef } from "react";
import { 
  useListReportDefinitions, 
  getRunReportDefinitionQueryKey 
} from "@workspace/api-client-react";
import { getRecordsSummary } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2, Play, RefreshCw } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { runReportDefinition } from "@workspace/api-client-react";

export default function ReportsList() {
  const { data: reports, isLoading } = useListReportDefinitions();
  const [activeReportId, setActiveReportId] = useState<number | null>(null);
  const [runKey, setRunKey] = useState(0);

  const { data: runResult, isFetching: isRunning } = useQuery({
    queryKey: [...getRunReportDefinitionQueryKey(activeReportId as number), runKey],
    queryFn: () => runReportDefinition(activeReportId as number),
    enabled: activeReportId !== null,
  });

  const handleRunReport = (id: number) => {
    if (id === activeReportId) {
      setRunKey((k) => k + 1);
    } else {
      setActiveReportId(id);
      setRunKey(0);
    }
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
                  ) : activeReportId === report.id ? (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  ) : (
                    <Play className="mr-2 h-4 w-4" />
                  )}
                  {activeReportId === report.id ? "Odśwież" : "Uruchom"}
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
