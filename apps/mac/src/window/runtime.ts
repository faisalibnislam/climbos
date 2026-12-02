import type { AccountCore } from "../engine/account/account-core";
import { AuthService, type Role, type TeamBundle } from "../engine/account/convex";
import { applyTeamRole, linkLocalPerson } from "../engine/account/local-person";
import { teamApi } from "../engine/account/team-api";
import { bundleOf } from "../engine/account/team-setup";
import { SIGNED_OUT_NOTICE } from "../engine/account/account-core";
import { JobRunnerCore, queueTaskCheck, type Task } from "../engine/jobs-core";
import { LocalAuthCore } from "../engine/local-supabase/auth-core";
import { createGateway, type Caller, type Gateway } from "../engine/local-supabase/gateway";
import type { LocalPg } from "../engine/local-supabase/pg-core";
import { loadSchema, type SchemaCache } from "../engine/local-supabase/schema";
import type { LaunchProgress, LocalUser, SyncState } from "../engine/protocol";
import { SyncController } from "../engine/sync";
import { CloudRelay, DEFAULT_RELAY } from "../engine/sync/cloud";
import { SyncCenter, syncCenterApi } from "../engine/sync/center";
import { installSync, pendingCount } from "../engine/sync/store";
import { newDeviceId, newTeam, randomBytes, toBase64, toBase64Url, type Team } from "../engine/sync/team-core";
import { admitToTeam, IS_TEAM_ADMIN_SQL } from "../engine/team-roles";
import { CRONTAB, QUEUES } from "../../../worker/src/crontab";
import { startupStep } from "../engine/startup-steps";
import { windowAccount } from "./account";
import { openWindowDb } from "./db";
import { WindowLan } from "./lan";
import { netFetch } from "./net";
import { connectRustRuntime, type RustRuntime } from "./rust-runtime";
import { shell, type BgConfig } from "./shell";
import { WindowObjectStore } from "./storage";
import { windowDatabase, windowTasks } from "./tasks";
import { createLog } from "../../../worker/src/log";
import { BACKGROUND_AFTER_LAUNCH_MS } from "../engine/models/background-gate";
import { setRunGate } from "../../../worker/src/run-gate";
import { controlsFor } from "../engine/compute/controls";
import { siteIntent } from "../engine/site";
import { HttpSiteRelay } from "../engine/site/relay";
import { outreachLinks } from "../engine/outreach-links";
import type { ShellServices } from "./worker-tasks";
import { RelayBudget } from "../engine/compute/budget";
import { setTeamBudget, teamCap } from "../../../worker/src/team-budget";
import { setProcessEnv } from "@climbos/platform/globals";
import { netCheck, useWindowNet } from "./platform-net";
import { routeInternal } from "./node-globals";
import { traceMemory, parkAt, setParkPoint } from "./mem-trace";
import { ENGINE_INTERNAL_URL } from "../engine/local-supabase/client";
import { TASK_NEEDS } from "../engine/task-needs";

// The background window's climbOS (CLIMBOS_RUNTIME=window,
// docs/mac-architecture-plan.md stage 3): the workspace database, the local
// Supabase stand-in, sync (local network and the cloud relay, sending lease),
// Google sign-in and background jobs, all in TypeScript in this hidden window.
// The Node engine (src/engine/window-main.ts) still serves the Next.js
// interface for now and asks this window for everything (bridge.ts); the
// app's own pages call the data layer directly (data-api.ts, client.ts).

export type Runtime = {
  config: BgConfig;
  pg: LocalPg;
  gateway: Gateway;
  auth: LocalAuthCore;
  schema: () => SchemaCache;
  account: AccountCore | null;
  launch(): LaunchProgress;
  user(): LocalUser | null;
  team(): Team | null;
  /** The caller for the signed-in person (anon when nobody is). */
  personCaller(): Caller;
  syncState(): SyncState;
  status(): Record<string, unknown>;
  localApi(method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown }>;
  retrySync(): void;
  startSignIn(): void;
  cancelSignIn(): void;
  signOut(): Promise<void>;
  /** Tasks and crontab lines the Node engine runs for the window (engine jobs: the worker's task list, Admin › Data, the Directory). */
  registerEngineJobs(tasks: string[], crontab: string[], run: (name: string, payload: unknown, job: Record<string, unknown>, signal: AbortSignal) => Promise<void>, env?: Record<string, string>): Promise<void>;
  jobs(): JobRunnerCore | null;
  stop(): Promise<void>;
};

