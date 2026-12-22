// Settings → Connections: who sees which account, what they can do with it, and what is said when one is connected, ends or is disconnected.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PROBLEMS, READS_WHAT, REMOVE_AT } from "@/lib/connect";

const at = vi.hoisted(() => ({ role: "owner", q: "", mac: false, info: null as unknown, answers: {} as Record<string, unknown>, asked: [] as string[], clicks: new Map<string, () => void>(), call: vi.fn(), askMac: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams(at.q) }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, askMac: at.askMac, useMacSignIns: () => ({ hosts: null, again() {} }) }));
vi.mock("@/lib/call", () => ({
  useData: (fn: string, args: unknown) => { if (args) at.asked.push(fn); const other = args && (args as { team?: string }).team === "t2"; return { data: args ? at.answers[other ? `${fn} t2` : fn] : undefined, error: undefined }; },
  useAct: () => ({ busy: false, error: null, setError() {}, act: async (work: () => Promise<void>) => { await work(); return true; } }), call: at.call, refresh: () => {}, Problem: Error,
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { id: "u1", name: "Ann", email: "ann@larkfield.example", recoveryLeft: 8, staff: false, teams: [{ id: "t1", name: "Ann’s team" }, { id: "t2", name: "Larkfield" }] } }) }));
vi.mock("@/ui/kit", async (original) => {
  const kit = await original<typeof import("@/ui/kit")>();
  return {
    ...kit,
    Button: (p: React.ComponentProps<typeof kit.Button>) => { if (p.onClick && !p.disabled) at.clicks.set((p["aria-label"] ?? [p.children].flat().join("")), p.onClick as never); return <kit.Button {...p} />; },
    // An open dialog is drawn outside the page, so the test's is drawn in it.
    Confirm: ({ open, title, text, actions }: React.ComponentProps<typeof kit.Confirm>) => (open ? <div role="alertdialog"><h2>{title}</h2><p>{text}</p>{actions.map((a) => { at.clicks.set(`dialog ${a.title}`, a.onClick); return <b key={a.title}>{a.title}</b>; })}</div> : null),
  };
});
const { Connections, Disconnect } = await import("./settings-connections"), { Settings } = await import("./settings");

