import { describe, expect, it } from "vitest";
import { scannedBarcode } from "@/components/barcode-scanner";

describe("scannedBarcode", () => {
  it("normalises ISBN scans and rejects non-ISBN codes from the camera", () => {
    expect(scannedBarcode("978-0-441-01359-8", "isbn")).toBe("9780441013598");
    expect(scannedBarcode("0-441-01359-8", "isbn")).toBe("0441013598");
    expect(scannedBarcode("Dune", "isbn")).toBeNull();
  });

  it("keeps copy barcode hyphens and accepts non-ISBN codes", () => {
    expect(scannedBarcode(" cen-00042 ", "copy")).toBe("CEN-00042");
    expect(scannedBarcode("CEN-00042", "isbn")).toBeNull();
    expect(scannedBarcode("   ", "copy")).toBeNull();
  });

  it("allows manual ISBN entry without camera validation", () => {
    expect(scannedBarcode(" 978 0441013598 ", "isbn", false)).toBe("9780441013598");
  });
});
