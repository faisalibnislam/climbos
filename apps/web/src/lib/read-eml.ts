// The subject line, sender and first words of an .eml, read in a worker: one of 10 MB would hold up the page, and its progress bar with it.
import type { Eml, EmlAnswer } from "./eml-parts";

/** Read by the page itself, where a worker can't start. What the page shows about it is drawn first. */
async function here(bytes: Uint8Array): Promise<Eml> {
  // A hidden page draws nothing, so a timer ends the wait there.
  await new Promise<void>((done) => { setTimeout(done, 100); if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(done)); });
  const { parseEml } = await import("@climbos/email/parse"), { partsOf } = await import("./eml-parts");
  return partsOf(await parseEml(bytes));
}
/** Fails when it can't be read as an email. */
export async function readEml(bytes: Uint8Array): Promise<Eml> {
  let worker: Worker;
  try { worker = new Worker(new URL("./eml.worker.ts", import.meta.url), { type: "module" }); } catch { return await here(bytes); }
  try {
    const answer = await new Promise<EmlAnswer | null>((done) => {
      worker.onmessage = (e: MessageEvent<EmlAnswer>) => done(e.data);
      // It didn't load, or broke. What an email itself does wrong comes back as an answer.
      worker.onerror = () => done(null);
      worker.postMessage(bytes);
    });
    if (!answer) return await here(bytes);
    if ("error" in answer) throw new Error(answer.error);
    return answer.eml;
  } finally { worker.terminate(); }
}
