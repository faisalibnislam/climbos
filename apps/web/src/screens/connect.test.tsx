// The Allow page: what it says a chat app or another website gets, and who can press Allow.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/connect" }));
const { Connect, ConnectAudits } = await import("./connect"), { DOLLAR } = await import("@/lib/format");
const ask = { app: "Airly", client: "c", redirect: "https://airly.io/done", challenge: "x", state: "s", issuer: "https://climbos.app" };
const me = { stage: "full", email: "ann@airly.io", twoFactor: false, hasPassword: true, team: "t2", teams: [] } as never;
const said = (el: React.ReactNode) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "’").replace(/\s+/g, " ");
const team = (more: object = {}) => ({ id: "t1", name: "Climb", role: "owner", before: false, limit: 50 * DOLLAR, start: "confirm", ...more }) as never;
const off = (el: React.ReactNode) => /<button[^>]*disabled=""[^>]*>(?:<[^>]+>)*Allow/.test(renderToStaticMarkup(el));

describe("audit requests", () => {
  const page = (...teams: never[]) => <ConnectAudits {...ask} me={me} teams={teams} />;
  test("says what it is, what it costs at most, how an audit starts and where to change it", () => {
    const out = said(page(team()));
    for (const x of ["Connect Airly?", "airly.io", "Hand in audit requests", "this team’s credits", "up to 5,000 credits a month", "pressing a link in an email", "Audit requests, Connections", "can’t see or start your other tests", "Allow"]) expect(out).toContain(x);
    expect(out).not.toMatch(/Read your tests|was connected to this team before|—/);
    expect(off(page(team()))).toBe(false);
  });
  test("connecting again, it says what really counts", () => {
    const out = said(page(team({ before: true, limit: 9 * DOLLAR, start: "approve" })));
    for (const x of ["up to 900 credits a month", "someone in your team says yes", "was connected to this team before"]) expect(out).toContain(x);
    expect(out).not.toContain("pressing a link");
  });
  test("someone who runs no team can't allow it, and reads why", () => {
    expect(said(page())).toContain("Only an owner or admin can allow that");
    expect(off(page())).toBe(true);
  });
});
test("a chat app's page is as it was", () => {
  const out = said(<Connect {...ask} app="Claude" scopes={["runs:read", "runs:write"]} teams={[team()]} team={"t1" as never} email="ann@airly.io" />);
  for (const x of ["Connect Claude?", "Read your tests, reviews and reports", "Start, change and delete tests and reviews", "You can disconnect it in Settings."]) expect(out).toContain(x);
  expect(out).not.toMatch(/audit/i);
});
