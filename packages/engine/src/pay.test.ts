import { describe, expect, it } from "vitest";
import { PAY_CURRENCY, PAY_NUMBER, PAY_PERIOD, payIn } from "./pay.ts";

/** What an employer typed, and the pay in it. */
const LINES: [said: string, found: string][] = [
  // One amount.
  ["£24,000 - £27,000 per annum DOE", "£24,000 - £27,000 per annum"], ["£12.50 per hour plus tips", "£12.50 per hour"], ["€3.200 brutto/Monat", "€3.200 brutto/Monat"], ["₹4,00,000 a year", "₹4,00,000 a year"],
  ["Up to £30k, bonus £2,000", "£30k"], ["28,000 a year", "28,000 a year"], ["45 000 € par an", "45 000 € par an"], ["$22/hr", "$22/hr"], ["$31.75 an hour, paid weekly", "$31.75 an hour"], ["£30,000+", "£30,000"],
  ["c. £41,500 pa", "£41,500 pa"], ["Salary: £26,250pa pro rata", "£26,250pa"], ["£11.90ph", "£11.90ph"], ["AU$78,000 plus super", "AU$78,000"], ["$95,000 USD per year", "$95,000 USD per year"], ["CHF 6'200 pro Monat x 13", "CHF 6'200 pro Monat"],
  ["1 950 € net par mois", "1 950 € net par mois"], ["24 000 EUR brut annuel", "24 000 EUR brut annuel"], ["14,50 €/Std.", "14,50 €/Std"], ["2.850,00 € monatlich", "2.850,00 € monatlich"], ["KSh 65,000 per month", "KSh 65,000 per month"],
  ["Rs. 18,000/month + food", "Rs. 18,000/month"], ["6 500 zł brutto", "6 500 zł brutto"], ["1.400 euros al mes", "1.400 euros al mes"], ["15 pounds an hour", "15 pounds an hour"], ["€2.400,- per maand", "€2.400,- per maand"], ["£24,000 gross per annum", "£24,000 gross per annum"],
  // Periods in short and in other languages.
  ["£480 pw", "£480 pw"], ["£2,150 pcm", "£2,150 pcm"], ["2,000 PM", "2,000 PM"], ["32 000 kr/mån", "32 000 kr/mån"], ["€2.900 per maand", "€2.900 per maand"], ["€16,25 per uur", "€16,25 per uur"], ["R25,000", "R25,000"], ["R18 500 p/m", "R18 500 p/m"], ["£110 p/d", "£110 p/d"],
  ["220 kr i timen", "220 kr i timen"], ["550 000 kr per år", "550 000 kr per år"], ["R$ 4.500 por mês", "R$ 4.500 por mês"], ["1.600 € al mese", "1.600 € al mese"],
  // Ranges, with the currency said once.
  ["£24-27k", "£24-27k"], ["£24-27k DOE", "£24-27k"], ["₹4-6 LPA", "₹4-6 LPA"], ["$20-25", "$20-25"], ["€3000-3500 brutto", "€3000-3500 brutto"], ["$18 – 23 an hour", "$18 – 23 an hour"], ["USD 80-100K/year", "USD 80-100K/year"], ["2.500-2.900 €", "2.500-2.900 €"],
  ["€45K to €55K", "€45K to €55K"], ["30 000 à 34 000 € par an", "30 000 à 34 000 € par an"], ["5-7 lakhs per annum", "5-7 lakhs per annum"], ["8-12 LPA", "8-12 LPA"], ["25k - 28k GBP", "25k - 28k GBP"], ["13,50-15 Euro pro Stunde", "13,50-15 Euro pro Stunde"],
  ["£24,000 up to £29,000", "£24,000 up to £29,000"], ["between £24,000 and £27,000 a year", "£24,000 to £27,000 a year"], ["34 500 – 38 000 kr/mån", "34 500 – 38 000 kr/mån"],
  // Amounts that aren't the pay stand beside it.
  ["£500 bonus, then £24,000 a year", "£24,000 a year"], ["OTE £60,000 (basic £30,000)", "£30,000"], ["£28,000 basic, £45,000 OTE", "£28,000"], ["£1,000 welcome bonus. £13.10 per hour", "£13.10 per hour"], ["$1,500 sign-on bonus, $27/hour", "$27/hour"],
  ["Training budget £800, £33,000", "£33,000"], ["£35,000 + £5,000 car allowance", "£35,000"], ["40 hours a week at £12.60 p/h", "£12.60 p/h"], ["Band 5 £29,970 to £36,483 a year", "£29,970 to £36,483 a year"], ["Grade 6, 37 hours, £31,067", "£31,067"], ["OTE £50k", "£50k"],
  ["Hourly rate: £14", "£14 per hour"], ["Monthly salary €2.700", "€2.700 per month"],
  ["£400-£450 per week self employed", "£400-£450 per week"], ["Minimum £25k basic OTE £45k uncapped", "£25k"], ["$110,000 base + 20% bonus", "$110,000"], ["£35-40,000", "£35-40,000"], ["kr. 210,- per time", "kr. 210,- per time"], ["£13/hr + £1 night premium", "£13/hr"], ["£2 per hour night premium, £13 per hour", "£13 per hour"], ["£1.50 an hour weekend supplement, £12.80 an hour", "£12.80 an hour"], ["London weighting £3,000, £31,000 a year", "£31,000 a year"],
  // Nothing to read.
  ["£250 joining bonus, competitive salary", ""], ["Bonus of up to $2,000", ""], ["", ""], ["Competitive", ""], ["call 0113 496 0000", ""], ["40 hours per week", ""], ["37.5 per week", ""], ["Grade 7", ""], ["Employee of the year 2025", ""], ["Shifts 6-2 and 2-10", ""], ["National minimum wage", ""], ["401(k) and 15 days off", ""], ["Start at 5 pm", ""],
];

describe("payIn", () => {
  it("covers lines nobody picked for it", () => { expect(LINES.length).toBeGreaterThanOrEqual(80); });
  for (const [said, found] of LINES) it(said || "nothing", () => { expect(payIn(said)).toBe(found); });
  it("is quick on a hostile text", () => {
    const at = performance.now();
    for (const t of ["1,000".repeat(4000), "£".repeat(20_000), "£1 - ".repeat(4000), " ".repeat(20_000), "1".repeat(20_000), "1 000 ".repeat(4000), "bonus of ".repeat(4000)]) payIn(t);
    expect(performance.now() - at).toBeLessThan(500);
  });
  it("lends its patterns to other checks", () => {
    const money = new RegExp(`(?:${PAY_CURRENCY}) ?(?:${PAY_NUMBER})|(?:${PAY_NUMBER}) ?(?:${PAY_CURRENCY})`, "iu"), period = new RegExp(PAY_PERIOD, "iu");
    for (const t of ["£5", "20 dollars", "20 euros", "15 pounds", "1.200,-", "R25,000", "USD 40", "300 kr"]) expect(money.test(t), t).toBe(true);
    for (const t of ["20 people", "2025", "poundstretcher 5"]) expect(money.test(t), t).toBe(false);
    for (const t of [" an hour", " pcm", "/mån", " per uur", " p/h"]) expect(period.test(t), t).toBe(true);
  });
});
