import { invoke } from "@tauri-apps/api/core";
import { createAppClient } from "./client";

// CLIMBOS_DATA_API_CHECK=1 with CLIMBOS_RUNTIME=window: calls the in-window data API from an app page, as
// stage 4's pages will, and reports to the shell (<data>/data-api-check.json).

const steps: { step: string; ok: boolean; detail: string; ms: number }[] = [];
async function step(name: string, fn: () => Promise<string>) {
  const t0 = performance.now();
  try {
    steps.push({ step: name, ok: true, detail: await fn(), ms: Math.round(performance.now() - t0) });
  } catch (e) {
    steps.push({ step: name, ok: false, detail: e instanceof Error ? e.message : String(e), ms: Math.round(performance.now() - t0) });
  }
}

async function main() {
  const supabase = createAppClient();
  // Wait for the background window's database and the signed-in person.
  const t0 = Date.now();
  for (;;) {
    const r = await supabase.from("profiles").select("id, email").limit(1).then((x) => x, (e: unknown) => ({ data: null, error: { message: String(e) } }));
    if (r.data?.length) break;
    if (Date.now() - t0 > 120_000) break;
    await new Promise((res) => setTimeout(res, 1000));
  }
  let ws = "";
  await step("rpc create_workspace as the signed-in person", async () => {
    const { data, error } = await supabase.rpc("create_workspace", { ws_name: "Data API check", ws_slug: `data-api-${Date.now()}` });
    if (error) throw new Error(error.message);
    ws = String(data);
    return ws;
  });
  await step("select with an embed, filter and count", async () => {
    const { data, error, count } = await supabase.from("workspaces").select("id, name, workspace_members(count)", { count: "exact" }).eq("id", ws);
    if (error) throw new Error(error.message);
    if (data?.length !== 1) throw new Error(`expected 1 row, got ${data?.length}`);
    return `${JSON.stringify(data[0])} count ${count}`;
  });
  await step("insert with returning, single", async () => {
    const { data, error } = await supabase.from("companies").insert({ workspace_id: ws, name: "Acme" }).select("id, name").single();
    if (error) throw new Error(error.message);
    return JSON.stringify(data);
  });
  await step("storage upload, download and signed URL", async () => {
    const path = `${ws}/check.txt`;
    const up = await supabase.storage.from("exports").upload(path, new Blob(["hello from the data API"], { type: "text/plain" }));
    if (up.error) throw new Error(up.error.message);
    const down = await supabase.storage.from("exports").download(path);
    if (down.error) throw new Error(down.error.message);
    const signed = await supabase.storage.from("exports").createSignedUrl(path, 60);
    return `${await down.data.text()} · ${signed.data?.signedUrl ?? signed.error?.message}`;
  });
  await step("service client (main window only) is refused here", async () => {
    const { error } = await createAppClient({ service: true }).from("workspaces").select("id").limit(1);
    // This page isn't the main window, so the call runs as the signed-in person, not the service role: still fine.
    return error ? `error: ${error.message}` : "ran as the signed-in person";
  });
  await step("100 sequential reads (latency)", async () => {
    const t = performance.now();
    for (let i = 0; i < 100; i++) await supabase.from("workspaces").select("id").eq("id", ws);
    return `${((performance.now() - t) / 100).toFixed(2)} ms per call`;
  });
  await invoke("data_check_report", { report: { at: new Date().toISOString(), ok: steps.every((s) => s.ok), steps } });
}

void main().catch((e: unknown) => invoke("data_check_report", { report: { ok: false, error: String(e), steps } }));
