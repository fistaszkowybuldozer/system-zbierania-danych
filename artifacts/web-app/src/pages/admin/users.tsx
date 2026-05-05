import { useState } from "react";
import { 
  useListUsers, 
  useUpdateUserRole, 
  useListRoles,
  getListUsersQueryKey
} from "@workspace/api-client-react";
import type { UserRole } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";

export default function UsersManage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: users, isLoading: usersLoading } = useListUsers();
  const { data: roles } = useListRoles();
  const updateUserRole = useUpdateUserRole();

  const handleRoleChange = async (userId: string, newRole: string) => {
    try {
      await updateUserRole.mutateAsync({
        id: userId,
        data: { role: newRole as UserRole }
      });
      queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
      toast({ title: "Sukces", description: "Rola zaktualizowana pomyślnie." });
    } catch {
      toast({ title: "Błąd", description: "Nie udało się zaktualizować roli.", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Zarządzanie Użytkownikami</h1>
        <p className="text-muted-foreground mt-1">Kontroluj dostęp i role w systemie</p>
      </div>

      <Card>
        <CardContent className="pt-6">
          {usersLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Imię i nazwisko</TableHead>
                    <TableHead>Data utworzenia</TableHead>
                    <TableHead>Rola</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users?.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center text-muted-foreground h-24">
                        Brak użytkowników
                      </TableCell>
                    </TableRow>
                  ) : (
                    users?.map((user) => (
                      <TableRow key={user.id}>
                        <TableCell className="font-medium">{user.email}</TableCell>
                        <TableCell>
                          {user.firstName || user.lastName 
                            ? `${user.firstName || ''} ${user.lastName || ''}`.trim() 
                            : <span className="text-muted-foreground italic">Brak danych</span>}
                        </TableCell>
                        <TableCell>{format(new Date(user.createdAt), "yyyy-MM-dd")}</TableCell>
                        <TableCell>
                          <Select 
                            defaultValue={user.role} 
                            onValueChange={(val) => handleRoleChange(user.id, val)}
                            disabled={updateUserRole.isPending}
                          >
                            <SelectTrigger className="w-[180px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {roles?.map(role => (
                                <SelectItem key={role.id} value={role.name}>
                                  {role.name === 'administrator' ? 'Administrator' : 
                                   role.name === 'operator' ? 'Operator' : 'Przeglądający'}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
