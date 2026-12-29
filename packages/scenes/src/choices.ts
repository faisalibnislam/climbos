// The list a buyer in a battle starts from and comes back to: a name and an address for each website, in this buyer's own order. Every row is made alike.
// Names alone, when an address such as localhost:3000 would show whose website that is.
// No picture, no description, no number and no word on who asked, so nothing but the name speaks for anyone.
import { CHOICE_PATH, namesOf, namesOnly, type BattleSite } from "@climbos/engine";
import { doc } from "./doc.ts";
import { readableHost } from "./host.ts";
import { escape } from "./html.ts";
import type { Scene } from "./index.ts";

const CSS = `body{background:#f4f5f7}
main{max-width:640px;margin:0 auto;padding:32px 20px 48px}
h1{margin:0 0 16px;font-size:24px;line-height:1.25}
ul{list-style:none;margin:0;padding:0}
li{position:relative;margin:0 0 12px;padding:16px 18px;background:#fff;border:1px solid #dfe1e6;border-radius:10px}
a{font-size:18px;font-weight:600;line-height:1.3;text-decoration:none}
a::after{content:"";position:absolute;inset:0;border-radius:10px}
a:focus-visible{outline:2px solid transparent}
a:focus-visible::after{outline:auto -webkit-focus-ring-color}
p{margin:2px 0 0;font-size:15px;color:#5c6068}
`;
/** The longest path shown behind a host. A person sees no more of an address either. */
const MOST_PATH = 40;
/** An address as people see it: the host in its own letters, without www, and the part of it that is the website's. */
function address(url: string): string {
  if (!URL.canParse(url)) return url;
  const u = new URL(url), port = u.port ? `:${u.port}` : "";
  let path = u.pathname.replace(/(?<!\/)\/+$/, "");
  try { path = decodeURI(path); } catch { /* as it is */ }
  return `${readableHost(u.hostname.replace(/^www\./, ""))}${port}${path.length > MOST_PATH ? `${[...path].slice(0, MOST_PATH - 1).join("")}…` : path}`;
}

/** `sites` in the order this buyer gets them. A name leads to its place on this list and not to its address: the host opens the website there, by the rules for it. */
export function choicesScene(sites: readonly BattleSite[]): Scene {
  const names = namesOf(sites), bare = namesOnly(sites), rows = sites.map((s, n) => {
    const at = address(s.url), name = s.name.trim() ? names.get(s.id)! : at;
    return `<li><a href="${CHOICE_PATH}${n + 1}" dir="auto">${escape(name)}</a>${bare || name === at ? "" : `<p dir="auto">${escape(at)}</p>`}</li>`;
  });
  return { html: doc("Your list", CSS, `<main><h1>Your list</h1><ul>${rows.join("")}</ul></main>`), files: new Map() };
}
