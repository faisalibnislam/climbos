import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchProgress } from "../protocol";
import { Account, SIGNED_OUT_NOTICE, type AccountDeps } from "./account";
import { AuthService, type TeamBundle } from "./convex";
import { fakeBrowser, startFakeConvex, type FakeConvex } from "./fake-convex";
import { loadIdentity, saveIdentity } from "./identity";
import { NOT_SET_UP, OTHER_TEAM, planTeam } from "./team-setup";

const OWNER = "owner@example.com";
const bundle = (teamId: string): TeamBundle => ({ teamId, teamKey: "k", connectionsKey: "c", unsubscribeSecret: "u", relayUrl: "https://sync.example" });

let fake: FakeConvex;
let dir: string;

beforeEach(async () => {
  fake = await startFakeConvex(OWNER);
  dir = mkdtempSync(join(tmpdir(), "climbos-account-"));
});

afterEach(async () => {
  await fake.close();
});

/** An Account wired to the fake service, with this computer's team and person kept in plain variables. */
function setup(opts: { localTeam?: TeamBundle | null; service?: AuthService } = {}) {
  const launches: LaunchProgress[] = [];
  const state = {
    team: opts.localTeam ?? null,
    person: null as null | { email: string; role: string },
    joined: null as TeamBundle | null,
    created: false,
    cleared: 0,
    shown: 0,
    roles: [] as string[],
    uploaded: null as string | null,
  };
  const browser = fakeBrowser();
  const deps: AccountDeps = {
    service: opts.service ?? new AuthService(fake.url),
    identityFile: join(dir, "identity.json"),
    deviceId: () => "dev0000000000001",
    deviceName: "Test Mac",
    localTeamId: () => state.team?.teamId ?? null,
    localBundle: () => state.team,
    setLaunch: (p) => launches.push(p),
    joinTeam: async (b) => {
      state.joined = b;
      state.team = b;
    },
    createTeam: async () => {
      state.created = true;
      state.team = bundle("new-team");
      return state.team;
    },
    linkPerson: async (p) => {
      state.person = { email: p.email, role: p.role };
    },
    applyOwnRole: async (role) => {
      state.roles.push(role);
    },
    clearPerson: () => {
      state.cleared++;
      state.person = null;
    },
    showSignIn: () => state.shown++,
    uploadedTeam: { get: async () => state.uploaded, set: async (id) => void (state.uploaded = id) },
    openBrowser: browser.open,
    log: () => {},
  };
  const account = new Account(deps);
  const last = () => launches[launches.length - 1]!;
  /** Starts sign-in and waits until it settles on a final screen. */
  const signIn = async () => {
    account.start();
    // Settled on the sign-in screen, or signed in (identity saved).
    await vi.waitFor(
      () => {
        if (!account.identity && last().step !== "needs_signin") throw new Error("still signing in");
      },
      { timeout: 5000 },
    );
  };
  return { account, deps, state, launches, last, signIn, browser };
}

describe("what a sign-in means for this computer's team", () => {
  it("plans join, create, upload, keep and refusals", () => {
    expect(planTeam(null, { role: "member", team: bundle("t1") })).toEqual({ kind: "join", bundle: bundle("t1") });
    expect(planTeam(null, { role: "owner", team: null })).toEqual({ kind: "create" });
    expect(planTeam(null, { role: "admin", team: null })).toEqual({ kind: "refuse", message: NOT_SET_UP });
    expect(planTeam("t1", { role: "member", team: bundle("t2") })).toEqual({ kind: "refuse", message: OTHER_TEAM });
    expect(planTeam("t1", { role: "owner", team: null })).toEqual({ kind: "upload" });
    expect(planTeam("t1", { role: "member", team: bundle("t1") })).toEqual({ kind: "keep" });
    expect(planTeam("t1", { role: "member", team: null })).toEqual({ kind: "keep" });
  });
});

