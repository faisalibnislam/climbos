// The whole New test page: what it says beside Start, and when a search ad's landing page is tested. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: Object.fromEntries(["visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
const at = vi.hoisted(() => ({ mac: false, info: null as unknown, error: null as string | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }) }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()),
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "teams.get": TEAM, "credits.balance": { balance: 5_000_000 } } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: false, error: at.error, setError: () => {}, act: async () => true }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
const { blank, draft } = await import("./app"), { pickType } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { AdForm } = await import("./new-test-ad"), { adShare } = await import("@/lib/ad-limits");

const page = () => renderToStaticMarkup(<NewTest />);
/** What stands under the header where the Start button is in it, below 1280 px. */
const narrow = (out: string) => out.match(/<div class="[^"]*xl:hidden[^"]*">(.*?)<\/div>/)?.[1] ?? "";
const AD = { type: "searchAd" as const, title: "emergency plumber", text: "", files: [], fields: { headlines: "One\nTwo\nThree", descriptions: "One\nTwo", finalUrl: "larkfield.example" } };
const landingSwitch = (out: string) => out.match(/<[^>]*aria-label="Then test the landing page"[^>]*>/)![0];
beforeEach(() => { Object.assign(at, { mac: false, info: null, error: null }); draft.now = blank(); });

describe("why Start is grey", () => {
  test("is said under the header too, for every type of test", () => {
    expect(narrow(page())).toContain("Type the website’s address.");
    draft.now = pickType(blank(), "newsletter");
    expect(narrow(page())).toContain("Add the subject line.");
    draft.now = pickType(blank(), "searchAd");
    expect(narrow(page())).toContain("Type the search term.");
  });
  test("isn't said when Start works, or when a start was refused", () => {
    draft.now = { ...blank(), address: "https://shop.com" };
    expect(narrow(page())).toBe("");
    draft.now = blank(); at.error = "This team has no credit.";
    expect(page()).toContain("This team has no credit.");
    expect(narrow(page())).not.toContain("Type the website’s address.");
  });
});

describe("a search ad's landing page", () => {
  const ad = (more: object = {}) => ({ ...pickType(blank(), "searchAd"), address: "larkfield.example", subject: AD, landing: true, ...more });
  test("is tested and costed on climbOS servers", () => {
    draft.now = ad();
    const out = page();
    expect(landingSwitch(out)).toContain('aria-checked="true"');
    expect(out).toContain("Start both tests");
    expect(out).toContain("Estimate for both");
  });
  test("shows what each side may spend as the server works it out: the results page comes off first", () => {
    draft.now = ad({ limit: 5 });
    const { each } = adShare(TEAM as never, 5, 2);
    expect(each).toBeLessThan(2.5);
    expect(page()).toContain(`For the ad and its landing page together: $${each.toFixed(2)} each`);
  });
  test("with a chat app chosen, names the option that leads back: climbOS", () => {
    const form = (chat: boolean) => renderToStaticMarkup(<AdForm d={ad() as never} set={() => {}} here chat={chat} landing={false} />);
    expect(form(true)).toContain("To test the landing page too, choose climbOS under When and where.");
    expect(form(false)).toContain("To test the landing page too, choose climbOS servers under When and where.");
  });
  test("shows off, and says where to go, with This Mac chosen, whatever the groups", () => {
    Object.assign(at, { mac: true, info: { ads: true } });
    for (const sets of [["built-in"], ["built-in", "us-shoppers"]]) {
      draft.now = ad({ place: "mac", set: "built-in", sets });
      const out = page();
      expect(landingSwitch(out)).toContain('aria-checked="false"');
      expect(out).not.toContain("Estimate for both");
      expect(out).toContain("climbOS servers");
      expect(out).toContain(sets.length > 1 ? "Turn this on to use climbOS servers and one group." : "To test the landing page too, choose climbOS servers under When and where.");
    }
  });
});
