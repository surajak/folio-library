"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowUpDown, BookCheck, Check, Languages, LayoutGrid, List, Loader2, ScanBarcode, Search, Sparkles, Tags, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { BarcodeScannerDialog } from "@/components/barcode-scanner";
import { interpretSearch } from "@/lib/ai-client";
import { aiErrorMessage } from "@/lib/ai-messages";
import { useI18n } from "@/i18n/client";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";

const FIELDS: [string, MessageKey][] = [
  ["all", "catalogue.fields.all"],
  ["title", "bookFields.title"],
  ["author", "bookFields.author"],
  ["isbn", "catalogue.fields.isbn"],
  ["genre", "bookFields.genre"],
  ["tags", "bookFields.tags"],
  ["publisher", "bookFields.publisher"],
];

const SORT_LABELS: [string, MessageKey][] = [
  ["relevance", "catalogue.sorts.relevance"],
  ["title", "catalogue.sorts.title"],
  ["author", "catalogue.sorts.author"],
  ["popular", "catalogue.sorts.popular"],
  ["rating", "catalogue.sorts.rating"],
  ["year", "catalogue.sorts.year"],
  ["newest", "catalogue.sorts.newest"],
];

const LANGUAGES: [string, MessageKey][] = [
  ["en", "catalogue.languages.en"],
  ["mr", "catalogue.languages.mr"],
  ["hi", "catalogue.languages.hi"],
  ["other", "catalogue.languages.others"],
];

const AI_PARAMS = { why: null, kw: null, from: null, to: null } as const;

const pillTrigger =
  "h-8 gap-1 rounded-full border-0 bg-secondary/60 px-3 text-[0.8rem] text-secondary-foreground shadow-none hover:bg-secondary data-[state=open]:bg-accent data-[state=open]:text-accent-foreground dark:bg-input/40 dark:hover:bg-input/70";
const pillTriggerActive =
  "bg-accent text-accent-foreground ring-1 ring-primary/20 hover:bg-accent dark:bg-accent dark:hover:bg-accent";
const compactControl =
  "size-11 shrink-0 justify-center gap-0 rounded-full border-0 bg-secondary/60 p-0 text-secondary-foreground shadow-none hover:bg-secondary hover:text-secondary-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground dark:bg-input/40 dark:hover:bg-input/70 data-[size=default]:h-11";
const compactControlActive =
  "bg-accent text-accent-foreground ring-1 ring-primary/20 hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent dark:bg-accent dark:hover:bg-accent";
const mobileMenu =
  "min-w-56 max-w-[calc(100vw-2rem)] rounded-xl p-1.5";
const mobileMenuItem =
  "min-h-11 rounded-lg py-2.5 pr-8 pl-3 text-sm";

type MobileControl = "search" | "sort" | "genre" | "language" | "available" | "view";

/** URL filter updates plus smart search, shared by the toolbar and the empty-state button. */
function useCatalogueSmart(genres: string[]) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const i18n = useI18n();
  const { t } = i18n;
  const [navPending, startTransition] = useTransition();
  const [aiPending, startAi] = useTransition();
  const pending = navPending || aiPending;

  const update = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "" || v === "all") next.delete(k);
        else next.set(k, v);
      }
      startTransition(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
    },
    [params, pathname, router],
  );

  /** Smart search: the visitor's browser asks the free AI to turn the request into filters. */
  const runSmart = useCallback(
    (text: string) => {
      const query = text.trim();
      if (!query) return;
      startAi(async () => {
        try {
          const plan = await interpretSearch(query, genres, i18n.locale);
          update({
            ai: "1",
            q: query,
            field: null,
            why: plan.explanation || t("catalogue.smartFound"),
            kw: plan.keywords,
            genre: plan.genre,
            from: plan.yearFrom ? String(plan.yearFrom) : null,
            to: plan.yearTo ? String(plan.yearTo) : null,
            available: plan.availableOnly ? "1" : null,
            sort: plan.sort === "relevance" ? null : plan.sort,
          });
        } catch (err) {
          toast.error(aiErrorMessage(i18n, err, "catalogue.smartFailed"), { description: t("catalogue.smartFallback") });
          update({ ai: "1", q: query, ...AI_PARAMS, why: t("catalogue.keywordResults") });
        }
      });
    },
    [genres, i18n, t, update],
  );

  return { update, runSmart, aiPending, pending };
}

