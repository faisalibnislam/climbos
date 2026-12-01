import type { ModelSwitches } from "@climbos/leads/models";
import type { LocalModelsService } from "./service";

// /__climbos/models for Admin › Settings (the web app's local-models panel):
//   GET    /__climbos/models                -> what's installed, this Mac's tier, a download in progress, the switches
//   POST   /__climbos/models/install {name}  -> starts a download (Owners and Admins)
//   POST   /__climbos/models/cancel          -> stops it (it resumes next time)
//   POST   /__climbos/models/remove {name}   -> deletes the model's files
//   POST   /__climbos/models/switches {step: bool, …}
//   POST   /__climbos/models/ai {mode?, chain?, limits?}  -> the AI router's settings (Owners and Admins)

export async function modelsApi(
  models: LocalModelsService,
  method: string,
  path: string,
  body: unknown,
  opts: { canManage: () => Promise<boolean>; ai?: { view(): Promise<unknown>; save(body: unknown): Promise<void> } },
): Promise<{ status: number; body: unknown }> {
  if (method === "GET" && path === "/__climbos/models") return { status: 200, body: { ...(await models.view()), canManage: await opts.canManage(), ...(opts.ai ? { ai: await opts.ai.view() } : {}) } };
  if (method !== "POST") return { status: 405, body: { message: "Not allowed." } };
  if (!(await opts.canManage())) return { status: 403, body: { message: "Only Owners and Admins can change the local models." } };
  const b = (body ?? {}) as Record<string, unknown>;
  try {
    if (path === "/__climbos/models/install") {
      models.install(String(b.name ?? ""));
      return { status: 202, body: await models.view() };
    }
    if (path === "/__climbos/models/cancel") {
      await models.cancel();
      return { status: 200, body: await models.view() };
    }
    if (path === "/__climbos/models/remove") {
      const freed = await models.remove(String(b.name ?? ""));
      return { status: 200, body: { ...(await models.view()), freed } };
    }
    if (path === "/__climbos/models/ai" && opts.ai) {
      await opts.ai.save(b);
      return { status: 200, body: { ...(await models.view()), ai: await opts.ai.view() } };
    }
    if (path === "/__climbos/models/switches") {
      await models.setSwitches(b as Partial<ModelSwitches>);
      return { status: 200, body: await models.view() };
    }
  } catch (e) {
    return { status: 400, body: { message: e instanceof Error ? e.message : String(e) } };
  }
  return { status: 404, body: { message: "Not found." } };
}