describe("signing in", () => {
  it("joins the team the service hands out on a new computer, and saves the identity privately", async () => {
    fake.team = bundle("team-1");
    fake.people.set("sam@example.com", { email: "sam@example.com", role: "member", status: "invited", name: null });
    fake.nextGoogle = { email: "sam@example.com", name: "Sam" };
    const { account, state, signIn, launches } = setup();
    const signedIn = account.waitForSignIn();
    await signIn();
    await signedIn;
    expect(state.joined).toEqual(bundle("team-1"));
    expect(state.person).toEqual({ email: "sam@example.com", role: "member" });
    const saved = loadIdentity(join(dir, "identity.json"))!;
    expect(saved).toMatchObject({ email: "sam@example.com", name: "Sam", role: "member" });
    expect(saved.session).toBeTruthy();
    if (process.platform !== "win32") expect(statSync(join(dir, "identity.json")).mode & 0o777).toBe(0o600);
    // Progress the whole way.
    expect(launches.map((l) => l.detail)).toEqual(expect.arrayContaining(["Waiting for Google in your browser…", "Checking your invite", "Joining your team"]));
  });

  it("starts the team on the Owner's first computer and uploads its bundle", async () => {
    fake.nextGoogle = { email: OWNER, name: "The Owner" };
    const { state, signIn } = setup();
    await signIn();
    expect(state.created).toBe(true);
    expect(fake.team?.teamId).toBe("new-team");
    expect(state.uploaded).toBe("new-team");
    expect(state.person?.role).toBe("owner");
  });

  it("tells a non-Owner on a new computer that the team isn't set up, and keeps no session", async () => {
    fake.people.set("ada@example.com", { email: "ada@example.com", role: "admin", status: "invited", name: null });
    fake.nextGoogle = { email: "ada@example.com" };
    const { account, state, signIn, last } = setup();
    await signIn();
    expect(last()).toEqual({ step: "needs_signin", notice: NOT_SET_UP });
    expect(account.identity).toBeNull();
    expect(state.person).toBeNull();
    expect(fake.sessions.size).toBe(0);
  });

  it("uploads an existing local team's bundle when the Owner first signs in on it", async () => {
    fake.nextGoogle = { email: OWNER };
    const { state, signIn, account } = setup({ localTeam: bundle("made-yesterday") });
    await signIn();
    expect(fake.team).toEqual(bundle("made-yesterday"));
    expect(state.created).toBe(false);
    expect(state.person?.email).toBe(OWNER);
    expect(account.identity?.role).toBe("owner");
  });

  it("refuses an account from a different team than this computer's", async () => {
    fake.team = bundle("their-team");
    fake.people.set("sam@example.com", { email: "sam@example.com", role: "member", status: "invited", name: null });
    fake.nextGoogle = { email: "sam@example.com" };
    const { account, signIn, last, state } = setup({ localTeam: bundle("our-team") });
    await signIn();
    expect(last()).toEqual({ step: "needs_signin", notice: OTHER_TEAM });
    expect(account.identity).toBeNull();
    expect(state.person).toBeNull();
    expect(fake.sessions.size).toBe(0);
  });

  it("shows the invite message for an account nobody invited", async () => {
    fake.nextGoogle = { email: "stranger@example.com" };
    const { signIn, last, account } = setup();
    await signIn();
    expect(last()).toEqual({ step: "needs_signin", notInvited: "stranger@example.com" });
    expect(account.identity).toBeNull();
  });

  it("goes back to the sign-in screen without a note when cancelled", async () => {
    const { account, deps, last } = setup();
    deps.openBrowser = async () => {};
    account.start();
    await vi.waitFor(() => expect(last().detail).toBe("Waiting for Google in your browser…"));
    account.cancel();
    await vi.waitFor(() => expect(last()).toEqual({ step: "needs_signin" }));
  });
});

