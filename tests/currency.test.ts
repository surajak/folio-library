import { describe, expect, it } from "vitest";
import { librarySettingsInput } from "@/lib/validation";
import { formatMoney } from "@/lib/money";

/** A complete, valid settings payload in rupees; the validator stores paise. */
const base = {
  name: "Main Library",
  loanDays: 14,
  maxLoans: 5,
  maxRenewals: 2,
  holdPickupDays: 3,
  finePerDay: 25,
  fineGraceDays: 0,
  maxFine: 1000,
  lostItemFee: 2000,
  blockAt: 500,
  currency: "INR",
};

describe("INR-only currency", () => {
  it("accepts INR", () => {
    expect(librarySettingsInput.parse(base).currency).toBe("INR");
  });

  it("rejects every removed currency code", () => {
    for (const currency of ["USD", "CAD", "EUR", "GBP", "inr", ""]) {
      expect(() => librarySettingsInput.parse({ ...base, currency })).toThrow();
    }
  });

  it("accepts whole rupees, stores paise, and rejects fractional rupees", () => {
    expect(librarySettingsInput.parse(base).finePerDay).toBe(2500);
    expect(librarySettingsInput.parse({ ...base, lostItemFee: 2000 }).lostItemFee).toBe(200000);
    for (const fractional of [25.5, 0.25, 24.999, 100.01]) {
      expect(() => librarySettingsInput.parse({ ...base, finePerDay: fractional })).toThrow();
      expect(() => librarySettingsInput.parse({ ...base, lostItemFee: fractional })).toThrow();
    }
  });

  it("formats the approved policy amounts with Indian grouping and the rupee symbol", () => {
    expect(formatMoney(2500)).toBe("₹25.00");
    expect(formatMoney(100000)).toBe("₹1,000.00");
    expect(formatMoney(200000)).toBe("₹2,000.00");
    expect(formatMoney(50000)).toBe("₹500.00");
  });
});
