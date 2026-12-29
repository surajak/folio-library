"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { processNewArrivalsActivity } from "@/lib/actions/new-arrivals";

const THROTTLE_MS = 30_000;

/** Notifies the server of authenticated app activity without slowing every navigation. */
export function NewArrivalsActivity() {
  const pathname = usePathname();
  const router = useRouter();
  const lastRun = useRef(0);

  useEffect(() => {
    const now = Date.now();
    if (lastRun.current && now - lastRun.current < THROTTLE_MS) return;
    lastRun.current = now;
    let cancelled = false;
    void processNewArrivalsActivity()
      .then((res) => {
        if (!cancelled && res.ok && (res.data?.notifications ?? 0) > 0) router.refresh();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pathname, router]);

  return null;
}
