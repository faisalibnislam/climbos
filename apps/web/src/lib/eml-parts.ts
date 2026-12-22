// What is kept of an .eml that was read. Apart from read-eml.ts, because the build never ends when a worker imports the file that starts it.
import type { Email } from "@climbos/email/parse";

export type Eml = Pick<Email, "subject" | "preview" | "fromName" | "fromAddress">;
/** What the worker answers. */
export type EmlAnswer = { eml: Eml } | { error: string };
/** Only the words: pictures inside an email stay where it was read. */
export const partsOf = ({ subject, preview, fromName, fromAddress }: Email): Eml => ({ subject, preview, fromName, fromAddress });
