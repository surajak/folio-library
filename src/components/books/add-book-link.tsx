"use client";

import Link, { useLinkStatus } from "next/link";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/client";

function AddBookContent() {
  const { pending } = useLinkStatus();
  const { t } = useI18n();
  return (
    <>
      {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
      <span>{t("shell.addBook")}</span>
      <span className="sr-only" aria-live="polite">
        {pending ? t("common.loading") : ""}
      </span>
    </>
  );
}

export function AddBookLink({ className, size }: { className?: string; size?: "default" | "sm" }) {
  return (
    <Button asChild size={size} className={className}>
      <Link href="/books/new" prefetch={false}>
        <AddBookContent />
      </Link>
    </Button>
  );
}
