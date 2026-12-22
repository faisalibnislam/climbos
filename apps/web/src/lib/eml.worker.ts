// Reads an .eml away from the page, so a large one never freezes it. Asked by read-eml.ts.
import { parseEml } from "@climbos/email/parse";
import { partsOf, type EmlAnswer } from "./eml-parts";

self.onmessage = async (e: MessageEvent<Uint8Array>) => {
  let answer: EmlAnswer;
  try { answer = { eml: partsOf(await parseEml(e.data)) }; } catch (error) { answer = { error: error instanceof Error ? error.message : "" }; }
  self.postMessage(answer);
};