const NONE = { gmail: false, googleAds: false, meta: false, fake: false, canConnect: true }, ALL = { ...NONE, gmail: true, googleAds: true, meta: true };
const row = (o: object = {}) => ({ id: "c1", provider: "gmail", label: "owner@example.test", by: "Ann", mine: false, connectedAt: Date.UTC(2026, 11, 20, 12), canRemove: true, posts: false, shares: [], ...o });
const DAY = 86_400_000, on = (at: number) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" }).format(new Date(at)), T = Date.UTC(2027, 0, 5, 12);
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const draw = (el: React.ReactElement) => { at.clicks.clear(); const html = renderToStaticMarkup(el); expect(html).not.toMatch(/ title="/); return html; };
const page = (on: object, rows: object[] = [], q = "") => { Object.assign(at.answers, { "connections.on": on, "connections.list": rows }); at.q = q; return text(draw(<Connections />)); };
beforeEach(() => { Object.assign(at, { role: "owner", q: "", mac: false, info: null, answers: { "teams.get": { name: "Ann’s team", people: [], invites: [] } } }); at.asked.length = 0; at.call.mockReset(); at.askMac.mockReset().mockResolvedValue(null); vi.stubGlobal("location", { origin: "https://climbos.test", assign: vi.fn() }); });

describe("what is shown", () => {
  test("each account that is on says what is read and what never happens", () => {
    const s = page(ALL);
    for (const p of ["gmail", "googleAds", "meta"] as const) { for (const line of READS_WHAT[p].reads) expect(s).toContain(line); expect(s).toContain(READS_WHAT[p].never); }
    expect(s).toContain("Page posts too");
    expect(s).not.toContain("Pretend accounts");
    expect(s).not.toMatch(/Mac|browser/);
  });
  test("one that is off leaves no trace", () => {
    const s = page({ ...ALL, meta: false });
    expect(s).toContain("Gmail");
    expect(s).not.toMatch(/Meta|Facebook|Page posts/);
  });
  test("with all three off there is nothing, and Settings has no such page", () => {
    expect(page(NONE)).toBe("");
    const s = text(draw(<Settings section="account" />));
    expect(s).not.toMatch(/Accounts|Gmail|Meta/);
    expect(text(draw(<Settings section="accounts" />))).not.toMatch(/Accounts|Gmail|Meta/);
  });
  test("Settings lists the page when one is on, or when one that is off is still connected", () => {
    page({ ...NONE, gmail: true });
    expect(text(draw(<Settings section="account" />))).toContain("Connections");
    page(NONE, [row()]);
    expect(text(draw(<Settings section="accounts" />))).toContain("owner@example.test");
  });
  test("until that is known, a direct visit shows neither the page's name nor another page", () => {
    for (const q of ["", "problem=expired"]) {
      at.answers = { "teams.get": at.answers["teams.get"] }; at.q = q;
      const html = draw(<Settings section="accounts" />), s = text(html);
      expect(s).not.toMatch(/Accounts|Appearance|Gmail/);
      expect(s).toContain("Opening settings");
      expect(html).not.toContain("aria-current");
    }
    // The other pages don't wait for it.
    expect(text(draw(<Settings section="account" />))).toContain("Appearance");
    page(NONE); expect(text(draw(<Settings section="accounts" />))).toContain("Appearance");
    page(NONE, [], "problem=expired"); expect(text(draw(<Settings section="accounts" />))).toContain(PROBLEMS.expired);
  });
  test("a Viewer asks for nothing and sees nothing", () => {
    at.role = "viewer";
    expect(page(ALL, [row()])).toBe("");
    expect(text(draw(<Settings section="accounts" />))).not.toMatch(/Accounts|Gmail/);
    expect(at.asked.filter((f) => f.startsWith("connections."))).toEqual([]);
  });
  test("a Member can't connect, and is told who can", () => {
    at.role = "member";
    const s = page({ ...ALL, canConnect: false }, [row({ provider: "meta", label: "Larkfield", canRemove: false, endsAt: Date.UTC(2027, 1, 14, 12), ended: { at: T, why: "refused" } })]);
    expect(s).toContain("An owner or admin connects accounts.");
    expect([...at.clicks.keys()].filter((k) => /onnect/.test(k))).toEqual([]);
    expect(s).toContain(`Meta ended this connection on ${on(T)}. An owner or admin can connect it again.`);
    expect(s).not.toContain("Page posts too");
  });
  test("pretend accounts are marked on every card", () => {
    expect(page({ ...ALL, fake: true }).match(/Pretend accounts/g)).toHaveLength(3);
  });
  test("one that was switched off can be disconnected, not connected", () => {
    const s = page(NONE, [row({ ended: { at: 1, why: "refused" } })]);
    expect(s).toContain("owner@example.test");
    expect([...at.clicks.keys()]).toEqual(["Disconnect owner@example.test"]);
    expect(s).toContain("Google ended this connection on ");
    expect(s).not.toMatch(/onnect it again|connects accounts/);
  });
});

describe("a connected account", () => {
  test("says who connected it and when, and Meta's says when it ends", () => {
    const s = page(ALL, [row(), row({ id: "c2", provider: "meta", label: "Larkfield", mine: true, endsAt: Date.UTC(2027, 1, 14, 12) })]);
    expect(s).toMatch(/owner@example\.test Connected by Ann, .*2026/);
    expect(s).toMatch(/Larkfield Connected by you, .*2026\. Ends (14 February|February 14)\./);
    // climbOS asks Meta for more time itself first.
    expect(s).not.toContain("to keep it");
    expect([...at.clicks.keys()].filter((k) => k.endsWith("again"))).toEqual([]);
  });
  test("one that ended says why and when, and has its own button", async () => {
    at.call.mockResolvedValue({ url: "https://accounts.google.com/x" });
    expect(page(ALL, [row({ ended: { at: T, why: "refused" } }), row({ id: "c2", label: "ok@example.test" })])).toContain(`Google ended this connection on ${on(T)}. Connect again`);
    expect([...at.clicks.keys()].filter((k) => k.endsWith("again"))).toEqual(["Connect owner@example.test again"]);
    at.clicks.get("Connect owner@example.test again")!();
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith("https://accounts.google.com/x"));
    expect(at.call).toHaveBeenCalledExactlyOnceWith("connections.begin", { team: "t1", provider: "gmail" });
    expect(page(ALL, [row({ provider: "meta", ended: { at: T, why: "expired" } })])).toContain(`Meta’s permission ran out on ${on(T)}. Connect again`);
  });
  test("one about to end has the button too, and only then", () => {
    const soon = Date.now() + 4 * DAY, meta = (endsAt: number) => [row({ provider: "meta", label: "Larkfield", endsAt })];
    expect(page(ALL, meta(soon))).toContain(`Ends ${on(soon)}. Connect it again to keep it. Connect again`);
    expect(at.clicks.has("Connect Larkfield again")).toBe(true);
    page(ALL, meta(Date.now() + 6 * DAY));
    expect(at.clicks.has("Connect Larkfield again")).toBe(false);
    expect(page({ ...ALL, canConnect: false }, meta(soon))).toContain(`Ends ${on(soon)}. An owner or admin can connect it again to keep it.`);
    expect(page({ ...ALL, meta: false }, meta(soon))).not.toContain("again");
  });
  test("with three that work, one that ended can't come back before one goes", () => {
    const rows = [1, 2, 3].map((n) => row({ id: `c${n}`, label: `${n}@example.test` }));
    expect(page(ALL, [...rows, row({ ended: { at: T, why: "refused" } })])).toContain(`Google ended this connection on ${on(T)}. Disconnect another before you connect it again.`);
    expect(at.clicks.has("Connect owner@example.test again")).toBe(false);
  });
  test("the page always says where to remove climbOS at the provider", () => {
    page(ALL, [row()]);
    const html = draw(<Connections />);
    expect(html).toContain(`href="${REMOVE_AT.gmail.url}"`);
    expect(html).toContain(`href="${REMOVE_AT.meta.url}"`);
  });
  test("three that work: a new one needs one gone first, and connecting one of them again is fine", () => {
    const three = [1, 2, 3].map((n) => row({ id: `c${n}`, label: `${n}@example.test` })), said = "3 accounts are connected, which is the most. For a new one, disconnect one first. Connecting one of these again is fine.";
    // Beside Connect, before the accounts.
    expect(page(ALL, three)).toContain(`Test emails from your mailbox ${said} Connect 1@example.test`);
    expect(at.clicks.has("Connect Gmail")).toBe(true);
    expect(page(ALL, [...three.slice(1), row({ id: "c9", ended: { at: 1, why: "expired" } })])).not.toContain("which is the most");
  });
});

describe("connecting", () => {
  test("on the web the browser goes to the provider", async () => {
    at.call.mockResolvedValue({ url: "https://accounts.google.com/x" });
    page(ALL);
    at.clicks.get("Connect Gmail")!();
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith("https://accounts.google.com/x"));
    expect(at.call).toHaveBeenCalledExactlyOnceWith("connections.begin", { team: "t1", provider: "gmail" });
    expect(at.askMac).not.toHaveBeenCalled();
  });
  test("Page posts stay ticked for a team that had them, and connecting again asks for the same", async () => {
    at.call.mockResolvedValue({ url: "https://www.facebook.com/x" });
    const soon = Date.now() + DAY, checked = () => /role="checkbox"[^>]*aria-checked="(\w+)"|aria-checked="(\w+)"[^>]*role="checkbox"/.exec(draw(<Connections />))!.slice(1).find(Boolean), asks = async (name: string) => { at.call.mockClear(); at.clicks.get(name)!(); await vi.waitFor(() => expect(at.call).toHaveBeenCalled()); return at.call.mock.calls[0]![1]; };
    page(ALL, [row({ provider: "meta", label: "With", posts: true, endsAt: soon }), row({ id: "c2", provider: "meta", label: "Without", endsAt: soon })]);
    expect(checked()).toBe("true");
    expect(await asks("Connect Meta")).toEqual({ team: "t1", provider: "meta", posts: true });
    expect(await asks("Connect With again")).toEqual({ team: "t1", provider: "meta", posts: true });
    expect(await asks("Connect Without again")).toEqual({ team: "t1", provider: "meta" });
    page(ALL, [row({ provider: "meta", label: "Without" })]);
    expect(checked()).toBe("false");
    expect(await asks("Connect Meta")).toEqual({ team: "t1", provider: "meta" });
  });
  test("the Mac app opens it in a window of the system", async () => {
    Object.assign(at, { mac: true, info: { version: "9", connect: true } });
    at.call.mockResolvedValue({ url: "https://www.facebook.com/x" });
    expect(page(ALL)).not.toContain("in your browser");
    at.clicks.get("Connect Meta")!();
    await vi.waitFor(() => expect(at.askMac).toHaveBeenCalledWith("connect", { url: "https://www.facebook.com/x" }));
    expect(at.call).toHaveBeenCalledExactlyOnceWith("connections.begin", { team: "t1", provider: "meta", mac: true });
    expect(location.assign).not.toHaveBeenCalled();
  });
  test("while the window is open the Mac app says so, and Connect brings it back", async () => {
    Object.assign(at, { mac: true, info: { version: "9", connect: true } });
    at.call.mockResolvedValue({ url: "https://accounts.google.com/x" });
    page(ALL, [row()]);
    let close!: (to: string | null) => void;
    at.askMac.mockReturnValueOnce(new Promise((d) => { close = d; })).mockRejectedValueOnce(new Error("The window to connect an account is already open."));
    at.clicks.get("Connect Gmail")!();
    await vi.waitFor(() => expect(text(draw(<Connections />))).toContain("Waiting for you in Google’s window…"));
    expect([...at.clicks.keys()].filter((k) => k.startsWith("Disconnect"))).toEqual([]);
    at.clicks.get("Connect Meta")!();
    await vi.waitFor(() => expect(text(draw(<Connections />))).toContain("The window to connect an account is already open."));
    expect(at.call).toHaveBeenCalledTimes(1);
    close("/app/settings/accounts?problem=cancelled");
    await vi.waitFor(() => expect(text(draw(<Connections />))).toContain(PROBLEMS.cancelled));
    expect(text(draw(<Connections />))).not.toMatch(/Waiting for you|already open/);
    page(NONE);
    expect(text(draw(<Settings section="accounts" />))).toContain(PROBLEMS.cancelled);
    expect(location.assign).not.toHaveBeenCalled();
    (await import("@/lib/connecting")).forget();
  });
  test("an older Mac app, or one that can't say, sends the person to a browser", () => {
    for (const info of [{ version: "1" }, null]) {
      Object.assign(at, { mac: true, info });
      const s = page(ALL);
      expect(s).toContain("Open climbOS in your browser to connect an account. It then works here too.");
      expect(s).toContain("Copy");
      expect([...at.clicks.keys()].filter((k) => k.startsWith("Connect "))).toEqual([]);
    }
  });
  test("until the Mac app has said, nothing can be pressed and nothing is claimed", () => {
    Object.assign(at, { mac: true, info: undefined });
    expect(page(ALL)).not.toContain("in your browser");
    expect(at.clicks.size).toBe(0);
  });
});

