// A profile under test, as a visitor sees it. It looks like no real network, and says nothing about the person or business that wasn't typed or uploaded.
import { cutText, graphemes, POST_LIMITS, PROFILE, readProfile, type Device, type Subject } from "@climbos/engine";
import { BLUE, doc, opens, pageFile } from "./doc.ts";
import { escape } from "./html.ts";
import type { Scene, SceneFile } from "./index.ts";
import { shown } from "./picture.ts";

const CUT = 150;
// Every block of typed text clips what is inside, so no text (stacked accents, a turned reading direction) can reach a button.
const CSS = `body{background:#f4f5f7}
.bar{background:#fff;border-bottom:1px solid #e4e6ea;padding:14px 20px}
.bar b{display:block;max-width:720px;margin:0 auto;font-size:17px;font-weight:600}
.page{max-width:760px;margin:0 auto;padding:20px 20px 48px}
.card{padding:24px;background:#fff;border:1px solid #e4e6ea;border-radius:12px}
.who{display:grid;grid-template-columns:104px minmax(0,1fr);gap:20px}
.face{display:flex;align-items:center;justify-content:center;width:104px;height:104px;border-radius:12px;background:#dfe3ea;color:#3a3d42;font-size:34px;font-weight:600;object-fit:cover;overflow:hidden}
h1{margin:0;font-size:26px;line-height:1.3}
.t{overflow:hidden;contain:paint}
.small{color:#5b6068;font-size:15px}
.bio{margin:12px 0 0;white-space:pre-line}
.facts{display:flex;flex-wrap:wrap;gap:4px 20px;margin-top:12px;font-size:15px}
.facts>*{min-width:0}
.facts b{font-weight:600}
.do{display:flex;gap:8px;margin-top:20px}
.do a{flex:1;padding:10px 12px;border:1px solid #cfd3d9;border-radius:8px;background:#fff;color:#1d1f23;font-weight:600;text-align:center;text-decoration:none}
.do a:first-child{border-color:${BLUE};background:${BLUE};color:#fff}
h2{margin:28px 0 12px;font-size:17px}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.grid a{display:block;aspect-ratio:1;border:1px solid #e4e6ea;border-radius:8px;overflow:hidden;text-decoration:none}
.grid img{width:100%;height:100%;object-fit:cover}
.gone{display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-height:96px;padding:8px;background:#e9ebef;color:#5b6068;font-size:14px;text-align:center}
.posts a{display:block;margin:0 0 12px;padding:16px 20px;background:#fff;border:1px solid #e4e6ea;border-radius:12px;color:#1d1f23;text-decoration:none;white-space:pre-line}
.posts em{color:${BLUE};font-style:normal}
.alone{margin:0 0 20px}
.alone p{margin:0;white-space:pre-line}
.alone img{margin:0 auto}
`;
const PHONE = `.bar{padding:12px 16px}
.page{padding:12px 12px 32px}
.card{padding:16px}
.who{grid-template-columns:72px minmax(0,1fr);gap:14px}
.face{width:72px;height:72px;font-size:24px}
h1{font-size:21px}
.grid{gap:6px}
`;

/** The first letters of the first and last word of a name. */
function initials(name: string): string {
  const words = name.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, "")).filter(Boolean), ends = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
  return ends.map((w) => cutText(w, 1).toUpperCase()).join("");
}

