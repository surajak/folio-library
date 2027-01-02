import type { Translator } from "@/i18n";
import type { StoredText } from "@/i18n/stored";

export type ActivityItem = {
  id: string;
  action: string;
  bookId: string | null;
  message: string;
  i18n: StoredText | null;
  createdAt: string;
};

export type ActivityGroup = {
  key: string;
  label: string;
  items: ActivityItem[];
};

function dayKey(d: Date) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Groups rows by calendar day in the runtime's local timezone. */
export function groupActivityByLocalDay(items: ActivityItem[], t: Translator, now = new Date()): ActivityGroup[] {
  const todayKey = dayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = dayKey(yesterday);

  const groups: ActivityGroup[] = [];
  const byKey = new Map<string, ActivityGroup>();
  for (const item of items) {
    const created = new Date(item.createdAt);
    const key = dayKey(created);
    let group = byKey.get(key);
    if (!group) {
      const label =
        key === todayKey
          ? t.t("activityPage.today")
          : key === yesterdayKey
            ? t.t("activityPage.yesterday")
            : created.getFullYear() === now.getFullYear()
              ? t.date(created, "weekday")
              : `${t.date(created, "weekday")}, ${created.getFullYear()}`;
      group = { key, label, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}