describe("coming back", () => {
  test("says that it is connected", () => {
    at.q = "connected=googleAds";
    expect(text(draw(<Connections />))).toBe("Opening your accounts…");
    expect(page(ALL, [row({ provider: "googleAds" })], "connected=googleAds")).toContain("Google Ads is connected.");
  });
  test("the address can't claim a connection that isn't there, or put words on the page", () => {
    for (const q of ["connected=gmail", "connected=toString", "connected=<b>Hi</b>", "problem=toString", "problem=Call+us"]) { expect(page(ALL, [], q)).toBe(page(ALL)); at.q = q; expect(draw(<Connections />)).not.toMatch(/role="(alert|status)"/); }
    expect(page(ALL, [row({ ended: { at: 1, why: "refused" } })], "connected=gmail")).not.toContain("is connected");
  });
  test("one that went to another of the person's teams says which, once it is really there", () => {
    const q = "connected=gmail&team=t2";
    expect(page(ALL, [row()], q)).not.toContain("is connected");
    at.answers["connections.list t2"] = [row()];
    expect(page(ALL, [row()], q)).toContain("Gmail is connected in Larkfield, the team you started from. Switch to it to see the account.");
    at.answers["connections.list t2"] = [row({ ended: { at: 1, why: "refused" } })];
    expect(page(ALL, [row()], q)).not.toContain("is connected");
    expect(page(ALL, [row()], "connected=gmail&team=<b>")).not.toMatch(/is connected|<b>/);
    expect(page(ALL, [row()], "connected=gmail&team=t1")).toContain("Gmail is connected.");
  });
  test("each problem has its sentence, also when that kind was switched off meanwhile", () => {
    for (const [code, said] of Object.entries(PROBLEMS)) expect(page(ALL, [], `problem=${code}`)).toContain(said);
    expect(page(NONE, [], "problem=off")).toBe(PROBLEMS.off);
    expect(text(draw(<Settings section="accounts" />))).toContain(PROBLEMS.off);
    Object.assign(at, { mac: true, info: { connect: true } });
    for (const code of ["cancelled", "provider", "no_permission", "failed"]) expect(page(ALL, [], `problem=${code}`), code).toContain(PROBLEMS[code]);
    Object.assign(at, { mac: false, info: null });
  });
});

describe("disconnecting", () => {
  const ask = (o: object = {}) => text(draw(<Disconnect row={row(o) as never} onClose={() => {}} onGo={() => {}} />));
  test("asks first, names the account, and promises only what climbOS does", () => {
    const s = ask();
    expect(s).toContain("Disconnect owner@example.test? climbOS forgets it and tells Google to end its access.");
    expect(s).toContain(REMOVE_AT.gmail.where);
    expect(s).not.toMatch(/Google Ads|at the same time/);
    expect(ask({ provider: "meta" })).toContain("tells Meta to end its access");
  });
  test("says what ends with it", () => {
    expect(ask({ shares: ["googleAds"] })).toContain("Google ends Google Ads for this account at the same time.");
  });
  test("says that other teams lose it too, without saying that there are any", () => {
    for (const o of [{}, { shares: ["googleAds"] }, { provider: "meta" }]) expect(ask(o)).toContain("If another team connected this account, it ends there too.");
  });
  test("one that had ended is only forgotten", () => {
    const s = ask({ ended: { at: 1, why: "refused" } });
    expect(s).toContain("climbOS forgets it.");
    expect(s).not.toMatch(/tells Google|another team/);
    expect(s).toContain(REMOVE_AT.gmail.where);
  });
});