export function CatalogToolbar({ genres, aiAvailable }: { genres: string[]; aiAvailable: boolean }) {
  const { t } = useI18n();
  const params = useSearchParams();
  const { update, runSmart, aiPending, pending } = useCatalogueSmart(genres);
  const [q, setQ] = useState(params.get("q") ?? "");
  const [scanOpen, setScanOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const ai = params.get("ai") === "1";
  const first = useRef(true);
  const autoRan = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const sortButton = useRef<HTMLButtonElement>(null);
  const [busyControl, setBusyControl] = useState<MobileControl | null>(null);
  const busyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevPending = useRef(false);
  const paramsKey = params.toString();
  const lastParamsKey = useRef(paramsKey);

  useEffect(() => {
    if (lastParamsKey.current !== paramsKey) {
      lastParamsKey.current = paramsKey;
      setBusyControl(null);
    }
  }, [paramsKey]);

  useEffect(() => {
    if (prevPending.current && !pending) setBusyControl(null);
    prevPending.current = pending;
  }, [pending]);

  useEffect(() => {
    return () => {
      if (busyTimer.current) clearTimeout(busyTimer.current);
    };
  }, []);

  const runControl = (control: MobileControl, action: () => void) => {
    setBusyControl(control);
    if (busyTimer.current) clearTimeout(busyTimer.current);
    busyTimer.current = setTimeout(() => setBusyControl(null), 8000);
    action();
  };

  // Links like /books?ai=1&q=… (from the Ctrl+K menu) arrive without an interpretation yet.
  useEffect(() => {
    if (!autoRan.current && ai && q && !params.get("why") && aiAvailable) {
      autoRan.current = true;
      runSmart(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Instant keyword search (debounced). Smart search waits for Enter, since it calls the AI.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (ai) return;
    const t = setTimeout(() => update({ q }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const genre = params.get("genre");
  const language = params.get("language");
  const available = params.get("available") === "1";
  const sort = params.get("sort") ?? "relevance";
  const isTable = params.get("view") === "table";
  const languageLabel = LANGUAGES.find(([value]) => value === language)?.[1];

  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  const toggleSearch = () => {
    setSearchOpen((open) => !open);
    setSortOpen(false);
  };
  const toggleSort = () => {
    setSortOpen((open) => !open);
    setSearchOpen(false);
  };

  type FilterChip = { key: string; label: string; reset: Record<string, null> };
  const chips: FilterChip[] = [];
  if (!ai) {
    if (genre) chips.push({ key: "genre", label: t("catalogue.chipGenre", { genre }), reset: { genre: null } });
    if (languageLabel) chips.push({ key: "language", label: t("catalogue.chipLanguage", { language: t(languageLabel) }), reset: { language: null } });
    if (available) chips.push({ key: "available", label: t("catalogue.availableNow"), reset: { available: null } });
  }

  return (
    <div className="space-y-3">
      <div className={cn("rounded-2xl border bg-card p-2 shadow-soft transition-colors", ai && "border-primary/30")}>
        <div className="grid grid-cols-6 place-items-center md:hidden">
          <Button
            ref={searchButton}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("catalogue.searchLabel")}
            aria-expanded={searchOpen}
            aria-controls="catalogue-search"
            aria-busy={busyControl === "search"}
            className={cn(compactControl, (q || ai) && compactControlActive)}
            onClick={toggleSearch}
          >
            {busyControl === "search" ? <Loader2 className="size-5 animate-spin" /> : <Search className="size-5" />}
          </Button>
          <Button
            ref={sortButton}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("catalogue.sortBy")}
            aria-expanded={sortOpen}
            aria-controls={sortOpen ? "catalogue-sort" : undefined}
            aria-busy={busyControl === "sort"}
            className={cn(compactControl, params.get("sort") && compactControlActive)}
            onClick={toggleSort}
          >
            {busyControl === "sort" ? <Loader2 className="size-5 animate-spin" /> : <ArrowUpDown className="size-5" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={genre ? `${t("bookFields.genre")}: ${genre}` : t("bookFields.genre")}
                aria-busy={busyControl === "genre"}
                className={cn(compactControl, genre && compactControlActive)}
              >
                {busyControl === "genre" ? <Loader2 className="size-5 animate-spin" /> : <Tags className="size-5" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" sideOffset={6} className={mobileMenu}>
              <DropdownMenuRadioGroup
                value={genre ?? "all"}
                onValueChange={(v) => {
                  if (v === (genre ?? "all")) return;
                  runControl("genre", () => update({ genre: v }));
                }}
              >
                <DropdownMenuRadioItem value="all" className={mobileMenuItem}>
                  {t("catalogue.allGenres")}
                </DropdownMenuRadioItem>
                {genres.map((g) => (
                  <DropdownMenuRadioItem key={g} value={g} className={mobileMenuItem}>
                    {g}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={languageLabel ? `${t("bookFields.language")}: ${t(languageLabel)}` : t("bookFields.language")}
                aria-busy={busyControl === "language"}
                className={cn(compactControl, language && compactControlActive)}
              >
                {busyControl === "language" ? <Loader2 className="size-5 animate-spin" /> : <Languages className="size-5" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" sideOffset={6} className={mobileMenu}>
              <DropdownMenuRadioGroup
                value={language ?? "all"}
                onValueChange={(v) => {
                  if (v === (language ?? "all")) return;
                  runControl("language", () => update({ language: v }));
                }}
              >
                <DropdownMenuRadioItem value="all" className={mobileMenuItem}>
                  {t("catalogue.allLanguages")}
                </DropdownMenuRadioItem>
                {LANGUAGES.map(([v, l]) => (
                  <DropdownMenuRadioItem key={v} value={v} className={mobileMenuItem}>
                    {t(l)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("catalogue.availableNow")}
            aria-pressed={available}
            aria-busy={busyControl === "available"}
            className={cn(compactControl, available && compactControlActive)}
            onClick={() => runControl("available", () => update({ available: available ? null : "1" }))}
          >
            {busyControl === "available" ? <Loader2 className="size-5 animate-spin" /> : <BookCheck className="size-5" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={isTable ? t("catalogue.gridView") : t("catalogue.tableView")}
            aria-busy={busyControl === "view"}
            className={compactControl}
            onClick={() => runControl("view", () => update({ view: isTable ? null : "table" }))}
          >
            {busyControl === "view" ? (
              <Loader2 className="size-5 animate-spin" />
            ) : isTable ? (
              <LayoutGrid className="size-5" />
            ) : (
              <List className="size-5" />
            )}
          </Button>
        </div>
        <form
          id="catalogue-search"
          className={cn(
            "flex-col gap-2 sm:flex-row",
            searchOpen
              ? "mt-2 flex animate-in fade-in-0 slide-in-from-top-1 duration-150 motion-reduce:animate-none md:mt-0 md:animate-none"
              : "hidden md:flex",
          )}
          onKeyDown={(e) => {
            if (e.key === "Escape" && searchOpen) {
              e.stopPropagation();
              setSearchOpen(false);
              searchButton.current?.focus({ preventScroll: true });
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            if (ai) {
              if (q.trim()) runControl("search", () => runSmart(q));
            } else if (q !== (params.get("q") ?? "")) {
              runControl("search", () => update({ q }));
            } else {
              update({ q });
            }
          }}
        >
          <div
            className={cn(
              "flex h-11 flex-1 items-center gap-1 rounded-xl border border-input/90 bg-background pl-3 transition-[border-color,box-shadow,background-color] focus-within:border-primary/50 focus-within:ring-4 focus-within:ring-primary/10",
              ai && "border-primary/40 bg-accent/40",
            )}
          >
            {pending ? (
              <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
            ) : ai ? (
              <Sparkles className="size-4 shrink-0 text-primary" />
            ) : (
              <Search className="size-4 shrink-0 text-muted-foreground" />
            )}
            <Input
              ref={searchInput}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={ai ? t("catalogue.smartPlaceholder") : t("catalogue.placeholder")}
              className="h-10 min-w-0 flex-1 border-0 bg-transparent px-1.5 text-[0.95rem] shadow-none focus-visible:ring-0 dark:bg-transparent"
              aria-label={t("catalogue.searchLabel")}
            />
            {q && (
              <button
                type="button"
                aria-label={t("catalogue.clear")}
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setQ("");
                  update({ q: null });
                }}
              >
                <X className="size-4" />
              </button>
            )}
            {!ai && (
              <Select value={params.get("field") ?? "all"} onValueChange={(v) => update({ field: v })}>
                <SelectTrigger
                  className="mr-1.5 h-7 w-auto max-w-[8.5rem] gap-1 rounded-full border-0 bg-secondary/60 px-2.5 text-xs text-secondary-foreground shadow-none hover:bg-secondary data-[state=open]:bg-accent data-[state=open]:text-accent-foreground dark:bg-input/40 dark:hover:bg-input/70 [&_svg]:size-3.5"
                  aria-label={t("catalogue.fieldLabel")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIELDS.map(([v, l]) => (
                    <SelectItem key={v} value={v}>
                      {t(l)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="mr-1.5 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={t("catalogue.scan")}
                  onClick={() => setScanOpen(true)}
                >
                  <ScanBarcode />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("catalogue.scanTip")}</TooltipContent>
            </Tooltip>
          </div>
          <div className="flex gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant={ai ? "default" : "outline"}
                  className="h-11 flex-1 rounded-xl px-4 sm:flex-none"
                  disabled={!aiAvailable}
                  onClick={() => {
                    if (ai) runControl("search", () => update({ ai: null, ...AI_PARAMS, genre: null, available: null, sort: null }));
                    else runControl("search", () => update({ ai: "1" }));
                  }}
                >
                  <Sparkles className={cn(!ai && "text-primary")} /> {t("catalogue.smartSearch")}
                </Button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                {aiAvailable ? t("catalogue.smartTip") : t("ai.errors.off")}
              </TooltipContent>
            </Tooltip>
            {ai && (
              <Button type="submit" className="h-11 flex-1 rounded-xl px-4 sm:flex-none" disabled={pending}>
                {t("command.search")}
              </Button>
            )}
          </div>
        </form>

        {sortOpen && (
          <div
            id="catalogue-sort"
            role="group"
            aria-label={t("catalogue.sortBy")}
            className="mt-2 grid gap-1 rounded-xl border border-border/70 bg-secondary/40 p-1.5 animate-in fade-in-0 slide-in-from-top-1 duration-150 motion-reduce:animate-none md:hidden"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSortOpen(false);
                sortButton.current?.focus({ preventScroll: true });
              }
            }}
          >
            {SORT_LABELS.map(([value, label]) => {
              const active = sort === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  className={cn(
                    "flex h-11 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active ? "bg-card font-medium text-primary shadow-soft" : "text-secondary-foreground hover:bg-background/70",
                  )}
                  onClick={() => {
                    if (value !== sort) runControl("sort", () => update({ sort: value === "relevance" ? null : value }));
                    setSortOpen(false);
                    sortButton.current?.focus({ preventScroll: true });
                  }}
                >
                  {t(label)}
                  {active && <Check className="size-4 shrink-0" />}
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-2 hidden flex-wrap items-center gap-2 border-t border-border/70 px-0.5 pt-2.5 md:flex">
          <Select value={genre ?? "all"} onValueChange={(v) => update({ genre: v })}>
            <SelectTrigger className={cn(pillTrigger, "max-w-[11rem]", genre && pillTriggerActive)} aria-label={t("bookFields.genre")}>
              <SelectValue placeholder={t("catalogue.allGenres")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("catalogue.allGenres")}</SelectItem>
              {genres.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={language ?? "all"} onValueChange={(v) => update({ language: v })}>
            <SelectTrigger className={cn(pillTrigger, "max-w-[10rem]", language && pillTriggerActive)} aria-label={t("bookFields.language")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("catalogue.allLanguages")}</SelectItem>
              {LANGUAGES.map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {t(l)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(v) => update({ sort: v === "relevance" ? null : v })}>
            <SelectTrigger className={cn(pillTrigger, "max-w-[11rem]", params.get("sort") && pillTriggerActive)} aria-label={t("catalogue.sortBy")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_LABELS.map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {t(l)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div
            className={cn(
              "flex h-8 items-center gap-2 rounded-full bg-secondary/50 pr-3 pl-2.5 transition-colors",
              available && "bg-accent text-accent-foreground",
            )}
          >
            <Switch id="available" checked={available} onCheckedChange={(c) => update({ available: c ? "1" : null })} />
            <Label htmlFor="available" className="cursor-pointer text-[0.8rem] font-normal">
              {t("catalogue.availableNow")}
            </Label>
          </div>
          <ToggleGroup
            type="single"
            size="sm"
            className="ml-auto gap-0.5 rounded-full border border-border/70 bg-secondary/50 p-0.5"
            value={params.get("view") ?? "grid"}
            onValueChange={(v) => v && update({ view: v === "grid" ? null : v })}
          >
            <ToggleGroupItem
              value="grid"
              aria-label={t("catalogue.gridView")}
              className="size-7 min-w-7 rounded-full p-0 hover:bg-background/70 data-[state=on]:bg-card data-[state=on]:text-primary data-[state=on]:shadow-soft"
            >
              <LayoutGrid />
            </ToggleGroupItem>
            <ToggleGroupItem
              value="table"
              aria-label={t("catalogue.tableView")}
              className="size-7 min-w-7 rounded-full p-0 hover:bg-background/70 data-[state=on]:bg-card data-[state=on]:text-primary data-[state=on]:shadow-soft"
            >
              <List />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {aiPending && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-3.5 animate-spin" /> {t("catalogue.smartPending")}
        </p>
      )}

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-0.5 rounded-full border border-primary/15 bg-accent/70 py-1 pr-1 pl-3 text-xs font-medium text-accent-foreground"
            >
              {chip.label}
              <button
                type="button"
                aria-label={t("catalogue.removeFilter", { filter: chip.label })}
                className="flex size-5 items-center justify-center rounded-full transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => update(chip.reset)}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="ml-1 text-xs font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => update({ genre: null, language: null, available: null, field: null })}
          >
            {t("catalogue.clearFilters")}
          </button>
        </div>
      )}

      <BarcodeScannerDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onDetected={(code) => {
          setScanOpen(false);
          setQ(code);
          update({ q: code, field: "isbn", ai: null });
        }}
      />
    </div>
  );
}

/** Empty-state shortcut: retry a keyword query as a smart search from the browser. */
export function TrySmartSearch({ query, genres }: { query: string; genres: string[] }) {
  const { t } = useI18n();
  const { runSmart, aiPending } = useCatalogueSmart(genres);
  return (
    <Button type="button" size="sm" className="mt-3" disabled={aiPending} onClick={() => runSmart(query)}>
      {aiPending ? <Loader2 className="animate-spin" /> : <Sparkles />} {t("catalogue.smartSearch")}
    </Button>
  );
}
