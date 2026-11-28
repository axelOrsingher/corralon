import { sql } from "drizzle-orm";

import { users } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { hashPassword, verifyPassword } from "./password";
import type { SessionUser } from "./session-token";

/** Hash of a throwaway value, verified when the email is unknown so both paths cost the same. */
let dummyHash: Promise<string> | undefined;

/**
 * Checks email + password against `users`. The email is matched case-insensitively (same rule
 * as the unique index). Returns `null` for an unknown email, a wrong password or an inactive
 * user, without telling which.
 */
export async function authenticate(
  db: Db,
  email: string,
  password: string,
): Promise<SessionUser | null> {
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);

  if (!user) {
    dummyHash ??= hashPassword("no-such-user");
    await verifyPassword(password, await dummyHash);
    return null;
  }

  const passwordMatches = await verifyPassword(password, user.passwordHash);
  if (!passwordMatches || !user.active) return null;

  return { id: user.id, name: user.name, role: user.role };
}
