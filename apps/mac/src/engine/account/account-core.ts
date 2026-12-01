import type { LaunchProgress } from "../protocol";
import { isSignedOut, OfflineError, type AuthService, type Role, type TeamBundle } from "./convex";
import type { Identity } from "./identity-core";
import { SignInError, type SignInOptions, type SignInResult } from "./signin-core";
import { planTeam } from "./team-setup";

// This computer's sign-in: Google sign-in through the climbOS sign-in service
// (apps/auth), what it means for the local team, the check on every launch
// and every 10 minutes, and signing out. main.ts supplies the team and
// database work; this decides when to do it and what the launch screen says.
// No Node APIs: the Node engine (account.ts) and the background window
// (src/window/account.ts) supply where identity.json lives and how the
// browser comes back from Google.

export const SIGNED_OUT_NOTICE = "You were signed out. You may have been removed from the team.";
export const CHECK_EVERY_MS = 10 * 60_000;

/** identity.json: read once at start, then saved and removed as sign-in changes. */
export type IdentityStore = { load(): Identity | null; save(identity: Identity): void; remove(): void };

/** One Google sign-in, start to finish (signin-core.ts with the platform's loopback listener). */
export type SignInFn = (opts: Omit<SignInOptions, "listen" | "openBrowser">) => Promise<SignInResult>;

export type AccountCoreDeps = {
  service: AuthService;
  identity: IdentityStore;
  signIn: SignInFn;
  deviceId: () => string;
  deviceName: string;
  /** team.json's team id, or null when this computer has no team yet. */
  localTeamId: () => string | null;
  /** The local team's join bundle, for the Owner to upload. */
  localBundle: () => TeamBundle | null;
  setLaunch: (p: LaunchProgress) => void;
  /** Saves the service's bundle as this computer's team and copies the team's data (the old pairing join path). */
  joinTeam: (bundle: TeamBundle) => Promise<void>;
  /** Starts a new team on this computer (the Owner's first one); returns its bundle. */
  createTeam: () => Promise<TeamBundle>;
  /** Makes the Google person this computer's local person with their role. */
  linkPerson: (person: { email: string; name: string | null; role: Role }) => Promise<void>;
  /** The signed-in person's role changed on the service. */
  applyOwnRole: (role: Role) => Promise<void>;
  /** Nobody is signed in any more: stop serving the web app as them. Local data stays. */
  clearPerson: () => void;
  /** Brings the window back to the sign-in screen (it may be showing the web app). */
  showSignIn: () => void;
  /** Remembers which team id the service already holds (so the Owner's upload is retried until it lands). */
  uploadedTeam: { get: () => Promise<string | null>; set: (teamId: string) => Promise<void> };
  log?: (message: string) => void;
};

