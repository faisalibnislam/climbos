import type { ModelSwitches } from "@climbos/leads/models";
import type { ModelManager } from "./manager";
import type { LocalModelsService } from "./service";

// /__climbos/models for Admin › Local AI models (apps/web/src/app/admin/models):
//   GET    /__climbos/models                     -> this Mac's tier, models, downloads, switches, the router (`ai`) and the manager (`manager`)
//   POST   /__climbos/models/install {name}       -> starts a download (Owners and Admins)
//   POST   /__climbos/models/cancel               -> stops it (it resumes next time)
//   POST   /__climbos/models/remove {name}        -> deletes the model's files (refused while it is in use)
//   POST   /__climbos/models/switches {step: bool, …}
//   POST   /__climbos/models/ai {mode?, chain?, limits?}  -> the AI router's settings
//   POST   /__climbos/models/check                -> "Check now" for new versions and models
//   POST   /__climbos/models/recheck {name}       -> hashes the files again (SHA-256) and records the checksum
//   POST   /__climbos/models/gate {name}          -> re-runs the AI features' quality gate on this Mac
//   POST   /__climbos/models/switch {key}         -> switches to a candidate that passed (auto-update off)
//   POST   /__climbos/models/rollback {name}      -> puts the previous version back (within 7 days of a switch)
//   POST   /__climbos/models/policy {autoUpdate?, pauseOnMetered?, pauseOnBattery?}
//   POST   /__climbos/models/override {feature, model|null}  -> an Admin's model for one feature
// Members see everything but the team's Macs; only Owners and Admins change anything (canManage).
//
// Voice input for the assistant (anyone signed in: it reads only their own voice, on this Mac):
//   GET    /__climbos/models/voice                  -> { available, installed, download, size, error }
//   POST   /__climbos/models/voice/install          -> starts the speech model's download (once)
//   POST   /__climbos/models/voice/transcribe {audio: base64 16 kHz PCM16, partial} -> { text, ms, audioMs }

type Opts = {
  canManage: () => Promise<boolean>;
  actor?: () => string | null;
  ai?: { view(): Promise<unknown>; save(body: unknown): Promise<void> };
  manager?: ModelManager | null;
};

export async function modelsApi(models: LocalModelsService, method: string, path: string, body: unknown, opts: Opts): Promise<{ status: number; body: unknown }> {
  const view = async (extra: Record<string, unknown> = {}) => {
    const canManage = await opts.canManage();
    return {
      ...(await models.view()),
      canManage,
      ...(opts.ai ? { ai: await opts.ai.view() } : {}),
      ...(opts.manager ? { manager: await opts.manager.view(canManage) } : {}),
      ...extra,
    };
  };
  if (path === "/__climbos/models/voice" || path.startsWith("/__climbos/models/voice/")) return voiceApi(models, method, path, body);
  if (method === "GET" && path === "/__climbos/models") return { status: 200, body: await view() };
  if (method !== "POST") return { status: 405, body: { message: "Not allowed." } };
  if (!(await opts.canManage())) return { status: 403, body: { message: "Only Owners and Admins can change the local models." } };
  const b = (body ?? {}) as Record<string, unknown>;
  const actor = opts.actor?.() ?? null;
  const m = opts.manager ?? null;
  const name = String(b.name ?? "");
  try {
    if (path === "/__climbos/models/install") {
      models.install(name);
      return { status: 202, body: await view() };
    }
    if (path === "/__climbos/models/cancel") {
      await models.cancel();
      return { status: 200, body: await view() };
    }
    if (path === "/__climbos/models/remove") {
      const freed = m ? await m.remove(name) : await models.remove(name);
      return { status: 200, body: await view({ freed }) };
    }
    if (path === "/__climbos/models/ai" && opts.ai) {
      await opts.ai.save(b);
      return { status: 200, body: await view() };
    }
    if (path === "/__climbos/models/switches") {
      await models.setSwitches(b as Partial<ModelSwitches>);
      return { status: 200, body: await view() };
    }
    if (m) {
      if (path === "/__climbos/models/check") {
        const r = await m.check(actor ?? "admin");
        return { status: 200, body: await view({ found: r.found, errors: r.errors }) };
      }
      if (path === "/__climbos/models/recheck" || path === "/__climbos/models/gate") {
        if (!models.entry(name)) throw new Error("No such model.");
        // Hashing a big file or a quality check takes a while: started here, followed by the page's bar. An early
        // refusal (busy, not downloaded) still answers as an error.
        const run = path.endsWith("recheck") ? m.recheck(name, actor ?? "admin") : m.regate(name, actor ?? "admin");
        let failed: unknown = null;
        run.catch((e: unknown) => {
          failed = e;
        });
        await new Promise((r) => setTimeout(r, 30));
        if (failed) throw failed;
        return { status: 202, body: await view() };
      }
      if (path === "/__climbos/models/switch") {
        const r = await m.switchTo(String(b.key ?? ""), actor ?? "admin");
        return { status: 200, body: await view({ switched: r }) };
      }
      if (path === "/__climbos/models/rollback") {
        const r = await m.rollback(name, actor ?? "admin");
        return { status: 200, body: await view({ switched: r }) };
      }
      if (path === "/__climbos/models/policy") {
        await m.setPolicy(b as Record<string, boolean>, actor);
        return { status: 200, body: await view() };
      }
      if (path === "/__climbos/models/override") {
        const model = b.model === null || b.model === "" || b.model === undefined ? null : String(b.model);
        const r = await m.setOverride(String(b.feature ?? ""), model, actor);
        return { status: 200, body: await view({ warning: r.warning }) };
      }
    }
  } catch (e) {
    return { status: 400, body: { message: e instanceof Error ? e.message : String(e) } };
  }
  return { status: 404, body: { message: "Not found." } };
}

async function voiceApi(models: LocalModelsService, method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  if (method === "GET" && path === "/__climbos/models/voice") return { status: 200, body: models.speechStatus() };
  if (method !== "POST") return { status: 405, body: { message: "Not allowed." } };
  try {
    if (path === "/__climbos/models/voice/install") {
      models.installSpeech();
      return { status: 202, body: models.speechStatus() };
    }
    if (path === "/__climbos/models/voice/transcribe") {
      const audio = (body as { audio?: unknown } | null)?.audio;
      return { status: 200, body: await models.transcribe(typeof audio === "string" ? audio : "") };
    }
  } catch (e) {
    return { status: 400, body: { message: e instanceof Error ? e.message : String(e) } };
  }
  return { status: 404, body: { message: "Not found." } };
}
