export const USER_ROLE_NAMES = [
  "administrator",
  "operator",
  "viewer",
] as const;

export type UserRole = (typeof USER_ROLE_NAMES)[number];

export function isUserRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLE_NAMES as readonly string[]).includes(value)
  );
}

export interface AuthRoleRepository {
  getUserRoleId(userId: string): Promise<number | null>;
  getRoleNameById(roleId: number): Promise<string | null>;
  getRoleIdByName(roleName: string): Promise<number | null>;
  createUser(input: { id: string; email: string; roleId: number }): Promise<void>;
}

export interface UserRoleUpdateRepository {
  getRoleIdByName(roleName: string): Promise<number | null>;
  updateUserRole(userId: string, roleId: number): Promise<boolean>;
}

export async function syncAuthenticatedUserRole(
  repository: AuthRoleRepository,
  input: { id: string; email: string },
): Promise<{ userId: string; role: UserRole }> {
  const existingRoleId = await repository.getUserRoleId(input.id);

  if (existingRoleId !== null) {
    const existingRoleName =
      await repository.getRoleNameById(existingRoleId);
    if (!isUserRole(existingRoleName)) {
      throw new Error(
        `User ${input.id} has a missing or unsupported role assignment`,
      );
    }
    return { userId: input.id, role: existingRoleName };
  }

  const viewerRoleId = await repository.getRoleIdByName("viewer");
  if (viewerRoleId === null) {
    throw new Error(
      "Viewer role not found in database — ensure server bootstrap has run and roles are seeded",
    );
  }

  await repository.createUser({
    id: input.id,
    email: input.email,
    roleId: viewerRoleId,
  });
  return { userId: input.id, role: "viewer" };
}

export type UserRoleUpdateResult =
  | { status: "invalid-role" }
  | { status: "role-not-found" }
  | { status: "user-not-found" }
  | { status: "updated"; role: UserRole };

export async function updateUserRole(
  repository: UserRoleUpdateRepository,
  userId: string,
  requestedRole: unknown,
): Promise<UserRoleUpdateResult> {
  if (!isUserRole(requestedRole)) {
    return { status: "invalid-role" };
  }

  const roleId = await repository.getRoleIdByName(requestedRole);
  if (roleId === null) {
    return { status: "role-not-found" };
  }

  const updated = await repository.updateUserRole(userId, roleId);
  if (!updated) {
    return { status: "user-not-found" };
  }

  return { status: "updated", role: requestedRole };
}