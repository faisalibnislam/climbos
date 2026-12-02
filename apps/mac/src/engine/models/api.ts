import { SPEECH_MODEL, type ModelSwitches } from "@climbos/leads/models";
import type { ModelManager } from "./manager";
import type { LocalModelsService } from "./service";

// /__climbos/models for Admin › Local AI models (apps/web/src/app/admin/models):
//   GET    /__climbos/models                     -> this Mac's tier, models, downloads, switches, the router (`ai`) and the manager (`manager`)
//   POST   /__climbos/models/install {name}       -> starts a download (Owners and Admins), ahead of background work;
//                                                    behind another person's request it waits its turn (view().downloads)
//   POST   /__climbos/models/cancel {name?}       -> stops that download (waiting or running) or the one running (it resumes next time)
//   POST   /__climbos/models/remove {name}        -> deletes the model's files (refused while it is in use); remembered on this Mac
//   POST   /__climbos/models/remove-previous {name} -> deletes the version kept for rollback
//   POST   /__climbos/models/remove-candidate {key} -> stops and deletes a trial (staged new version or model)
//   POST   /__climbos/models/retry-candidate {key}  -> Retry for a trial whose download stopped
//   POST   /__climbos/models/cleanup              -> deletes unfinished downloads and leftover files (not the one running)
//   POST   /__climbos/models/remove-unused        -> removes every model no feature uses in the current mode
//   POST   /__climbos/models/switches {step: bool, …}
//   POST   /__climbos/models/ai {mode?, chain?, limits?}  -> the AI router's settings
//   POST   /__climbos/models/install-recommended  -> "Download recommended": every recommended model not here yet, in line, ahead of background work
//   POST   /__climbos/models/check                -> "Check now" for new versions and models
//   POST   /__climbos/models/recheck {name}       -> hashes the files again (SHA-256) and records the checksum
//   POST   /__climbos/models/gate {name}          -> re-runs the AI features' quality gate on this Mac
//   POST   /__climbos/models/switch {key}         -> switches to a candidate that passed (auto-update off)
//   POST   /__climbos/models/rollback {name}      -> puts the previous version back (within 7 days of a switch)
//   POST   /__climbos/models/policy {autoUpdate?, autoDownload?, pauseOnMetered?, pauseOnBattery?}
//   POST   /__climbos/models/override {feature, model|null}  -> an Admin's model for one feature
// Members see everything but the team's Macs; only Owners and Admins change anything (canManage).
//
// Voice input for the assistant (anyone signed in: it reads only their own voice, on this Mac):
//   GET    /__climbos/models/voice                  -> { available, installed, download, queued, size, error } (SpeechStatus)
//   POST   /__climbos/models/voice/install          -> starts the speech model's download (once), ahead of background work
//   POST   /__climbos/models/voice/cancel           -> stops it (waiting or running; it resumes where it stopped next time)
//   POST   /__climbos/models/voice/transcribe {audio: base64 16 kHz PCM16, partial} -> { text, ms, audioMs }

type Opts = {
  canManage: () => Promise<boolean>;
  actor?: () => string | null;
  /** The person's name or email, for "Removed by …". */
  actorName?: () => string | null;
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
  if (path === "/__climbos/models/voice" || path.startsWith("/__climbos/models/voice/")) return voiceApi(models, method, path, body, opts.manager ?? null);
  if (method === "GET" && path === "/__climbos/models") return { status: 200, body: await view() };
  if (method !== "POST") return { status: 405, body: { message: "Not allowed." } };
  if (!(await opts.canManage())) return { status: 403, body: { message: "Only Owners and Admins can change the local models." } };
  const b = (body ?? {}) as Record<string, unknown>;
  const actor = opts.actor?.() ?? null;
  const m = opts.manager ?? null;
  const name = String(b.name ?? "");
  const by = opts.actorName?.() ?? "an Admin";
  try {
    if (path === "/__climbos/models/install") {
      await m?.forgetRemoved(name);
      models.install(name, { priority: "person" });
      return { status: 202, body: await view() };
    }
    if (path === "/__climbos/models/cancel") {
      await models.cancel(typeof b.name === "string" && b.name ? b.name : undefined);
      return { status: 200, body: await view() };
    }
    if (path === "/__climbos/models/remove") {
      const freed = m ? await m.remove(name, by) : await models.remove(name);
      return { status: 200, body: await view({ freed }) };
    }
    if (m && path === "/__climbos/models/remove-previous") return { status: 200, body: await view({ freed: await m.removePrevious(name) }) };
    if (m && path === "/__climbos/models/remove-candidate") return { status: 200, body: await view({ freed: await m.removeCandidate(String(b.key ?? ""), by) }) };
    if (m && path === "/__climbos/models/retry-candidate") {
      await m.retryCandidate(String(b.key ?? ""));
      return { status: 202, body: await view() };
    }
    if (m && path === "/__climbos/models/cleanup") {
      const r = await m.cleanup(by);
      return { status: 200, body: await view({ freed: r.freed, cleaned: r.removed }) };
    }
    if (m && path === "/__climbos/models/remove-unused") {
      const r = await m.removeUnused(by);
      return { status: 200, body: await view({ freed: r.freed, removedModels: r.removed, refused: r.refused }) };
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
      if (path === "/__climbos/models/install-recommended") {
        const r = await m.downloadRecommended(actor ?? "admin");
        return { status: 202, body: await view({ queued: r.queued, queuedBytes: r.bytes, skipped: r.skipped }) };
      }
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

async function voiceApi(models: LocalModelsService, method: string, path: string, body: unknown, manager: ModelManager | null): Promise<{ status: number; body: unknown }> {
  if (method === "GET" && path === "/__climbos/models/voice") return { status: 200, body: models.speechStatus() };
  if (method !== "POST") return { status: 405, body: { message: "Not allowed." } };
  try {
    if (path === "/__climbos/models/voice/install") {
      // Someone asked for it: a removal remembered on this Mac no longer applies.
      await manager?.forgetRemoved(SPEECH_MODEL);
      models.installSpeech();
      return { status: 202, body: models.speechStatus() };
    }
    if (path === "/__climbos/models/voice/cancel") {
      await models.cancelSpeech();
      return { status: 200, body: models.speechStatus() };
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
