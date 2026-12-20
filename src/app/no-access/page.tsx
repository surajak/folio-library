import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { signOutAction } from "@/lib/actions/auth";

export default async function NoAccessPage() {
  const session = await auth();
  if (!session) redirect("/login");

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-8 px-4 py-12">
      <Logo href="/login" />
      <section className="w-full max-w-md space-y-5 rounded-xl border bg-card p-6 text-center shadow-sm">
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold">No access yet</h1>
          <p className="text-sm text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{session.user?.email ?? "Unknown account"}</span>.
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          An admin must invite you before you can access this library. If an admin invited you after you signed in,
          sign out and sign in again to accept the invitation.
        </p>
        <form action={signOutAction}>
          <Button type="submit" className="w-full">Sign out</Button>
        </form>
      </section>
    </main>
  );
}
