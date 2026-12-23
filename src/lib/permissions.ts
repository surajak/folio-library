import type { Role } from "@/lib/db/schema";

/**
 * Role-based access control. Every server action and protected page checks permissions
 * against the role on the user row, so the UI hiding a button is never the only line of defence.
 */
export const PERMISSIONS = {
  "books:manage": ["admin", "librarian"], // add / edit / delete / import books, manage copies
  "loans:manage": ["admin", "librarian"], // issue & receive books for any member, see all loans
  "fines:manage": ["admin", "librarian"], // record payments, waive or add fines
  "activity:view": ["admin", "librarian"],
  "reports:view": ["admin", "librarian"],
  "users:manage": ["admin"], // add people, change roles
  "settings:manage": ["admin"], // library rules, new libraries, demo reset
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
