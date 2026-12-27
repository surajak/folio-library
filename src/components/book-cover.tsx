"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n/client";

// Muted, bookish cloth colours for generated covers.
const CLOTHS = [
  ["#1f4d3f", "#e9dcc0"],
  ["#6b2d2a", "#f1e2c8"],
  ["#22395c", "#e6dcc5"],
  ["#5a4a2b", "#f3e7cf"],
  ["#3d2f4f", "#eadfcb"],
  ["#2f4f4f", "#efe4cd"],
  ["#7a4b20", "#f6ead2"],
  ["#40513b", "#ece2c9"],
];

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Open Library serves the same cover at several sizes; small thumbnails don't need the large file.
function coverSrc(url: string, size: "sm" | "md" | "lg") {
  // Legacy Google Books rows were saved with zoom=0, which returns a "not available" placeholder.
  const normalized = url.replace(/zoom=0(?=[&]|$)/, "zoom=1");
  if (size === "lg") return normalized;
  return normalized.replace(/(covers\.openlibrary\.org\/b\/id\/\d+)-L\.jpg$/, "$1-M.jpg");
}

export function BookCover({
  title,
  author,
  coverUrl,
  className,
  size = "md",
}: {
  title: string;
  author: string;
  coverUrl?: string | null;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const { t } = useI18n();
  const src = coverUrl ? coverSrc(coverUrl, size) : null;
  const showImage = src !== null && failedSrc !== src;
  const loaded = src !== null && loadedSrc === src;
  const [bg, fg] = CLOTHS[hash(title + author) % CLOTHS.length];

  return (
    <div
      className={cn(
        "relative aspect-[2/3] overflow-hidden rounded-md bg-muted shadow-[0_1px_2px_rgba(0,0,0,0.12),0_8px_20px_-12px_rgba(0,0,0,0.45)]",
        className,
      )}
    >
      {/* The cloth cover is always underneath, so a slow or missing image never leaves a blank card. */}
      <div
        className="flex size-full flex-col justify-between p-[9%]"
        style={{ background: `linear-gradient(160deg, ${bg}, color-mix(in oklch, ${bg} 70%, black))`, color: fg }}
        role={showImage ? undefined : "img"}
        aria-label={showImage ? undefined : t("books.coverOf", { title })}
        aria-hidden={showImage || undefined}
      >
        <div className="h-px w-full opacity-50" style={{ background: fg }} />
        <div className="space-y-[6%] text-center">
          <p
            className={cn(
              "font-heading leading-tight font-semibold text-balance",
              size === "sm" ? "text-[0.6rem]" : size === "lg" ? "text-2xl" : "text-sm",
            )}
          >
            {title}
          </p>
          <p className={cn("tracking-wide uppercase opacity-80", size === "lg" ? "text-xs" : "text-[0.5rem]")}>{author}</p>
        </div>
        <div className="h-px w-full opacity-50" style={{ background: fg }} />
      </div>
      {showImage && src && (
        // eslint-disable-next-line @next/next/no-img-element -- covers come from arbitrary hosts
        <img
          key={src}
          src={src}
          alt={t("books.coverOf", { title })}
          loading="lazy"
          decoding="async"
          className={cn(
            "absolute inset-0 size-full object-cover transition-opacity duration-300",
            loaded ? "opacity-100" : "opacity-0",
          )}
          onError={() => setFailedSrc(src)}
          onLoad={(e) => {
            // Open Library returns a 1×1 placeholder when it has no cover.
            if (e.currentTarget.naturalWidth < 10) setFailedSrc(src);
            else setLoadedSrc(src);
          }}
        />
      )}
      {/* subtle spine shading */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-[6%] bg-gradient-to-r from-black/25 to-transparent" />
    </div>
  );
}
