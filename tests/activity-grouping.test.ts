import { describe, expect, it } from "vitest";
import { translatorFor } from "@/i18n";
import { groupActivityByLocalDay, type ActivityItem } from "@/app/(app)/activity/group-activity";

function item(id: string, date: Date): ActivityItem {
  return { id, action: "loan.borrow", bookId: null, message: id, i18n: null, createdAt: date.toISOString() };
}

describe("groupActivityByLocalDay", () => {
  it("groups by local calendar day and labels today, yesterday and older years", () => {
    const now = new Date(2027, 0, 2, 10, 0);
    const items = [
      item("a", new Date(2027, 0, 2, 9, 30)),
      item("b", new Date(2027, 0, 2, 0, 5)),
      item("c", new Date(2027, 0, 1, 23, 55)),
      item("d", new Date(2026, 11, 31, 12, 0)),
    ];

    const groups = groupActivityByLocalDay(items, translatorFor("en"), now);

    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
      ["Thursday, Dec 31, 2026", ["d"]],
    ]);
  });
});