export class AccountCore {
  private current: Identity | null;
  private running: AbortController | null = null;
  private waiters: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: AccountCoreDeps) {
    this.current = deps.identity.load();
  }

  get identity(): Identity | null {
    return this.current;
  }

  private log(m: string) {
    (this.deps.log ?? ((s) => console.error(`[account] ${s}`)))(m);
  }

  /** Resolves at the next successful sign-in. */
  waitForSignIn(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Shows the sign-in screen, with an optional note (why the person is signed out). */
  needSignIn(notice?: string) {
    this.deps.setLaunch({ step: "needs_signin", ...(notice ? { notice } : {}) });
  }

  /**
   * The launch-time check (5 s): "ok" (role refreshed), "signed_out" (the
   * identity is gone), "offline" (carry on with the saved identity) or "none".
   */
  async checkAtLaunch(): Promise<"ok" | "signed_out" | "offline" | "none"> {
    const id = this.current;
    if (!id) return "none";
    try {
      const r = await this.deps.service.check(id.session, 5000);
      if (r.status === "signed_out") {
        this.forget();
        return "signed_out";
      }
      await this.refresh(r.role, r.name);
      await this.retryUpload();
      return "ok";
    } catch (e) {
      this.log(`couldn't check the sign-in, carrying on offline: ${e instanceof Error ? e.message : String(e)}`);
      return "offline";
    }
  }

  /** Every 10 minutes while running: a 401 returns to the sign-in screen; a new role is applied. */
  startChecks(every = CHECK_EVERY_MS) {
    this.stopChecks();
    this.timer = setInterval(() => void this.checkNow(), every);
    this.timer.unref?.();
  }

  stopChecks() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async checkNow(): Promise<void> {
    const id = this.current;
    if (!id) return;
    try {
      const r = await this.deps.service.check(id.session, 5000);
      if (r.status === "signed_out") await this.signedOutByService();
      else await this.refresh(r.role, r.name);
    } catch {
      // Offline: try again next time.
    }
  }

  /** The service ended this session (401 anywhere): forget it and show the sign-in screen. */
  async signedOutByService(): Promise<void> {
    if (!this.current) return;
    this.forget();
    this.deps.clearPerson();
    this.needSignIn(SIGNED_OUT_NOTICE);
    this.deps.showSignIn();
  }

  /** Sign out (account menu): revoke the session, forget it, show the sign-in screen. Local data stays. */
  async signOut(): Promise<void> {
    const id = this.current;
    if (id) await this.deps.service.signOut(id.session).catch((e: unknown) => this.log(`sign-out didn't reach the service: ${e instanceof Error ? e.message : String(e)}`));
    this.forget();
    this.deps.clearPerson();
    this.needSignIn();
    this.deps.showSignIn();
  }

  /** The person's own role changed on the service (from the team list). */
  async ownRoleChanged(role: Role): Promise<void> {
    await this.refresh(role, this.current?.name ?? null);
  }

  private async refresh(role: Role, name: string | null) {
    const id = this.current;
    if (!id) return;
    if (id.role !== role || (name && name !== id.name)) {
      this.current = { ...id, role, name: name ?? id.name };
      this.deps.identity.save(this.current);
    }
    if (id.role !== role) await this.deps.applyOwnRole(role);
  }

  private forget() {
    this.current = null;
    this.deps.identity.remove();
  }

  /** The Owner's computer: puts the local team's bundle on the service if it isn't there yet. */
  private async retryUpload() {
    const id = this.current;
    const bundle = this.deps.localBundle();
    if (!id || id.role !== "owner" || !bundle) return;
    if ((await this.deps.uploadedTeam.get()) === bundle.teamId) return;
    await this.deps.service
      .putTeam(id.session, bundle)
      .then(() => this.deps.uploadedTeam.set(bundle.teamId))
      .catch((e: unknown) => this.log(`couldn't upload the team bundle yet: ${e instanceof Error ? e.message : String(e)}`));
  }

  cancel() {
    this.running?.abort();
  }

  /** Starts Google sign-in (the Sign in with Google button). Its progress and outcome arrive as launch steps. */
  start(): void {
    if (this.running) return;
    const abort = new AbortController();
    this.running = abort;
    void this.run(abort.signal).finally(() => {
      if (this.running === abort) this.running = null;
    });
  }

  private async run(signal: AbortSignal): Promise<void> {
    const step = (detail: string) => this.deps.setLaunch({ step: "signing_in", detail });
    step("Opening Google in your browser");
    let session: string | null = null;
    try {
      const r = await this.deps.signIn({
        service: this.deps.service,
        deviceId: this.deps.deviceId(),
        deviceName: this.deps.deviceName,
        onProgress: step,
        signal,
      });
      if (r.status === "not_invited") {
        this.deps.setLaunch({ step: "needs_signin", notInvited: r.email });
        return;
      }
      if (r.status === "expired") {
        this.needSignIn("That sign-in expired. Choose Sign in with Google to try again.");
        return;
      }
      session = r.session;
      const plan = planTeam(this.deps.localTeamId(), r);
      if (plan.kind === "refuse") {
        await this.deps.service.signOut(r.session).catch(() => {});
        this.needSignIn(plan.message);
        return;
      }
      if (plan.kind === "join") {
        step("Joining your team");
        await this.deps.joinTeam(plan.bundle);
        await this.deps.uploadedTeam.set(plan.bundle.teamId);
      }
      if (plan.kind === "create" || plan.kind === "upload") {
        step("Setting up your team");
        const bundle = plan.kind === "create" ? await this.deps.createTeam() : this.deps.localBundle();
        if (bundle) {
          // The team works on this computer even when this upload fails; it is retried on the next launch.
          await this.deps.service
            .putTeam(r.session, bundle)
            .then(() => this.deps.uploadedTeam.set(bundle.teamId))
            .catch((e: unknown) => this.log(`couldn't upload the team bundle yet: ${e instanceof Error ? e.message : String(e)}`));
        }
      }
      if (plan.kind === "keep" && r.team) await this.deps.uploadedTeam.set(r.team.teamId);
      step("Opening climbOS as you");
      const identity: Identity = { email: r.email, name: r.name, role: r.role, session: r.session, signedInAt: new Date().toISOString() };
      await this.deps.linkPerson({ email: r.email, name: r.name, role: r.role });
      this.deps.identity.save(identity);
      this.current = identity;
      session = null;
      const waiting = this.waiters.splice(0);
      for (const w of waiting) w();
    } catch (e) {
      // A session that came back but couldn't be used is ended, so it doesn't linger on the service.
      if (session) await this.deps.service.signOut(session).catch(() => {});
      if (e instanceof SignInError && e.reason === "cancelled" && signal.aborted) this.needSignIn();
      else if (e instanceof SignInError || e instanceof OfflineError) this.needSignIn(e.message);
      else if (isSignedOut(e)) this.needSignIn(SIGNED_OUT_NOTICE);
      else {
        this.log(`sign-in failed: ${e instanceof Error ? e.message : String(e)}`);
        this.needSignIn(`climbOS couldn't finish signing you in: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