/** Team sync and sign-in, whichever runtime holds them (this window, or Rust: rust-runtime.ts). */
type Side = {
  team(): Team | null;
  relayUrl(): string;
  holdsLease(): boolean;
  leaseTick(): Promise<void>;
  account: AccountCore | null;
  syncState(): SyncState;
  facts(): Record<string, unknown>;
  localApi(method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown } | null>;
  retrySync(): void;
  startSignIn(): void;
  cancelSignIn(): void;
  signOut(): Promise<void>;
  /** End of start-up: "ready", or the sign-in screen. */
  finish(): void;
  stop(): Promise<void>;
};

type LocalKeys = { secretKey: string; storageSecret: string; connectionsKey: string; unsubscribeSecret: string };

const log = (area: string) => (m: string) => console.log(`[${area}] ${m}`);
const MINUTE = 60_000;
/** A start-up step, timed and logged like the Node engine's (startup-steps.ts); a stuck step fails start-up with a message the launch screen shows. */
const step = async <T>(name: string, limitMs: number, run: () => Promise<T> | T) => (await parkAt(name), startupStep(name, limitMs, run, (line) => console.log(line)));

/** When this window's runtime started (climbOS opened). */
const launchedAt = Date.now();

export async function startRuntime(config: BgConfig, events: { launch(p: LaunchProgress): void; sync(s: SyncState): void; user(u: LocalUser | null): void; lease?(held: boolean): void }): Promise<Runtime> {
  let launch: LaunchProgress = { step: "starting", detail: "Starting climbOS" };
  const setLaunch = (p: LaunchProgress) => {
    launch = p;
    events.launch(p);
  };

  const parking = setParkPoint(config.memTrace);
  // ------------------------------------------------------------ database and the local Supabase stand-in
  // An hour, not ten minutes: native PostgreSQL may be moving a PGlite database first (postgres_move.rs), and on the
  // PGlite fallback opening replays the log since the last checkpoint. Native PostgreSQL checkpoints, vacuums and
  // analyzes by itself; the fallback closes PGlite cleanly at quit.
  const { pg, native: nativeDb } = await step("opening_database", 60 * MINUTE, () => openWindowDb(setLaunch, config.pgFs === "memfs" ? "memfs" : "direct"));
  // CLIMBOS_MEM_TRACE (checks only): where this window's memory goes (mem-trace.ts).
  let runningJobs: () => string[] = () => [];
  if (config.memTrace && !parking) traceMemory({ running: () => runningJobs(), log: (line) => console.log(line) });
  const db = pg.db;
  let schema = await step("loading_schema", 2 * MINUTE, () => loadSchema(db));

  // Team sync, sign-in and the launch steps: in Rust (src-tauri/src/runtime/) on native PostgreSQL unless
  // CLIMBOS_SYNC_RUNTIME=window; then this window only passes on its launch steps, person and sync state.
  let user: LocalUser | null = null;
  /** The Rust runtime's "ready" waits until this window has started its gateway and jobs too. */
  let windowStarted = false;
  let readyHeld = false;
  const rust = await step("starting_team_sync", 10 * MINUTE, () =>
    connectRustRuntime({
      launch: (p) => {
        if (p.step === "ready" && !windowStarted) {
          readyHeld = true;
          return;
        }
        if (p.step !== "ready") readyHeld = false;
        setLaunch(p);
      },
      sync: (s) => events.sync(s),
      user: (u) => {
        user = u;
        events.user(u);
      },
    }),
  );
  const savedKeys = JSON.parse((await shell.readFile("local-keys.json")) ?? "{}") as Partial<LocalKeys>;
  const keys: LocalKeys = {
    secretKey: savedKeys.secretKey ?? `sb_secret_${toBase64Url(randomBytes(24))}`,
    storageSecret: savedKeys.storageSecret ?? toBase64Url(randomBytes(32)),
    connectionsKey: savedKeys.connectionsKey ?? toBase64(randomBytes(32)),
    unsubscribeSecret: savedKeys.unsubscribeSecret ?? toBase64Url(randomBytes(32)),
  };
  if (JSON.stringify(savedKeys) !== JSON.stringify(keys)) await shell.writeFile("local-keys.json", JSON.stringify(keys));

  const auth = await step("opening_sign_in", MINUTE, () => LocalAuthCore.openWith(pg, { read: () => shell.readFile("auth-key.json"), write: (k) => shell.writeFile("auth-key.json", k) }, "climbos-local"));
  const savedUser = (await db.query<{ value: string }>("select value from climbos_local.settings where key = 'local_user'")).rows[0];
  if (!rust) user = savedUser ? (JSON.parse(savedUser.value) as LocalUser) : null;
  const setUser = (u: LocalUser | null) => {
    user = u;
    events.user(u);
  };
  const setSetting = (key: string, value: string) => db.query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]);

  const gateway = createGateway({
    pg,
    auth,
    storage: new WindowObjectStore(keys.storageSecret),
    schema: () => schema,
    publishableKey: "sb_publishable_climbos_local",
    secretKey: keys.secretKey,
    // Only the signed-in person's sessions work: after Sign out (or removal) old tokens stop.
    sessionAllowed: (sub) => user?.id === sub,
    log: log("local-supabase"),
  });
  // The worker's tasks here get the engine's SUPABASE_URL (ENGINE_INTERNAL_URL, no local server): answer it with this
  // gateway (their secret key in the headers makes them the service role), as the engine does for its own tasks.
  routeInternal(ENGINE_INTERNAL_URL, (request) => gateway.handle(request));

  // ------------------------------------------------------------ team, device and sync (window mode)
  const windowSide = async (): Promise<Side> => {
    const deviceFile = JSON.parse((await shell.readFile("device.json")) ?? "null") as { deviceId: string } | null;
    let team: Team | null = JSON.parse((await shell.readFile("team.json")) ?? "null") as Team | null;
    let deviceId = team?.deviceId ?? deviceFile?.deviceId ?? null;
    if (!deviceId) {
      deviceId = newDeviceId();
      await shell.writeFile("device.json", JSON.stringify({ deviceId }));
    }
    const relayUrl = () => team?.relayUrl ?? config.relayUrl ?? DEFAULT_RELAY;
    const saveTeam = (t: Team) => shell.writeFile("team.json", JSON.stringify(t));
    const freshSync = !(await db.query("select 1 from pg_namespace where nspname = 'climbos_sync'")).rows.length;
    await step("installing_sync", 2 * MINUTE, () => installSync(db, deviceId!));
    if (freshSync && team) await db.exec("delete from climbos_sync.changes; delete from climbos_sync.versions; update climbos_sync.state set baseline_done = true");

    let pending = 0;
    let isSender = false;
    let holdsLease = false;
    let leaseHolder: string | null = null;
    let stopped = false;
    // The top bar's sync icon and popup (engine/sync/center.ts), set up below once the sync loop exists.
    let center: SyncCenter | null = null;
    const lan = new WindowLan(db, team, config.deviceName, { mdns: config.lan, log: log("sync"), paused: () => center?.paused() ?? false });
    const cloud = new CloudRelay(db, () => team, relayUrl, netFetch);
    await step("installing_cloud_sync", MINUTE, () => cloud.install());
    if (config.lan) await step("finding_teammates", MINUTE, () => lan.start()).catch((e: unknown) => console.error(`[sync] local network sync is off: ${String(e)}`));

    if (!team && config.devTeam === "start") {
      team = newTeam(deviceId, keys.connectionsKey, keys.unsubscribeSecret, config.relayUrl ?? DEFAULT_RELAY);
      await saveTeam(team);
      await db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, true) on conflict (device_id) do nothing", [team.deviceId, config.deviceName]);
      lan.setTeam(team);
    }

    const refreshSyncFacts = async () => {
      pending = await pendingCount(db);
      const me = await db.query<{ is_sender: boolean }>("select is_sender from climbos_team.devices where device_id = $1", [team?.deviceId ?? ""]);
      isSender = Boolean(me.rows[0]?.is_sender);
    };

    // ------------------------------------------------------------ Google sign-in
    const devUser = /^(.+?)\s*<([^>]+)>$/.exec(config.devUser ?? "");
    const needsSignIn = !devUser;
    const authService = new AuthService((config.authUrl ?? "https://polite-cobra-661.convex.site").replace(/\/+$/, ""), netFetch);

    async function joinTeam(bundle: TeamBundle): Promise<void> {
      if (team) throw new Error("This computer is already in a team.");
      setLaunch({ step: "joining_team", detail: "Joining your team" });
      team = { teamId: bundle.teamId, teamKey: bundle.teamKey, connectionsKey: bundle.connectionsKey, unsubscribeSecret: bundle.unsubscribeSecret, deviceId: deviceId!, ...(bundle.relayUrl ? { relayUrl: bundle.relayUrl } : {}) };
      await db.exec("delete from climbos_sync.changes; delete from climbos_sync.versions; update climbos_sync.state set baseline_done = true");
      await saveTeam(team);
      lan.setTeam(team);
      setLaunch({ step: "joining_team", detail: "Looking for your team on this network and in the climbOS cloud" });
      const t0 = Date.now();
      while (lan.teammates().length === 0 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 250));
      let copied = 0;
      for (;;) {
        const before = copied;
        copied += (await lan.pullAll()).applied;
        copied += (await cloud.round().catch(() => ({ applied: 0 }))).applied;
        setLaunch({ step: "joining_team", detail: `Copying your team's data · ${copied.toLocaleString("en-US")} changes` });
        if (copied === before) break;
      }
      await db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, false) on conflict (device_id) do nothing", [deviceId, config.deviceName]);
    }

    const account = needsSignIn
      ? await windowAccount({
          service: authService,
          deviceId: () => deviceId!,
          deviceName: config.deviceName,
          localTeamId: () => team?.teamId ?? null,
          localBundle: () => (team ? bundleOf(team, relayUrl()) : null),
          setLaunch,
          joinTeam,
          createTeam: async () => {
            if (team) throw new Error("This computer is already in a team.");
            team = newTeam(deviceId!, keys.connectionsKey, keys.unsubscribeSecret, config.relayUrl ?? DEFAULT_RELAY);
            await saveTeam(team);
            await db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, true) on conflict (device_id) do nothing", [team.deviceId, config.deviceName]);
            lan.setTeam(team);
            return bundleOf(team, relayUrl());
          },
          linkPerson: async (person) => {
            setUser(await linkLocalPerson(db, auth, user, person));
            void shell.windowEvent("focus");
          },
          applyOwnRole: async (role: Role) => {
            if (user) await applyTeamRole(db, user.id, role);
          },
          clearPerson: () => {
            const was = user;
            setUser(null);
            if (was) void auth.signOut(was.id).catch(() => {});
            void account!.waitForSignIn().then(() => setLaunch({ step: "ready" }));
          },
          showSignIn: () => void shell.windowEvent("show_launch"),
          uploadedTeam: {
            get: async () => (await db.query<{ value: string }>("select value from climbos_local.settings where key = 'auth_team_uploaded'")).rows[0]?.value ?? null,
            set: async (teamId) => void (await setSetting("auth_team_uploaded", teamId)),
          },
          log: log("account"),
        })
      : null;
    const signedIn = () => !needsSignIn || account?.identity !== null;

    // ------------------------------------------------------------ the sync loop and the sending lease
    let sync = new SyncController({ transport: null, pendingChanges: () => pending });
    const startSync = () => {
      sync.stop();
      sync = new SyncController({
        transport: {
          syncOnce: async () => {
            if (!signedIn()) return;
            // Nothing moves while sync is paused on this Mac (the sync center).
            await center!.round(async () => {
              const nearby = lan.teammates().length;
              const pulled = await lan.pullAll();
              let cloudError: unknown = null;
              const relayed = await cloud.round().catch((e: unknown) => ((cloudError = e), null));
              await refreshSyncFacts();
              if (cloudError && nearby === 0) throw cloudError;
              return { nearby, applied: (pulled?.applied ?? 0) + (relayed?.applied ?? 0) };
            });
          },
        },
        pendingChanges: () => pending,
      });
      sync.onChange((s) => events.sync(s));
      sync.start();
    };
    const syncTimer = setInterval(() => !stopped && sync.retryNow(), 3000);
    center = new SyncCenter({
      db,
      deviceId: () => team?.deviceId ?? null,
      deviceName: config.deviceName,
      version: config.version,
      platform: typeof navigator !== "undefined" ? navigator.platform : "window",
      relayUrl,
      controller: () => sync.current,
      cloud: () => cloud,
      nearby: () => lan.teammates().map((p) => p.deviceId),
      networkOn: () => config.lan,
      isSender: () => isSender,
      sendingHere: () => holdsLease,
      leaseHolder: () => leaseHolder,
      retryNow: () => sync.retryNow(),
      isAdmin: async (caller) => (await pg.as("authenticated", caller.claims, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true,
      userId: () => (stopped ? null : (user?.id ?? null)),
      // A problem lasting 15 minutes also shows as a Mac notification: through the engine, which posts it as main.ts does.
      notify: (n) => shell.bridgeEvent({ topic: "notify", title: n.title, body: n.body, link: n.link }),
      log: log("sync"),
    });
    await center.install();

    // The shell's Rust job runner queues its scheduled work only while this Mac holds the lease (src-tauri/src/api/jobs.rs).
    let leaseSaid: boolean | null = null;
    const sayLease = () => {
      if (leaseSaid !== holdsLease) events.lease?.(holdsLease);
      leaseSaid = holdsLease;
    };
    const leaseTick = async () => {
      await leaseCheck();
      sayLease();
    };
    const leaseCheck = async () => {
      if (!team || stopped) return;
      if (!isSender || !signedIn()) {
        holdsLease = false;
        return;
      }
      try {
        const r = await cloud.lease(isSender);
        if (r.granted !== holdsLease) console.log(`[sync] sending lease ${r.granted ? "held by this device" : `with ${r.holder}`}`);
        holdsLease = r.granted;
        leaseHolder = r.holder;
      } catch {
        // Can't reach the relay: the chosen sending Mac keeps sending on its own.
        holdsLease = isSender;
        leaseHolder = null;
      }
    };
    const leaseTimer = setInterval(() => void leaseTick(), 20_000);

    // ------------------------------------------------------------ sign-in at launch
    if (account) {
      if (account.identity) setLaunch({ step: "opening_workspace", detail: "Checking your sign-in" });
      const checked = await step("checking_sign_in", MINUTE, () => account.checkAtLaunch());
      const id = account.identity;
      if (id && team) {
        if (!user || user.email.toLowerCase() !== id.email.toLowerCase()) setUser(await linkLocalPerson(db, auth, user, id));
      } else {
        account.needSignIn(checked === "signed_out" ? SIGNED_OUT_NOTICE : undefined);
        void account.waitForSignIn().then(() => setLaunch({ step: "ready" }));
      }
      account.startChecks();
    }
    if (!user && devUser) {
      const u = await auth.ensureUser(devUser[2]!.trim().toLowerCase(), devUser[1]!.trim());
      await setSetting("local_user", JSON.stringify(u));
      await admitToTeam(db, u.id);
      setUser(u);
    }
    await refreshSyncFacts();
    startSync();
    center.start();
    void leaseTick();

    const sideApi = async (method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown } | null> => {
      const online = new Set(lan.teammates().map((p) => p.deviceId));
      if ((path === "/__climbos/team" || path.startsWith("/__climbos/team/")) && account) {
        return teamApi(method, path, body, { service: authService, identity: () => account.identity, db, onSignedOut: () => void account.signedOutByService(), onOwnRole: (role) => void account.ownRoleChanged(role) });
      }
      if (method === "POST" && path === "/__climbos/session/signout") {
        setTimeout(() => void account?.signOut(), 50);
        return { status: 200, body: { ok: true } };
      }
      const sc = await syncCenterApi(center, method, path, body, caller);
      if (sc) return sc;
      if (method === "GET" && path === "/__climbos/sync") {
        const size = await db.query<{ n: number }>("select count(*)::int as n from climbos_team.devices where device_id <> $1", [team?.deviceId ?? ""]);
        return {
          status: 200,
          body: { state: sync.current, pending, teammates: size.rows[0]!.n, teammatesOnline: online.size, isSender, sendingHere: holdsLease, leaseHolder, cloud: { ok: cloud.lastError === null && cloud.lastOk !== null, lastOk: cloud.lastOk, error: cloud.lastError } },
        };
      }
      const isOwner = async () => (await pg.as("authenticated", caller.claims, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true;
      if (method === "GET" && path === "/__climbos/devices") {
        const r = await db.query<{ device_id: string; name: string; is_sender: boolean; added_at: string; last_seen: string | null }>(
          "select d.device_id, d.name, d.is_sender, d.added_at::text, s.at::text as last_seen from climbos_team.devices d left join climbos_sync.seen s using (device_id) order by d.added_at",
        );
        return { status: 200, body: { canManage: await isOwner(), thisDevice: team?.deviceId ?? null, devices: r.rows.map((d) => ({ ...d, online: d.device_id === team?.deviceId || online.has(d.device_id) })) } };
      }
      if (method === "POST" && path === "/__climbos/sync/retry") {
        sync.retryNow();
        return { status: 200, body: { state: sync.current } };
      }
      if (method === "POST" && path === "/__climbos/devices/cloud-setup") {
        if (!(await isOwner())) return { status: 403, body: { message: "Only owners and admins can set up cloud sending." } };
        if (!team) return { status: 409, body: { message: "This Mac isn't in a team yet." } };
        return { status: 200, body: { teamJson: JSON.stringify({ ...team, deviceId: newDeviceId(), relayUrl: relayUrl() }) } };
      }
      if (method === "POST" && path === "/__climbos/devices/sender") {
        if (!(await isOwner())) return { status: 403, body: { message: "Only owners and admins can choose the sending Mac." } };
        const id = String((body as { deviceId?: string } | undefined)?.deviceId ?? "");
        const r = await db.query("update climbos_team.devices set is_sender = (device_id = $1) where exists (select 1 from climbos_team.devices where device_id = $1) returning device_id", [id]);
        if (!r.rows.length) return { status: 404, body: { message: "No such Mac." } };
        await refreshSyncFacts();
        return { status: 200, body: { ok: true } };
      }
      return null;
    };
    return {
      team: () => team,
      relayUrl,
      holdsLease: () => holdsLease,
      leaseTick,
      account,
      syncState: () => sync.current,
      facts: () => ({ team: team ? { teamId: team.teamId, deviceId: team.deviceId, isSender } : null, relayTeam: team ? { ...team, relayUrl: relayUrl() } : null, pending, sendingHere: holdsLease, leaseHolder, teammatesOnline: lan.teammates().length, cloud: { lastOk: cloud.lastOk, error: cloud.lastError } }),
      localApi: sideApi,
      retrySync: () => sync.retryNow(),
      startSignIn: () => account?.start(),
      cancelSignIn: () => account?.cancel(),
      signOut: async () => account?.signOut(),
      finish: () => {
        if (user && (!account || account.identity)) setLaunch({ step: "ready" });
        else if (account && !account.identity) account.needSignIn();
      },
      async stop() {
        stopped = true;
        clearInterval(syncTimer);
        clearInterval(leaseTimer);
        center?.stop();
        account?.cancel();
        account?.stopChecks();
        sync.stop();
        await lan.stop().catch(() => {});
      },
    };
  };

  // ------------------------------------------------------------ team, device and sync (Rust)
  const rustSide = (r: RustRuntime): Side => ({
    team: () => r.team(),
    relayUrl: () => r.relayUrl(),
    holdsLease: () => r.holdsLease(),
    leaseTick: async () => void (await r.leaseTick()),
    account: null,
    syncState: () => r.syncState(),
    facts: () => {
      const s = r.status();
      return { team: s.team ?? null, relayTeam: s.relayTeam ?? null, pending: s.pending ?? 0, sendingHere: s.sendingHere === true, leaseHolder: s.leaseHolder ?? null, teammatesOnline: s.teammatesOnline ?? 0, cloud: s.cloud ?? { lastOk: null, error: null } };
    },
    localApi: (method, path, body, caller) => r.localApi(method, path, body, caller),
    retrySync: () => void r.retrySync().catch(() => {}),
    startSignIn: () => void r.startSignIn().catch(() => {}),
    cancelSignIn: () => void r.cancelSignIn().catch(() => {}),
    signOut: () => r.signOut(),
    finish: () => {
      windowStarted = true;
      r.windowStarted();
      if (readyHeld || r.status().launch?.step === "ready") setLaunch({ step: "ready" });
    },
    stop: async () => r.stop(),
  });
  const side = rust ? rustSide(rust) : await windowSide();

  // ------------------------------------------------------------ background jobs
  // The worker's packages reach DNS and the pinned fetch through the shell (platform-net.ts, net.rs), and read their
  // settings from process.env (node-globals.ts): this window's keys now, the engine's settings when it registers.
  useWindowNet();
  if (config.netCheck) void netCheck((line) => console.log(line));
  // Journeys' settings (SUPABASE_URL, its key, UNSUBSCRIBE_SECRET, APP_URL) go together, so they come with the engine's.
  const workerEnv = (): Record<string, string> => ({ CONNECTIONS_KEY: side.team()?.connectionsKey ?? keys.connectionsKey, CLIMBOS_DATA_DIR: config.dataDir });
  const workerTasks = config.workerTasks !== false;
  // The team budget for paid calls made here (local compute phase 1, compute/budget.ts): the engine has its own
  // client for its share; both reserve from the same ledger in the relay.
  const budget = new RelayBudget({ team: () => side.team(), relayUrl: () => side.relayUrl(), capOf: (p) => windowDatabase(db).asService((q) => teamCap(q, p)), fetchImpl: netFetch, log: log("budget") });
  setTeamBudget(budget);
  // Manual runs (enrich_now, intent_check_now) wait while this Mac's background work is paused in Admin › Devices (as
  // the engine's compute/index.ts does for its own).
  setRunGate({
    paused: async () => {
      const id = side.team()?.deviceId;
      if (!id) return null;
      const c = await controlsFor((sql, params) => db.query(sql, params) as never, id).catch(() => null);
      if (!c?.paused) return null;
      return c.teamPaused ? "Background work is paused for the whole team in Admin › Devices." : "Background work is paused on this Mac in Admin › Devices.";
    },
  });
  const budgetRetry = setInterval(() => void budget.retryUndelivered(), 60_000);
  // The page reader, the local models and DuckDB through the shell (step 4), built once on first use.
  let services: Promise<ShellServices> | null = null;
  const shellServices = () => (services ??= import("./services").then((m) => m.windowShellServices({ db, dataDir: config.dataDir, env: () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}, log: (line) => console.log(line), relay: () => budget, deviceId: () => side.team()?.deviceId ?? null, notify: async (n) => void (await shell.bridgeEvent({ topic: "notify", title: n.title, body: n.body, link: n.link })) })));
  // Website events and outreach unsubscribes from the relay (stage 5): pulled here, by the runner's cron on the Mac
  // holding the sending lease; Admin › Websites' endpoints answer here too (localApi), so there is one puller.
  const jobLog = createLog({ level: "info", write: (line) => console.log(`[jobs] ${line}`) });
  const sites = siteIntent({ db: windowDatabase(db), relay: new HttpSiteRelay(() => side.team(), () => side.relayUrl(), netFetch), log: jobLog, pulls: () => side.holdsLease(), relayUrl: () => side.relayUrl() });
  const links = outreachLinks({ db: windowDatabase(db), log: jobLog, team: () => side.team(), relayUrl: () => side.relayUrl(), fetchImpl: netFetch });
  // The links outreach email carries; worked out now and again every few minutes (the pull refreshes them too).
  void links.refresh().catch(() => null);
  const linksTimer = setInterval(() => void links.refresh().catch(() => null), 5 * 60_000);
  const ownTasks = (): Record<string, Task> => ({ ...(sites.tasks as Record<string, Task>), ...(links.tasks as Record<string, Task>) });
  await parkAt("worker_tasks");
  let native = { ...(await windowTasks(db, log("jobs"), { env: workerEnv(), worker: workerTasks, services: shellServices, unsubscribeLinks: links.links })), ...ownTasks() };
  // The worker environment goes to the Rust tasks too (src-tauri/src/tasks), which read the same settings and keys.
  const handEnv = (env: Record<string, string>) => {
    setProcessEnv(env);
    void shell.setTaskEnv(env).catch(() => {});
  };
  if (workerTasks) handEnv(workerEnv());

  const engineJobs = { tasks: new Set<string>(), run: null as null | ((name: string, payload: unknown, job: Record<string, unknown>, signal: AbortSignal) => Promise<void>) };
  const tasks = new Proxy({} as Record<string, Task>, {
    get(_t, name: string) {
      if (native[name]) return native[name];
      if (engineJobs.tasks.has(name) && engineJobs.run) {
        const run = engineJobs.run;
        return (payload: unknown, helpers: { job: Record<string, unknown>; abortSignal: AbortSignal }) => run(name, payload, helpers.job, helpers.abortSignal);
      }
      return undefined;
    },
  });
  let jobs: JobRunnerCore | null = null;
  runningJobs = () => jobs?.list().map((j) => j.task) ?? [];
  let extraCrontab: string[] = [];
  let taskCheckQueued = false;
  const startJobs = async () => {
    await jobs?.stop().catch(() => {});
    jobs = new JobRunnerCore(db, tasks, { info: (m, meta) => console.log(`[jobs] ${m} ${JSON.stringify(meta ?? {})}`), warn: (m, meta) => console.warn(`[jobs] ${m} ${JSON.stringify(meta ?? {})}`), error: (m, meta) => console.error(`[jobs] ${m} ${JSON.stringify(meta ?? {})}`) }, {
      // CRONTAB is one string of lines.
      crontab: [...CRONTAB.split("\n"), ...sites.crontab, ...links.crontab, ...extraCrontab],
      concurrency: 4,
      // What fell due while climbOS was closed starts one at a time over the first minute, not all at launch.
      launch: { forMs: 60_000, gapMs: 1_500 },
      // Only kinds someone here can run: this window's own, and the engine's once it has registered them.
      // Kinds that can't run without a local model (topic refresh and rebuild load e5) wait out the first minutes
      // after launch, like the rest of the background model work (models/background-gate.ts).
      // Kinds the shell's Rust runner runs (native PostgreSQL only; on PGlite it doesn't run and they stay here).
      foreign: nativeDb ? (config.rustJobs ?? []) : [],
      claimable: () => {
        const early = Date.now() - launchedAt < BACKGROUND_AFTER_LAUNCH_MS;
        return [...new Set([...Object.keys(native), ...engineJobs.tasks])].filter((k) => !(early && (TASK_NEEDS[k] as { model?: string } | undefined)?.model));
      },
      cronEnabled: async () => {
        await side.leaseTick();
        return side.holdsLease();
      },
    });
    await jobs.start();
    await jobs.add("sweep_job_requests", {}, { jobKey: "sweep_job_requests", queue: QUEUES.maintenance });
  };
  await parkAt("jobs");
  if (config.jobs) await startJobs();

  // ------------------------------------------------------------ what the Node engine's /__climbos/ endpoints ask for
  async function localApi(method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown }> {
    if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
    // Admin › Websites: relay status and "Check now" (Owner and Admins; only the sending Mac pulls).
    if (path.startsWith("/__climbos/sites/")) {
      const r = await sites.api(method, path, body, async () => (await pg.as("authenticated", caller.claims, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true);
      if (r) return r;
    }
    // Settings › Team, sign-out, the sync center, the sync indicator and Admin › Devices.
    return (await side.localApi(method, path, body, caller)) ?? { status: 404, body: { message: "Not found." } };
  }

  side.finish();

  return {
    config,
    pg,
    gateway,
    auth,
    schema: () => schema,
    account: side.account,
    launch: () => launch,
    user: () => user,
    team: () => side.team(),
    personCaller: () => (user ? { role: "authenticated", claims: { sub: user.id, email: user.email, role: "authenticated", aud: "authenticated" } } : { role: "anon", claims: { role: "anon" } }),
    syncState: () => side.syncState(),
    status: () => ({
      launch,
      // Which database the window opened: the engine connects to native PostgreSQL itself, or goes through the window.
      db: nativeDb ? "native" : "pglite",
      user,
      // For the engine's relay calls (website events, unsubscribe links): the whole team, over the bridge only.
      ...side.facts(),
      sync: side.syncState(),
      keys: { secretKey: keys.secretKey, connectionsKey: side.team()?.connectionsKey ?? keys.connectionsKey, unsubscribeSecret: side.team()?.unsubscribeSecret ?? keys.unsubscribeSecret },
      relayUrl: side.relayUrl(),
      jobs: jobs?.list() ?? [],
    }),
    localApi,
    retrySync: () => side.retrySync(),
    startSignIn: () => side.startSignIn(),
    cancelSignIn: () => side.cancelSignIn(),
    signOut: () => side.signOut(),
    async registerEngineJobs(names, crontab, run, env) {
      for (const n of names) engineJobs.tasks.add(n);
      engineJobs.run = run;
      if (env) {
        // The engine's worker settings (APP_URL, provider keys…): the window's tasks are rebuilt with the same.
        const merged = { ...env, ...workerEnv() };
        native = { ...(await windowTasks(db, log("jobs"), { env: merged, worker: workerTasks, services: shellServices, unsubscribeLinks: links.links })), ...ownTasks() };
        if (workerTasks) handEnv(merged);
      }
      const here = Object.keys(native).sort();
      const there = names.filter((n) => !native[n]).sort();
      console.log(`[jobs] ${here.length} kinds run in this window, ${there.length} in the engine: ${there.map((n) => `${n} (${(TASK_NEEDS[n] as { why?: string } | undefined)?.why ?? "not moved yet"})`).join("; ")}`);
      const before = extraCrontab.join("\n");
      extraCrontab = crontab;
      if (config.jobs && before !== crontab.join("\n")) await startJobs();
      // Reloaded so RPC calls see functions the engine's modules created.
      schema = await loadSchema(db);
      if (config.runTasks && jobs && !taskCheckQueued) {
        taskCheckQueued = true;
        await queueTaskCheck(jobs, config.runTasks, [...new Set([...Object.keys(native), ...names])], (line) => console.log(line));
      }
    },
    jobs: () => jobs,
    async stop() {
      clearInterval(budgetRetry);
      clearInterval(linksTimer);
      setTeamBudget(null);
      await side.stop();
      await jobs?.stop().catch(() => {});
      await pg.close();
    },
  };
}