describe("checking the sign-in", () => {
  const signedIn = async (role: "owner" | "admin" | "member" = "member") => {
    fake.people.set("sam@example.com", { email: "sam@example.com", role, status: "active", name: "Sam" });
    fake.sessions.set("tok-1", "sam@example.com");
    saveIdentity(join(dir, "identity.json"), { email: "sam@example.com", name: "Sam", role, session: "tok-1", signedInAt: "2026-12-01T00:00:00Z" });
  };

  it("carries on when the session is good, and applies a changed role", async () => {
    await signedIn("member");
    fake.people.get("sam@example.com")!.role = "admin";
    const { account, state } = setup({ localTeam: bundle("t") });
    expect(await account.checkAtLaunch()).toBe("ok");
    expect(account.identity?.role).toBe("admin");
    expect(loadIdentity(join(dir, "identity.json"))?.role).toBe("admin");
    expect(state.roles).toEqual(["admin"]);
    // The session token goes only in the Authorization header.
    expect(fake.calls.find((c) => c.path === "/session/check")?.auth).toBe("Bearer tok-1");
  });

  it("deletes the identity on 401 at launch", async () => {
    await signedIn();
    fake.sessions.clear();
    const { account } = setup({ localTeam: bundle("t") });
    expect(await account.checkAtLaunch()).toBe("signed_out");
    expect(account.identity).toBeNull();
    expect(loadIdentity(join(dir, "identity.json"))).toBeNull();
  });

  it("carries on offline when the service can't be reached", async () => {
    await signedIn();
    const { account } = setup({ localTeam: bundle("t"), service: new AuthService("http://127.0.0.1:9") });
    expect(await account.checkAtLaunch()).toBe("offline");
    expect(account.identity?.email).toBe("sam@example.com");
  });

  it("returns to the sign-in screen when a running check gets 401 (removed from the team)", async () => {
    await signedIn();
    const { account, state, last } = setup({ localTeam: bundle("t") });
    fake.people.get("sam@example.com")!.status = "removed";
    await account.checkNow();
    expect(account.identity).toBeNull();
    expect(state.cleared).toBe(1);
    expect(state.shown).toBe(1);
    expect(last()).toEqual({ step: "needs_signin", notice: SIGNED_OUT_NOTICE });
  });

  it("retries the Owner's bundle upload at launch until it lands", async () => {
    fake.people.set(OWNER, { email: OWNER, role: "owner", status: "active", name: null });
    fake.sessions.set("tok-o", OWNER);
    saveIdentity(join(dir, "identity.json"), { email: OWNER, name: null, role: "owner", session: "tok-o", signedInAt: "2026-12-01T00:00:00Z" });
    const { account, state } = setup({ localTeam: bundle("mine") });
    await account.checkAtLaunch();
    expect(fake.team?.teamId).toBe("mine");
    expect(state.uploaded).toBe("mine");
  });

  it("signs out: revokes the session, forgets it and shows the sign-in screen", async () => {
    await signedIn();
    const { account, state, last } = setup({ localTeam: bundle("t") });
    await account.signOut();
    expect(fake.sessions.has("tok-1")).toBe(false);
    expect(loadIdentity(join(dir, "identity.json"))).toBeNull();
    expect(state.cleared).toBe(1);
    expect(state.shown).toBe(1);
    expect(last()).toEqual({ step: "needs_signin" });
  });

  it("is already on the sign-in step when it sends the window back, for every way out", async () => {
    // The window's own page asks for the launch step as soon as it loads, so
    // that step must be the sign-in screen before the shell navigates.
    const stepWhenShown: string[] = [];
    await signedIn();
    const first = setup({ localTeam: bundle("t") });
    first.deps.showSignIn = () => stepWhenShown.push(first.launches[first.launches.length - 1]!.step);
    await first.account.signOut();
    await signedIn();
    const again = setup({ localTeam: bundle("t") });
    again.deps.showSignIn = () => stepWhenShown.push(again.launches[again.launches.length - 1]!.step);
    fake.people.get("sam@example.com")!.status = "removed";
    await again.account.checkNow();
    expect(stepWhenShown).toEqual(["needs_signin", "needs_signin"]);
  });
});
