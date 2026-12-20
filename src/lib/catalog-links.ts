export function catalogFilterHref(filter: "genre" | "q", value: string) {
  const params = new URLSearchParams({ [filter]: value });
  return `/catalog?${params}`;
}
