export const DEFAULT_ROLES = [
  {
    id: 1,
    name: "administrator",
    description: "Full access including user management",
  },
  {
    id: 2,
    name: "operator",
    description: "Can create and edit records and tags",
  },
  { id: 3, name: "viewer", description: "Read-only access" },
] as const;

export interface SeededRole {
  id: number;
  name: string;
  description: string;
}

export interface RoleSeedRepository {
  insertDefaultsIfMissing(roles: readonly SeededRole[]): Promise<void>;
  listRoles(): Promise<SeededRole[]>;
}

export async function seedDefaultRoles(
  repository: RoleSeedRepository,
): Promise<SeededRole[]> {
  await repository.insertDefaultsIfMissing(DEFAULT_ROLES);
  const roles = await repository.listRoles();
  const missing = DEFAULT_ROLES.filter(
    (required) =>
      !roles.some(
        (role) => role.id === required.id && role.name === required.name,
      ),
  );

  if (missing.length > 0) {
    throw new Error(
      `Required roles are missing or have unexpected IDs after seeding: ${missing.map((role) => `${role.name} (id ${role.id})`).join(", ")}`,
    );
  }

  return roles;
}