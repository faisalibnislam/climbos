// The pictures of the made-up posts: photographs made for climbOS (../photos, no real people, places or brands), and small flat drawings for where none was lent.
// Every one is climbOS's own; nothing a person typed goes in.
import type { SceneFile } from "./index.ts";

/** Background, ground, main, dark and accent, one set per tone. The scene's word cards use the same six. */
export const TONES = [
  ["#dbe7ea", "#a9c1b4", "#6d8f86", "#33505a", "#e2a65a"],
  ["#f3e3cf", "#d9b48c", "#b9713f", "#5c3a28", "#7f9a6b"],
  ["#e3ead6", "#b4c79a", "#6f8f55", "#36492f", "#d98a5f"],
  ["#d9e1f0", "#9db2d3", "#5a78a8", "#2c3c5e", "#e8c37a"],
  ["#f0dcd9", "#d6a7a0", "#a85f5c", "#542f35", "#8aa7a0"],
  ["#e9e2ef", "#bfaed0", "#85699f", "#40304f", "#e3b45f"],
] as const;

type Tone = (typeof TONES)[number];
// Each sits in the middle of a 400 by 400 square, so it survives being cropped to a tall or a wide picture.
const DRAWN: Record<string, (p: Tone) => string> = {
  hills: (p) => `<circle cx="262" cy="140" r="26" fill="${p[4]}"/><path d="M150 290L272 168 420 290z" fill="${p[3]}"/><path d="M-30 290L142 158 270 290z" fill="${p[2]}"/><path d="M112 181l30-23 23 24-21 9-13-7z" fill="${p[0]}"/>`,
  sea: (p) => `<circle cx="258" cy="136" r="24" fill="${p[4]}"/><path d="M203 132v112h66z" fill="#fff"/><path d="M196 154v90h-48z" fill="${p[4]}"/><path d="M132 252h142l-24 34h-96z" fill="${p[3]}"/><path d="M-20 296q30-12 60 0t60 0 60 0 60 0 60 0 60 0 60 0 60 0v120H-20z" fill="${p[2]}"/>`,
  loaf: (p) => `<rect x="104" y="262" width="192" height="14" rx="5" fill="${p[3]}"/><path d="M122 262c-10-88 34-104 78-104s88 16 78 104z" fill="${p[2]}"/><path d="M158 184l18 40M194 176l16 42M230 180l14 38" stroke="${p[0]}" stroke-width="8" stroke-linecap="round"/>`,
  bowl: (p) => `<ellipse cx="200" cy="198" rx="84" ry="18" fill="${p[3]}"/><ellipse cx="200" cy="196" rx="70" ry="12" fill="${p[4]}"/><circle cx="178" cy="194" r="9" fill="#fff"/><circle cx="222" cy="198" r="7" fill="${p[1]}"/><path d="M116 200h168c0 54-36 82-84 82s-84-28-84-82z" fill="${p[2]}"/><path d="M178 160c-12-14 12-22 0-38M212 160c-12-14 12-22 0-38" stroke="${p[1]}" stroke-width="7" fill="none" stroke-linecap="round"/>`,
  mug: (p) => `<path d="M246 184h22a28 28 0 010 60h-22" fill="none" stroke="${p[2]}" stroke-width="14"/><rect x="134" y="164" width="116" height="116" rx="16" fill="${p[2]}"/><rect x="134" y="208" width="116" height="22" fill="${p[4]}"/><path d="M172 146c-12-12 12-20 0-34M208 146c-12-12 12-20 0-34" stroke="${p[1]}" stroke-width="7" fill="none" stroke-linecap="round"/>`,
  plant: (p) => `<path d="M200 226c-4-50-54-58-66-98 46-2 74 32 68 84z" fill="${p[2]}"/><path d="M200 226c0-62 34-84 72-88 2 48-26 80-70 84z" fill="${p[3]}"/><path d="M200 226c-22-46-14-86 4-118 22 34 20 74 0 118z" fill="${p[1]}"/><path d="M152 222h96l-13 64h-70z" fill="${p[4]}"/>`,
  bike: (p) => `<g fill="none" stroke-width="8"><circle cx="142" cy="244" r="40" stroke="${p[3]}"/><circle cx="262" cy="244" r="40" stroke="${p[3]}"/><path d="M142 244l32-64h66l22 64M174 180l26 64h-58M200 244l40-64M240 180l-6-22h24M162 172h26" stroke="${p[2]}" stroke-linejoin="round" stroke-linecap="round"/></g><circle cx="200" cy="244" r="9" fill="${p[4]}"/>`,
  house: (p) => `<rect x="130" y="186" width="140" height="100" fill="${p[2]}"/><path d="M112 192l88-72 88 72z" fill="${p[3]}"/><rect x="184" y="224" width="34" height="62" fill="${p[4]}"/><rect x="144" y="208" width="26" height="28" fill="${p[0]}"/><rect x="232" y="208" width="26" height="28" fill="${p[0]}"/>`,
  books: (p) => `<rect x="118" y="254" width="164" height="30" rx="4" fill="${p[3]}"/><rect x="132" y="222" width="140" height="30" rx="4" fill="${p[2]}"/><rect x="122" y="192" width="132" height="28" rx="4" fill="${p[4]}"/><path d="M150 188l14-58 28 7-13 51z" fill="${p[1]}"/><path d="M140 269h70M150 237h50" stroke="${p[0]}" stroke-width="5"/>`,
  cake: (p) => `<rect x="112" y="272" width="176" height="12" rx="5" fill="${p[3]}"/><rect x="132" y="196" width="136" height="76" rx="8" fill="${p[2]}"/><path d="M132 206q0-22 22-22h92q22 0 22 22c0 18-22 18-23 0-1 18-22 18-23 0-1 26-22 26-23 0-1 18-22 18-23 0-1 22-22 22-22 0-1 16-22 16-22 0z" fill="#fff"/><rect x="195" y="144" width="10" height="40" fill="${p[4]}"/><path d="M200 120c10 12 8 22 0 22s-10-10 0-22z" fill="${p[4]}"/>`,
  lamp: (p) => `<path d="M160 122h80l30 78H130z" fill="${p[4]}"/><path d="M130 200h140l22 86H108z" fill="#fff" opacity=".45"/><rect x="195" y="200" width="10" height="74" fill="${p[3]}"/><rect x="164" y="272" width="72" height="13" rx="6" fill="${p[3]}"/>`,
  tent: (p) => `<path d="M100 284l100-150 100 150z" fill="${p[2]}"/><path d="M200 134l38 150h-76z" fill="${p[3]}"/><path d="M200 174l18 110h-36z" fill="${p[4]}"/><circle cx="118" cy="128" r="16" fill="#fff"/>`,
  desk: (p) => `<rect x="140" y="150" width="120" height="82" rx="7" fill="${p[3]}"/><rect x="150" y="160" width="100" height="62" fill="${p[0]}"/><path d="M160 206l22-20 18 12 36-28" stroke="${p[4]}" stroke-width="7" fill="none"/><path d="M124 240h152l12 14H112z" fill="${p[2]}"/><rect x="100" y="256" width="200" height="12" fill="${p[3]}"/>`,
  box: (p) => `<path d="M118 178l82-34 82 34-82 36z" fill="${p[4]}"/><path d="M118 178l82 36v76l-82-36z" fill="${p[2]}"/><path d="M282 178l-82 36v76l82-36z" fill="${p[3]}"/><path d="M159 161l82 35v26l-20 8v-26l-82-35z" fill="#fff" opacity=".7"/>`,
  van: (p) => `<path d="M104 170h116v92H104z" fill="${p[2]}"/><path d="M220 194h44l32 34v34h-76z" fill="${p[4]}"/><path d="M234 204h24l22 24h-46z" fill="${p[0]}"/><circle cx="144" cy="264" r="20" fill="${p[3]}"/><circle cx="254" cy="264" r="20" fill="${p[3]}"/><circle cx="144" cy="264" r="8" fill="${p[0]}"/><circle cx="254" cy="264" r="8" fill="${p[0]}"/>`,
};
export const DRAWINGS = Object.keys(DRAWN);

