"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import { BookCover } from "@/components/book-cover";
import { AvailabilityBadge, Stars } from "@/components/books/bits";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { BookListItem } from "@/lib/library";

/** `basePath` is where each book links to: the signed-in catalogue or the public one. */
export function BookGrid({ books, basePath = "/books" }: { books: BookListItem[]; basePath?: string }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 sm:gap-x-5 md:grid-cols-4 xl:grid-cols-5">
      {books.map((b) => (
        <li key={b.id}>
          <Link
            href={`${basePath}/${b.id}`}
            className="group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <BookCover
              title={b.title}
              author={b.author}
              coverUrl={b.coverUrl}
              className="transition-[translate,box-shadow] duration-300 ease-out group-hover:-translate-y-1.5 group-hover:shadow-lift motion-reduce:transition-none motion-reduce:group-hover:translate-y-0"
            />
            <div className="space-y-1 pt-3">
              <p className="line-clamp-2 leading-snug font-medium transition-colors duration-200 group-hover:text-primary">{b.title}</p>
              <p className="truncate text-sm text-muted-foreground">{b.author}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1.5">
                <AvailabilityBadge book={b} />
                {b.avgRating !== null && <Stars value={b.avgRating} />}
              </div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const th = "h-11 px-3 text-[0.7rem] font-semibold tracking-[0.08em] text-muted-foreground uppercase";

export function BookTable({ books }: { books: BookListItem[] }) {
  const { t } = useI18n();
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-soft">
      <Table>
        <TableHeader>
          <TableRow className="border-border/70 bg-secondary/50 hover:bg-secondary/50">
            <TableHead className={cn(th, "w-[40%] pl-4")}>{t("bookFields.title")}</TableHead>
            <TableHead className={cn(th, "hidden md:table-cell")}>{t("bookFields.genre")}</TableHead>
            <TableHead className={cn(th, "hidden sm:table-cell")}>{t("bookFields.year")}</TableHead>
            <TableHead className={cn(th, "hidden lg:table-cell")}>ISBN</TableHead>
            <TableHead className={cn(th, "hidden lg:table-cell")}>{t("bookFields.shelf")}</TableHead>
            <TableHead className={th}>{t("bookFields.status")}</TableHead>
            <TableHead className={cn(th, "hidden pr-4 xl:table-cell")}>{t("bookFields.rating")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {books.map((b) => (
            <TableRow key={b.id} className="group border-border/60 transition-colors hover:bg-secondary/40">
              <TableCell className="py-3 pl-4">
                <Link href={`/books/${b.id}`} className="flex items-center gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <BookCover title={b.title} author={b.author} coverUrl={b.coverUrl} className="w-10 shrink-0" size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium transition-colors group-hover:text-primary">{b.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{b.author}</span>
                  </span>
                </Link>
              </TableCell>
              <TableCell className="hidden px-3 text-muted-foreground md:table-cell">{b.genre ?? "—"}</TableCell>
              <TableCell className="hidden px-3 text-muted-foreground tabular-nums sm:table-cell">{b.publishedYear ?? "—"}</TableCell>
              <TableCell className="hidden px-3 font-mono text-xs text-muted-foreground lg:table-cell">{b.isbn ?? "—"}</TableCell>
              <TableCell className="hidden px-3 font-mono text-xs lg:table-cell">{b.location ?? "—"}</TableCell>
              <TableCell className="px-3">
                <AvailabilityBadge book={b} long />
              </TableCell>
              <TableCell className="hidden px-3 pr-4 xl:table-cell">
                <Stars value={b.avgRating} count={b.reviewCount} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
