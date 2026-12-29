import { PAPER, type Device, type DocSheet, type Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { sheetsScene } from "./sheet.ts";

const CSS = `.sheet{max-width:816px;margin:0 auto}
.sheet:not(:has(>.drawn)){max-width:720px;padding:32px 24px}
.sheet:has(>.drawn)>.note{margin:12px}
.beside{display:grid;grid-template-columns:clamp(180px,22vw,260px) minmax(0,1fr)}
aside{min-width:0;padding:16px 10px;border-right:1px solid #dcdfe4;font-size:14px;line-height:20px}
aside [aria-current]{background:#eef1f5;color:#1d1f23}
`;
const PHONE = ".sheet:not(:has(>.drawn)){padding:20px 18px}\n";

/** A proposal or a short document, one page after another, with its contents. `sheets` are pages that are ready, drawn in place of what the subject holds. */
export const paperScene = (subject: Subject, files: SceneFile[], device: Device, sheets?: DocSheet[], say?: (text: string) => string): Scene => sheetsScene(subject, files, {
  noun: "page", thing: "document", at: (n) => (n === 1 ? PAPER.first : `${PAPER.page}${n}`), list: PAPER.contents, listName: "Contents", previous: "Previous page", next: "Next page",
  phone: device === "phone", beside: device === "desktop", css: device === "phone" ? CSS + PHONE : CSS,
}, sheets, say);