let lent: (name: string) => Uint8Array | null = () => null;
const kept = new Map<string, string>();
/** Gives the feed its photographs. This package reads no files, so whoever draws the feed lends them by name; without them it shows the drawings. */
export function lendPhotos(read: (name: string) => Uint8Array | null) { lent = read; kept.clear(); }
function photo(name: string): string {
  let data = kept.get(name);
  if (data === undefined) { const bytes = lent(name); kept.set(name, (data = bytes ? Buffer.from(bytes).toString("base64") : "")); }
  return data;
}

/** Where a post with several pictures looks at its one photograph: all of it, then closer, at each side in turn. */
const LOOKS = [[0, 0, 400], [20, 60, 270], [110, 70, 270], [60, 110, 270]] as const;

/**
 * A made-up post's picture, `shape` times as wide as it is tall. `frame` moves in on it a little, for the stills of a video, and `nth` is its place among a post's pictures.
 * A photograph sits inside the same kind of file as a drawing, so both are cropped the same way.
 */
export function pictureOf(what: { draw: string; tone: number; photo?: string }, shape = 1, frame = 0, nth = 0): SceneFile {
  const tone = TONES[(what.tone + nth) % TONES.length]!, by = Math.min(frame, 6) * 9, data = what.photo ? photo(what.photo) : "", [x, y, side] = data ? LOOKS[nth % LOOKS.length]! : [0, 0, 400];
  const inside = data
    ? `<image width="400" height="400" href="data:image/jpeg;base64,${data}"/>`
    : `<rect width="400" height="400" fill="${tone[0]}"/><rect y="262" width="400" height="138" fill="${tone[1]}"/>${DRAWN[what.draw]!(tone)}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${Math.round(1080 / shape)}" preserveAspectRatio="xMidYMid slice" viewBox="${x + by} ${y + by} ${side - 2 * by} ${side - 2 * by}">${inside}</svg>`;
  return { name: "picture.svg", mime: "image/svg+xml", bytes: new TextEncoder().encode(svg) };
}
