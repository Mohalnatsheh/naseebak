import { describe, it, expect } from "vitest";
import { faqsFor } from "@/app/(ar)/faq/faq-data";
import { INTEREST_REFUND_LINE, NO_INTEREST_REFUND_LINE, termsSectionsFor } from "@/app/(ar)/terms/terms-view";

const COUNTRIES = ["JO", "SA", "LB"] as const;

describe("«مهتم» refund copy follows interest_refund_enabled", () => {
  it("FAQ: the refund sentence is replaced only while refunds are off", () => {
    for (const c of COUNTRIES) {
      const on = JSON.stringify(faqsFor(true, true, true, c));
      const off = JSON.stringify(faqsFor(true, true, true, c, null, false, true));
      expect(on).toMatch(/يعود الرصيد|الرصيد بيرجع/);
      expect(off).not.toMatch(/يعود الرصيد إذا انتهت|الرصيد بيرجع إذا/);
      expect(off).toMatch(/لا يُسترد رصيد «مهتم»|ما بيرجع بأي حال/);
    }
  });

  it("FAQ: without credit on interest the switch changes nothing", () => {
    expect(JSON.stringify(faqsFor(true, true, false, "JO", null, false, true))).toBe(JSON.stringify(faqsFor(true, true, false, "JO")));
  });

  it("terms: every country swaps the refund line while refunds are off", () => {
    for (const c of COUNTRIES) {
      const on = JSON.stringify(termsSectionsFor(c, true));
      const off = JSON.stringify(termsSectionsFor(c, true, false, false, true));
      expect(on).toContain(INTEREST_REFUND_LINE);
      expect(off).not.toContain(INTEREST_REFUND_LINE);
      expect(off).toContain(NO_INTEREST_REFUND_LINE);
    }
    expect(JSON.stringify(termsSectionsFor("JO", false, false, false, true))).toBe(JSON.stringify(termsSectionsFor("JO", false)));
  });
});
