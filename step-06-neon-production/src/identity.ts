export type MemberRole = "owner" | "admin" | "member";

export type Identity = {
  userId: string;
  orgId: string;
  role: MemberRole;
};

export async function resolveIdentity(db: D1Database, userId: string): Promise<Identity | null> {
  const row = await db
    .prepare(
      `SELECT "organizationId" as organizationId, "role" as role
       FROM member
       WHERE "userId" = ?
       ORDER BY "createdAt" ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ organizationId: string; role: string }>();

  if (!row) return null;
  const role = row.role === "owner" || row.role === "admin" || row.role === "member" ? row.role : null;
  if (!role) return null;
  return { userId, orgId: row.organizationId, role };
}