import type { Role } from "@/lib/db/schema";

export const DEMO_USERS: { email: string; name: string; role: Role }[] = [
  { email: "admin@example.com", name: "Alex Morgan", role: "admin" },
  { email: "librarian@example.com", name: "Sam Rivera", role: "librarian" },
  { email: "member@example.com", name: "Jordan Lee", role: "member" },
  { email: "priya@example.com", name: "Priya Shah", role: "member" },
  { email: "chen@example.com", name: "Chen Wei", role: "member" },
  { email: "maria@example.com", name: "Maria Gonzalez", role: "member" },
  { email: "tom@example.com", name: "Tom Becker", role: "member" },
  { email: "noah@example.com", name: "Noah Patel", role: "member" },
  { email: "aisha@example.com", name: "Aisha Khan", role: "member" },
];

export const DEMO_LOGINS: Record<Role, string> = {
  admin: "admin@example.com",
  librarian: "librarian@example.com",
  member: "member@example.com",
};
