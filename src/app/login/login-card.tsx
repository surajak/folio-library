"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { signInWithGoogleAction } from "@/lib/actions/auth";
import { DemoLoginButtons } from "@/demo/login";
import { useI18n } from "@/i18n/client";

export function LoginCard({ isDemoMode }: { isDemoMode: boolean }) {
  const { t } = useI18n();
  const [pending, startTransition] = useTransition();

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle className="font-heading text-2xl">{t("login.welcome")}</CardTitle>
        <CardDescription>{isDemoMode ? t("login.pick") : "Sign in with your Google account."}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {isDemoMode ? (
          <DemoLoginButtons />
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => startTransition(async () => signInWithGoogleAction())}
            className="flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-3 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {pending && <Loader2 className="size-4 animate-spin" />}
            Continue with Google
          </button>
        )}
      </CardContent>
    </Card>
  );
}
