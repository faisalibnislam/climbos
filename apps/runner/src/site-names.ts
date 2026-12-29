// What was measured in a saved copy, told with the website's own addresses. In the copy a page is /p/3, an address that isn't in it /gone/7 and a picture /f/12.webp, which would say nothing to whoever reads the report, or say something wrong.
import { NOTHING_ONCE } from "@climbos/engine";
import { NOTHING, SCENE_URL, type SavedCopy, type Scene } from "@climbos/scenes";

const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), SCENE = plain(SCENE_URL.slice(0, -1));
/** The most of an address that is shown inside a line. */
const MOST = 90;
/** An address of the copy, whole or from its own root. What stands in the middle of another address is the website's own. */
const INNER = new RegExp(`${SCENE}(?:/(?:(?:p|gone)/\\d+)?)?|(?<![\\w.:/-])/(?:p|gone)/\\d+(?![\\w/-])`, "g"), HOME = /(?<=\b(?:href|action)="|” to )\/(?=["?#]|$)/g;
/** Pieces of HTML are cut at a length, and half an address is another page's. */
const CUT = new RegExp(`(=")(?:/(?:(?:p|g|go|gon|gone|f)(?:/[\\w-]*(?:\\.\\w*)?)?)?|${SCENE}[^"]*|#(?:${[NOTHING, NOTHING_ONCE].map((n) => [...n.slice(1)].reduceRight((rest, x) => `(?:${plain(x)}${rest})?`, "")).join("|")}))…?$`);
const FILE = /(?<=[("'(;=\s,]|^)\/f\/[\w-]+\.\w+/g, HELD = /(\b(?:src|srcset|href)=")[^"]*\/f\/[^"]*"/g;

/** `known` says which address of the website one of the copy's stands for. What comes back holds everything that went in, with its words changed. */
export function siteNames(copy: SavedCopy, known: NonNullable<Scene["copy"]>): <T>(x: T) => T {
  const files = copy.files.filter((f) => f.path.startsWith("/f/")).map((f) => plain(f.path.slice(3))), own = new URL(copy.url).host.replace(/^www\./, "");
  const picture = files.length ? new RegExp(`^(?:${files.join("|")})(?=: | \\()`) : /^(?!)/, alone = new RegExp(`^${SCENE}/f/\\S+$`);
  /** From the website's own root when it is one of its pages, as its links are mostly written. */
  const short = (inner: string) => { const { url } = known.at(new URL(inner, SCENE_URL).href), u = new URL(url), at = u.host.replace(/^www\./, "") === own ? u.pathname + u.search + u.hash : url; return at.length > MOST ? `${at.slice(0, MOST)}…` : at; };
  const say = (s: string) => s.replace(CUT, "$1…").replace(picture, "A picture").replaceAll(NOTHING, "#").replaceAll(NOTHING_ONCE, "#").replace(HELD, '$1…"').replace(FILE, "…")
    .replace(INNER, (at) => (at.startsWith("/") ? short(at) : known.at(at).url)).replace(HOME, () => short("/"));
  /** A selector goes without the names of files, and without the end of an address, by which it says one link from another. */
  const select = (s: string) => say(s.replace(/\[(?:src|srcset)[$^*]?="(?:[^"\\]|\\.)*"\]/g, "").replace(/(\[href\$=")\d+(?=#)/g, "$1"));
  const walk = (x: unknown, key = ""): unknown => typeof x === "string" ? (key === "selector" ? select(x) : say(x))
    : Array.isArray(x) ? x.filter((y) => typeof y !== "string" || !alone.test(y)).map((y) => walk(y))
    : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, k)])) : x;
  return <T>(x: T) => walk(x) as T;
}
