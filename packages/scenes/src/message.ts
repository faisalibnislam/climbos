// A message on a phone: who sent it, its words in one bubble, and nothing to press. Nobody can answer it, so there is no box that looks as if they could.
import { type Subject } from "@climbos/engine";
import { doc } from "./doc.ts";
import { escape } from "./html.ts";
import type { Scene } from "./index.ts";

const CSS = `body{background:#f2f3f5}
header{position:sticky;top:0;display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid #dcdfe4;background:#fff}
header i{flex:none;display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:#dfe4ec;color:#3a4252;font-style:normal;font-weight:600}
header b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{max-width:640px;margin:0 auto;padding:20px 16px 48px}
time{display:block;margin:0 0 12px;color:#5b6270;font-size:13px;text-align:center}
.said{max-width:88%;width:fit-content;padding:10px 14px;border:1px solid #dcdfe4;border-radius:12px;background:#fff;white-space:pre-line;unicode-bidi:plaintext;text-align:start}
`;
export function messageScene(subject: Subject): Scene {
  const from = subject.fields.fromName?.trim() || "Somebody you know", letter = [...from][0]!.toUpperCase();
  return { html: doc("Message", CSS, `<header><i aria-hidden="true">${escape(letter)}</i><b dir="auto">${escape(from)}</b></header><main><time>Now</time><div class="said">${escape((subject.text ?? "").trim())}</div></main>`), files: new Map() };
}