export function profileScene(subject: Subject, files: SceneFile[], device: Device): Scene {
  const p = readProfile(subject), out = new Map<string, SceneFile>(), css = CSS + (device === "phone" ? PHONE : "");
  /** A picture's address in the scene, or null when it can't be shown. A file's own name is never part of it. */
  const picture = (f: Subject["files"][number] | null): string | null => {
    const file = f && files.find((x) => x.name === f.name && x.from === undefined && !x.late);
    if (!file || !shown(file)) return null;
    const path = `/f/i/${subject.files.indexOf(f) + 1}`;
    out.set(path, file);
    return path;
  };
  const back = `<a class="btn" href="${PROFILE.page}">Back to the profile</a>`;
  const stop = (path: string, title: string, words: string) => out.set(path, pageFile(doc(title, css, `<main class="done"><p dir="auto">${words}</p>${back}</main>`)));
  const alone = (path: string, title: string, inside: string) => out.set(path, pageFile(doc(title, css, `<main class="page"><div class="card alone">${inside}</div>${back}</main>`)));
  const text = (tag: string, cls: string, words: string) => (words ? `<${tag} class="${cls}" dir="auto">${escape(words)}</${tag}>` : "");
  const name = p.name || p.handle || "Profile", called = `<bdi>${escape(name)}</bdi>`;

  const face = picture(p.avatar), long = graphemes(p.bio) > CUT;
  const bio = p.bio ? `<p class="t bio" dir="auto">${escape(long ? `${cutText(p.bio, CUT).trimEnd()}…` : p.bio)}${long ? ` <a href="${PROFILE.more}">more</a>` : ""}</p>` : "";
  if (long) alone(PROFILE.more, name, text("p", "t", p.bio));
  // An address that can't be read is shown as typed.
  const to = opens(p.link) || p.link, link = to ? `<a class="t" href="${PROFILE.link}" dir="auto">${escape(to)}</a>` : "";
  if (to) stop(PROFILE.link, "Link", `This opens <bdi>${escape(to)}</bdi>. In this study it goes no further.`);
  const followers = p.followers && (/\p{L}{3}/u.test(p.followers) ? p.followers : `${p.followers} followers`);
  stop(PROFILE.follow, "Followed", `You followed ${called}.`);
  stop(PROFILE.message, "Message", `This opens a message to ${called}. In this study it goes no further.`);

  // Pictures for a photo profile and typed posts for the others. With none of its own kind, a profile shows the other.
  const pictures = p.pictures.length > 0 && (p.style === "photo" || !p.posts.length), cut = POST_LIMITS[p.style].cut;
  const latest = pictures
    ? p.pictures.map((f, i) => {
      const src = picture(f), n = i + 1, drawn = src ? `<img decoding="sync" src="${src}" alt="Post ${n}">` : `<span class="gone">Picture not shown</span>`;
      alone(`${PROFILE.post}${n}`, `Post ${n}`, drawn);
      return `<a href="${PROFILE.post}${n}">${drawn}</a>`;
    })
    : p.posts.map((words, i) => {
      const n = i + 1, over = graphemes(words) > cut;
      alone(`${PROFILE.post}${n}`, `Post ${n}`, text("p", "t", words));
      return `<a class="t" href="${PROFILE.post}${n}" dir="auto">${escape(over ? `${cutText(words, cut).trimEnd()}…` : words)}${over ? " <em>more</em>" : ""}</a>`;
    });
  const posts = latest.length ? `<h2>Latest posts</h2><section class="${pictures ? "grid" : "posts"} own">${latest.join("")}</section>` : "";

  // The name and description, and the posts, are the profile itself (.own, for the audit; no rule may use it). The buttons are the scene's.
  const facts = followers || link ? `<div class="facts">${text("b", "t", followers)}${link}</div>` : "";
  const who = `<div class="who">${face ? `<img decoding="sync" class="face" src="${face}" alt="Profile picture">` : `<span class="face" aria-hidden="true">${escape(initials(name))}</span>`}<div class="own">${text("h1", "t", name)}${text("div", "t small", p.handle === name ? "" : p.handle)}${text("div", "t small", p.category)}${bio}${facts}</div></div>`;
  const body = `<header class="bar"><b>Profile</b></header><main class="page"><div class="card">${who}<div class="do"><a href="${PROFILE.follow}">Follow</a><a href="${PROFILE.message}">Message</a></div></div>${posts}</main>`;
  return { html: doc(name, css, body), files: out, read: PROFILE.page, message: ".own" };
}
