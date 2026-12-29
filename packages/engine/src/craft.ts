// The small faults people notice and nobody reports: a picture that doesn't load, words cut off, "{{first_name}}", a Buy link that goes nowhere.
// Measured in the page and in what its server sends, without Claude. All of it is shown and none is graded, so old and new grades still mean the same.
import { sameSite } from "./audit.ts";
import { cutUnits } from "./post.ts";
import { otherTongue, tongueOf } from "./tongue.ts";
import type { Check, CheckArea, CheckResult, Place } from "./types.ts";

/** One thing found, and where. */
export type Spot = { say: string; selector: string; snippet: string };
/** What one page shows on one kind of screen. Every list holds a few examples; `n` is how many there were and `of` how many were looked at. */
export type CraftPage = {
  url: string; title: string; description: string; canonical: string; lang: string; /** The language most of the text is in, when it isn't the one the page names. */ other: string;
  icon: boolean; iconUrl: string; shareImage: string | null; /** Pieces of structured data nobody can read. */ badData: number; /** Links to a privacy page. */ privacy: boolean; /** Asks for an email address, a phone number or a password. */ asks: boolean; english: boolean;
  /** Scripts and styles that must arrive first, by what the server sent. */ blocking: number; /** Pictures far down that load at once. */ notLazy: number;
  found: Record<string, { n: number; of: number; spots: Spot[] }>;
  /** Pictures as they are shown, to hold against the size of their files. */
  pictures: { url: string; natural: number; shown: number }[];
  /** The start of its words, to tell their language by. */ sample?: string;
};
/** One file the pages asked for. `size` is what came over the line, 0 when nobody said. `packed`: compressed. `kept`: the browser may keep it for an hour or more. */
export type FileSeen = { url: string; status: number; kind: string; size: number; packed: boolean; kept: boolean };
export type Craft = {
  desktop: CraftPage[]; phone: CraftPage[]; files: FileSeen[];
  /** Text over pictures, held against a picture of the page without its letters. */
  over?: { looked: number; faint: Spot[] };
  /** How many pixels the home page is too wide at each width, and what sticks out. */
  widths?: { width: number; over: number; spot: Spot | null }[];
  /** How much of the screen the bars and boxes that stay in place cover, 0 to 1. */
  covers?: { device: "desktop" | "phone"; share: number; names: string[] }[];
  /** Missing when the page looks the same to someone who uses dark mode. */
  dark?: { light: number; faint: number; of: number; examples: string[] };
  /** What still moves by itself for someone who asked for less motion. */
  still?: { n: number; names: string[] };
  /** Links without an address, pressed: which did nothing. */
  pressed?: { tried: number; dead: Spot[] };
  /** What the server says to an address that doesn't exist, and whether that page leads back. */
  missing?: { status: number; home: boolean };
  /** The other ways to type the address. */
  ways?: { typed: string; opens: boolean; same: boolean }[];
  /** Days until the certificate runs out. */
  certificate?: number;
  /** Whether the pictures named for a shared link and for the browser's tab are there. */
  named?: { what: "share" | "icon"; url: string; status: number }[];
};

/** Slips that are never right in English. A word that is right in one country and wrong in another isn't here. */
const MISSPELT = "accomodate accomodation acheive accross adress agressive alot amature apparantly arguement assasination basicly beautifull becuase begining beleive buisness calender catagory cemetary commited comittee completly concious copywrite definately definetly desparate dissapear dissapoint embarass enviroment equiptment excellant existance experiance familar finaly foriegn fourty freind garantee goverment gaurantee guarentee happend immediatly independant intresting knowlege liason libary lisence maintainance managment neccessary necesary noticable ocassion occassion occured occurence parrallel payed peice persistant posession prefered priviledge proffesional publically recieve recieved reccomend recomend refered relevent religous remeber resturant rythm seperate seperately shiping sieze similiar succesful successfull suprise tommorow tommorrow tounge truely unforseen unfortunatly untill usefull vaccum wierd wich writting".split(" ");
/** Blanks for a name or a company, as mail tools write them. In an email that is still to be sent they belong there. */
const BLANKS = String.raw`\{\{[^{}]{1,40}\}\}|\$\{[\w.]{1,40}\}|<%=?[^%]{1,40}%>|%%[A-Z][A-Z_]{2,30}%%|\*\|[A-Z_:]{3,30}\|\*|\[(?:insert|your|add|enter) [^\]]{2,40}\]`;
const FILLER = String.raw`lorem ipsum|dolor sit amet|\[object Object\]|\b(?:your (?:headline|title|text|heading|subheading) (?:goes )?here|add your (?:text|title|heading) here|this is a (?:sample|dummy) text|share information about your brand with your customers|pair text with an image|use this text to share)\b`;
/** What the page's script is given besides the year and the kind of screen. */
export const craftWords = { LEFT: `${FILLER}|${BLANKS}`, MISSPELT: MISSPELT.join("|") };

const ABOUT = String.raw`const about = (el, say) => ({say: say.replace(/\s+/g, ' ').trim().slice(0, 140), selector: path(el), snippet: (el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 110)});
const plainName = x => /^[A-Za-z_][\w-]{0,40}$/.test(x);
const path = el => { const out = []; for (let e = el; e && e.nodeType === 1 && out.length < 5; e = e.parentElement) { if (e.id && plainName(e.id)) { out.unshift('#' + e.id); break; } let p = e.tagName.toLowerCase(); const c = Array.from(e.classList).filter(plainName).slice(0, 2); if (c.length) p += '.' + c.join('.'); const up = e.parentElement; if (up) { const same = Array.from(up.children).filter(x => x.tagName === e.tagName); if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(e) + 1) + ')'; } out.unshift(p); if (e === document.body) break; } return out.join(' > '); };
const visible = el => { if (el.checkVisibility) return el.checkVisibility({opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true}); const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.05; };
const seen = el => { const r = el.getBoundingClientRect(); return r.width >= 3 && r.height >= 3 && visible(el); };
const short = (t, n = 50) => { t = String(t).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
`;

export const craftScripts = {
  /** Everything one page shows. Given `year`, `phone`, LEFT, MISSPELT and `parts`: the selector of the parts to look at, or nothing for the whole page. */
  page: `${ABOUT}${String.raw`return (async () => {
const found = {}, at = id => found[id] = found[id] || {n: 0, of: 0, spots: []}, of = id => { at(id).of++; }, hit = (id, el, say) => { const f = at(id); f.n++; if (f.spots.length < 6) f.spots.push(about(el, say)); };
const roots = parts ? Array.from(document.querySelectorAll(parts)) : null, inside = el => !roots || roots.some(r => r.contains(el)), q = s => Array.from(document.querySelectorAll(s)).filter(inside), say = el => short(el.getAttribute('aria-label') || el.innerText || el.title || (el.querySelector('img[alt]') || {}).alt || '');
const file = u => { if (/^data:/.test(u)) return 'A picture inside the page'; try { return decodeURIComponent(new URL(u, location.href).pathname.split('/').pop() || u).slice(-50); } catch (e) { return String(u).slice(-50); } };
/* The part of a box that isn't cut away by what it sits in. */
const cut = (r, el) => { let b = {l: r.left, t: r.top, r: r.right, b: r.bottom}; for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX !== 'visible' || s.overflowY !== 'visible' || (s.clipPath && s.clipPath !== 'none') || (s.clip && s.clip !== 'auto')) { const p = e.getBoundingClientRect(); b = {l: Math.max(b.l, p.left), t: Math.max(b.t, p.top), r: Math.min(b.r, p.right), b: Math.min(b.b, p.bottom)}; if (s.clip && s.clip !== 'auto') return null; } } return b.r - b.l > 2 && b.b - b.t > 2 ? b : null; };
const stays = el => { for (let e = el; e && e !== document.body; e = e.parentElement) if (/^(fixed|sticky)$/.test(getComputedStyle(e).position)) return true; return false; };

/* Pictures */
const waits = i => (i.complete && i.naturalWidth > 0 && i.naturalWidth <= 2 && i.naturalHeight <= 2) || ['data-src', 'data-srcset', 'data-lazy', 'data-lazy-src', 'data-original'].some(k => i.hasAttribute(k) && !(i.currentSrc || i.src).includes((i.getAttribute(k) || '?').split(/[\s,]/)[0]));
/* A picture that still stands in for another one isn't judged. */
const imgs = Array.from(document.images).filter(i => inside(i) && (i.currentSrc || i.getAttribute('src')) && !waits(i)), pictures = [], true_ = new Map();
/* With srcset the browser says how wide a picture is meant to be, not how wide its file is. The file says that itself. */
await Promise.race([new Promise(r => setTimeout(r, 1500)), Promise.all(imgs.filter(i => (i.srcset || i.closest('picture')) && i.complete && i.naturalWidth > 0).slice(0, 40).map(i => new Promise(done => { const f = new Image(); f.onload = () => { true_.set(i, f.naturalWidth); done(); }; f.onerror = done; f.src = i.currentSrc; })))]);
for (const i of imgs) {
  const src = i.currentSrc || i.src, vector = /\.svgz?([?#]|$)|^data:image\/svg/i.test(src), r = i.getBoundingClientRect(), s = getComputedStyle(i);
  if (!visible(i)) continue;
  if (i.complete && i.naturalWidth === 0) { if (vector) continue; of('pictures'); hit('pictures', i, file(src) + (i.alt ? ' (“' + short(i.alt, 40) + '”)' : '')); continue; }
  if (!i.complete || r.width < 3 || r.height < 3) continue;
  of('pictures'); of('altWords');
  if (i.alt && /^((img|image|dsc|photo|picture|screenshot|untitled)([\s_-]?\d+)?|.{0,60}\.(jpe?g|png|gif|webp|avif|svg))$/i.test(i.alt.trim())) hit('altWords', i, '“' + short(i.alt) + '”');
  if (vector || r.width < 60 || r.height < 40) continue;
  /* A picture that is only there for its colour, such as a soft glow, may be as small as it likes. */
  if (i.getAttribute('alt') !== '' && !i.closest('[aria-hidden=true]') && !/blur/.test(s.filter)) { const own = i.srcset || i.closest('picture') ? true_.get(i) : i.naturalWidth; if (own) of('sharp'); if (own && own < r.width * 0.6 && !/^(contain|none|scale-down)$/.test(s.objectFit)) hit('sharp', i, file(src) + ': ' + own + (own === 1 ? ' pixel' : ' pixels') + ' wide, shown at ' + Math.round(r.width)); }
  const n = k => parseFloat(s[k]) || 0, w = i.clientWidth - n('paddingLeft') - n('paddingRight'), h = i.clientHeight - n('paddingTop') - n('paddingBottom');
  of('stretched'); if (s.objectFit === 'fill' && w > 0 && h > 0 && Math.abs(w / h / (i.naturalWidth / i.naturalHeight) - 1) > 0.08) hit('stretched', i, file(src) + ': ' + i.naturalWidth + ' × ' + i.naturalHeight + ', shown at ' + Math.round(w) + ' × ' + Math.round(h));
  if (pictures.length < 60 && !/^data:/.test(src)) pictures.push({url: src.slice(0, 500), natural: true_.get(i) || i.naturalWidth, shown: Math.round(r.width)});
}

/* Text */
const texts = [], places = [document.body]; for (const e of document.querySelectorAll('*')) if (e.shadowRoot && places.length < 200) places.push(e.shadowRoot);
for (const place of places) { const tw = document.createTreeWalker(place, NodeFilter.SHOW_TEXT); while (tw.nextNode() && texts.length < 2500) { const node = tw.currentNode, el = node.parentElement, t = node.data.replace(/\s+/g, ' ').trim(); if (t.length < 2 || !el || !inside(el) || el.closest('script,style,noscript,template,textarea,svg') || !seen(el)) continue; texts.push({node, el, t, code: !!el.closest('pre,code,kbd,samp,[contenteditable=true]')}); } }
if (texts.length) at('words').of = texts.length;
const all = texts.map(x => x.t).join(' '), common = (all.match(/\b(the|and|you|your|with|for|this|from|our)\b/gi) || []).length, english = /^en/i.test(document.documentElement.lang) || common > Math.max(12, all.length / 120);
const left = new RegExp(LEFT, 'i'), wrong = new RegExp('\\b(' + MISSPELT + ')\\b', 'i'), twice = /(?:^|\s)(the|an|and|of|to|is|for|with|your|our|it|are|be|we|from|at)\s+\1(?=\s|[.,!?;:]|$)/i;
if (roots) { const had = new Set(); for (const x of texts.map(x => ({...x, px: Math.round(parseFloat(getComputedStyle(x.el).fontSize) * 10) / 10})).sort((a, b) => a.px - b.px)) { of('textSize'); if (x.px < 12 && !had.has(x.el) && !x.el.closest('sup,sub')) { had.add(x.el); hit('textSize', x.el, x.px + ' px: “' + short(x.t, 40) + '”'); } } }
const foot = [];
for (const x of texts) { if (x.code) continue; let m; const part = m => '“' + short(x.t.slice(Math.max(0, m.index - 20), m.index + m[0].length + 25), 70) + '”';
  if ((m = left.exec(x.t))) hit('leftovers', x.el, part(m));
  else if ((/^(undefined|NaN|null)$/.test(x.t) && !x.el.closest('table,dl')) || (m = /(?:[$€£]|\b(?:hello|hi|dear|welcome|price|total)[:,]?(?: is)?) ?(undefined|NaN)(?=$|[.,!%]|\s+(?:and|or|days?|items?|left)\b)/i.exec(x.t)) || (m = /\bInvalid Date\b/.exec(x.t))) hit('leftovers', x.el, m ? part(m) : '“' + x.t + '”');
  else if ((m = /\uFFFD|â€[™œ“”¦]|Ã[©¨¼¶¤±]|&(amp|nbsp|quot|rsquo|lt|gt|#0?39);/.exec(x.t))) hit('letters', x.el, part(m));
  /* A misspelled word that stands alone is a page showing a misspelling. */ if (english && (((m = wrong.exec(x.t)) && x.t.length > m[0].length + 3) || (m = twice.exec(x.t)))) hit('slips', x.el, '“' + m[0].trim() + '” in ' + part(m));
  if (x.el.closest('footer,[role=contentinfo]') || x.el.getBoundingClientRect().bottom + scrollY > document.documentElement.scrollHeight * 0.85) foot.push(x); }
/* The newest year beside a copyright sign at the end of the page. A licence or a photograph has a year of its own. */
if (foot.length) { let newest = 0, last = null, open = false; for (const x of foot) { const near = (x.el.innerText.length < 300 ? x.el.innerText : x.t).replace(/\s+/g, ' '); if (/licen[sc]e|lizenz|photo|foto|image by|picture by/i.test(x.t)) continue;
  for (const m of near.matchAll(/(?:©|\(c\)|copyright)[^\d]{0,20}((?:19|20)\d\d)(?:\s*[-\u2010-\u2015\u2212\/]\s*((?:19|20)\d\d|\d\d(?!\d)|\p{L}{3,}))?/giu)) { if (m[2] && /\D/.test(m[2])) open = true; const y = m[2] && !/\D/.test(m[2]) ? +(m[2].length === 2 ? m[1].slice(0, 2) + m[2] : m[2]) : +m[1]; if (y >= newest) { newest = y; last = [x.el, m[0]]; } } }
  if (last) { of('year'); if (!open && newest < year - 1) hit('year', last[0], '“' + short(last[1], 60) + '”'); } }
/* Cut off, and one text on top of another */
const boxes = [], range = document.createRange(), clipped = new Set();
for (const x of texts.slice(0, 900)) { const s = getComputedStyle(x.el), line = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2, hides = /hidden|clip/, e = x.el;
  const box = e.getBoundingClientRect(); /* A link to skip the menu waits out of sight on purpose. */
  if (!clipped.has(e) && s.animationName === 'none' && !e.title && !/^skip\b/i.test(x.t) && box.right > 0 && box.bottom + scrollY > 0 && cut(box, e.parentElement) && !e.closest('[aria-hidden=true],marquee') && e.clientWidth > 20 && e.clientHeight > 8) { range.selectNodeContents(x.node); const own = range.getBoundingClientRect(), wide = hides.test(s.overflowX) && own.right > box.right + 4 && s.textOverflow !== 'ellipsis' && !s.textIndent.startsWith('-'), up = e.parentElement, opens = [e.nextElementSibling, up && up.nextElementSibling, ...(up ? up.children : [])].some(c => c && c !== e && (c.matches('button,summary,a,[role=button],[aria-expanded]') || c.querySelector(':scope > button,:scope > [aria-expanded]'))), tall = !opens && hides.test(s.overflowY) && own.bottom > box.bottom + line * 0.6 && (!s.webkitLineClamp || s.webkitLineClamp === 'none'); if (wide || tall) { clipped.add(e); hit('cutText', e, '“' + short(x.t, 70) + '”'); } }
  if (stays(e) || e.closest('[aria-hidden=true]')) continue; range.selectNodeContents(x.node); for (const r of Array.from(range.getClientRects()).slice(0, 3)) { const b = cut(r, e); if (!b) continue; const less = (r.height - parseFloat(s.fontSize) * 0.72) / 2; if (less > 0) { b.t = Math.max(b.t, r.top + less); b.b = Math.min(b.b, r.bottom - less); } if (b.b - b.t > 2) boxes.push({...b, x}); } }
const clear = (el, top) => { for (let e = el; e && e !== top; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== 'none' || !/^(transparent|rgba\(\d+, \d+, \d+, 0\))$/.test(s.backgroundColor)) return false; } return true; };
/* Asks the page itself what lies at the point where two texts meet, from the top down, until both were met. */
let looks = 0; const both = (a, b, x, y) => { if (looks++ > 40) return false; const was = scrollY; scrollTo({top: Math.max(0, y + was - innerHeight / 2), behavior: 'instant'}); const under = document.elementsFromPoint(x, y + was - scrollY); scrollTo({top: was, behavior: 'instant'}); let left = [a, b];
  for (const e of under) { if (left.some(l => l === e || l.contains(e))) { left = left.filter(l => l !== e && !l.contains(e)); if (!left.length) return true; } const s = getComputedStyle(e); if (/^(IMG|VIDEO|CANVAS|IFRAME)$/.test(e.tagName) || s.backgroundImage !== 'none' || !/^(transparent|rgba\(\d+, \d+, \d+, 0(\.[0-4]\d*)?\))$/.test(s.backgroundColor)) return false; } return false; };
boxes.sort((a, b) => a.t - b.t); const told = new Set();
for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length && boxes[j].t < boxes[i].b - 4; j++) { const a = boxes[i], b = boxes[j]; if (a.x.el === b.x.el || a.x.el.contains(b.x.el) || b.x.el.contains(a.x.el) || told.has(a.x.el) || told.has(b.x.el)) continue;
  const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t); if (w < 6 || h < 5 || w * h < 0.35 * Math.min((a.r - a.l) * (a.b - a.t), (b.r - b.l) * (b.b - b.t))) continue;
  let top = a.x.el; while (top && !top.contains(b.x.el)) top = top.parentElement; if (!clear(a.x.el, top) || !clear(b.x.el, top) || !both(a.x.el, b.x.el, Math.max(a.l, b.l) + w / 2, Math.max(a.t, b.t) + h / 2)) continue; told.add(a.x.el); told.add(b.x.el); hit('overlap', b.x.el, '“' + short(a.x.t, 35) + '” and “' + short(b.x.t, 35) + '”'); }
/* Comfortable to read */
const blocks = new Set(); for (const x of texts) { let e = x.el; while (e && getComputedStyle(e).display === 'inline') e = e.parentElement; if (e && !x.code) blocks.add(e); }
for (const e of blocks) { const t = e.innerText.replace(/\s+/g, ' ').trim(); if (t.length < 200 || e.querySelector('p,li,div,table,ul,br+br')) continue; const s = getComputedStyle(e); if (/flex|grid/.test(s.display) || s.columnCount !== 'auto' || s.columnWidth !== 'auto' || /hidden|clip/.test(s.overflowY)) continue; const size = parseFloat(s.fontSize), line = s.lineHeight === 'normal' ? size * 1.2 : parseFloat(s.lineHeight), rows = Math.max(1, Math.round((e.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / line)), per = Math.round(t.length / rows); of('comfort');
  if (rows > 1 && per > 110) hit('comfort', e, 'Lines of about ' + per + ' letters: “' + short(t, 40) + '”'); else if (rows > 2 && line / size < 1.15) hit('comfort', e, 'Lines very close together: “' + short(t, 40) + '”'); else if (s.textTransform === 'uppercase' || (t === t.toUpperCase() && t !== t.toLowerCase())) hit('comfort', e, 'A whole paragraph in capitals: “' + short(t, 40) + '”'); else if (s.textAlign === 'justify' && per < 50 && s.hyphens !== 'auto') hit('comfort', e, 'Pulled to both edges in a narrow column: “' + short(t, 40) + '”'); }

/* Links */
const vague = /^(click here|click|here|read more|learn more|more|more info|this|this page|link|details|view|see more|find out more|continue|go)[\s.…>→»]*$/i, vagueTo = new Map(), local = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.(local|localhost|test|internal|ngrok\.io|ngrok-free\.app)$/i, trial = /^(staging|stage|dev|test|uat)[.-]/i, base2 = h => h.replace(trial, '').split('.').slice(-2).join('.');
const homes = {'facebook.com': 'Facebook', 'instagram.com': 'Instagram', 'twitter.com': 'X', 'x.com': 'X', 'linkedin.com': 'LinkedIn', 'tiktok.com': 'TikTok', 'youtube.com': 'YouTube', 'pinterest.com': 'Pinterest'};
for (const a of q('a[href]')) { if (!seen(a)) continue; const raw = a.getAttribute('href').trim(), name = say(a) || 'A link without words'; let u; try { u = new URL(raw, document.baseURI); } catch (e) { continue; }
  if (/^mailto:/i.test(raw)) { of('contacts'); if ((!/^mailto:[^@\s?]+(@|%40)[^@\s?]+\.[a-z]{2,}/i.test(raw) && !/^mailto:\?/i.test(raw)) || /@(example|yourdomain|domain)\.(com|org)/i.test(raw)) hit('contacts', a, '“' + name + '” writes to “' + short(raw.slice(7)) + '”'); continue; }
  if (/^(tel|sms):/i.test(raw)) { of('contacts'); if (raw.replace(/\D/g, '').length < 3 || /555-?01\d\d$|123-?456-?7890|0{7}/.test(raw)) hit('contacts', a, '“' + name + '” calls “' + short(raw.slice(4)) + '”'); continue; }
  if (!/^https?:$/.test(u.protocol)) continue;
  if (u.hostname !== location.hostname) { /* A name like staging. says something only of this website's own addresses: dev.to is a website. */ if (local.test(u.hostname) || (trial.test(u.hostname) && !trial.test(location.hostname) && base2(u.hostname) === base2(location.hostname))) hit('testLinks', a, '“' + name + '” goes to ' + u.host); const h = homes[u.hostname.replace(/^(www|m)\./, '')]; if (h) { of('social'); if (/^\/*$/.test(u.pathname) && !u.search) hit('social', a, '“' + name + '” opens ' + h + '’s own front page'); } }
  else if (raw.startsWith('#') && u.hash.length > 1) { of('anchors'); let id = u.hash.slice(1); try { id = decodeURIComponent(id); } catch (e) {} if (!/^[!/]|^top$|=/i.test(id) && !document.getElementById(id) && !document.getElementsByName(id).length) hit('anchors', a, '“' + name + '” points to #' + short(id, 30)); }
  if (raw !== '#') { of('linkWords'); if (vague.test(a.innerText.trim()) && !a.getAttribute('aria-label') && !a.getAttribute('aria-labelledby')) { const w = a.innerText.trim().toLowerCase(); if (!vagueTo.has(w)) vagueTo.set(w, []); vagueTo.get(w).push(a); } } }
for (const [w, list] of vagueTo) if (/^(click|here|this|link)/.test(w) || new Set(list.map(a => a.href)).size > 2) for (const a of list) hit('linkWords', a, '“' + short(a.innerText) + '” to ' + short(new URL(a.href).pathname, 40));

/* Forms */
const fields = q('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]),select,textarea').filter(seen), label = f => short(Array.from(f.labels || []).map(l => l.innerText).join(' ') || f.getAttribute('aria-label') || f.placeholder || f.name || 'A field without a name', 40);
for (const f of q('form')) { const mine = fields.filter(x => x.form === f && !/^(checkbox|radio|search)$/.test(x.type)); if (!mine.length) continue;
  if (mine.length > 1 && /^(|en|de|fr|es|it|pt|nl)$/.test((document.documentElement.lang || '').toLowerCase().split('-')[0])) { of('required'); const must = mine.filter(x => x.required || x.getAttribute('aria-required') === 'true'), words = f.innerText + mine.map(x => (x.placeholder || '') + (x.getAttribute('aria-label') || '')).join(' ') + Array.from(f.querySelectorAll('label,label *,legend,p,span')).slice(0, 200).map(x => getComputedStyle(x, '::after').content + getComputedStyle(x, '::before').content).filter(c => /[*]/.test(c)).join(' '); if (must.length && must.length < mine.length && !/\*|required|optional|obligat|pflicht|requis|facultati|obbligator|opcional/i.test(words)) hit('required', must[0], must.slice(0, 4).map(label).join(', ')); }
  of('sendSafe'); let to = null; try { to = new URL(f.getAttribute('action') || location.href, document.baseURI); } catch (e) {} if (to && to.protocol === 'http:' && location.protocol === 'https:') hit('sendSafe', f, 'Sends to ' + to.host + ' without encryption'); else if (f.method === 'get' && f.hasAttribute('action') && mine.some(x => x.type === 'password')) hit('sendSafe', f, 'Puts the password in the address'); }
for (const f of fields) { if (/^(email|password|text|tel)$/.test(f.type)) { of('paste'); if (/return\s+false|preventDefault/.test(f.getAttribute('onpaste') || '')) hit('paste', f, label(f)); }
  if (phone && !/^(checkbox|radio|range|color|file)$/.test(f.type)) { of('phoneZoom'); const px = parseFloat(getComputedStyle(f).fontSize); if (px < 16 && !/maximum-scale\s*=\s*1(\.0*)?\b/.test((document.querySelector('meta[name=viewport]') || {}).content || '')) hit('phoneZoom', f, label(f) + ': ' + Math.round(px * 10) / 10 + ' px'); } }

/* Sound and film */
for (const m of q('video,audio')) { const name = file(m.currentSrc || m.src || (m.querySelector('source') || {}).src || 'A video'); of('sound'); if (m.autoplay && !m.muted && !m.defaultMuted && m.volume > 0) hit('sound', m, (m.tagName === 'AUDIO' ? 'Sound: ' : 'Video: ') + name); if (m.tagName === 'VIDEO' && m.controls && seen(m)) { of('captions'); if (!m.querySelector('track[kind=captions],track[kind=subtitles],track:not([kind])')) hit('captions', m, name); } }
for (const f of q('iframe[src*="autoplay=1"]')) { of('sound'); if (!/mute=1|muted=1|background=1/.test(f.src)) hit('sound', f, 'A video from ' + new URL(f.src).hostname); }

const meta = n => ((document.querySelector('meta[name="' + n + '"],meta[property="' + n + '"]') || {}).content || '').trim(); let badData = 0; for (const s of q('script[type="application/ld+json"]')) { try { JSON.parse(s.textContent); } catch (e) { badData++; } }
const count = re => (all.match(re) || []).length, base = (document.documentElement.lang || '').toLowerCase().split('-')[0], latin = count(/[A-Za-zÀ-ž]/g);
const most = [['Cyrillic letters', /[\u0400-\u04FF]/g], ['Chinese', /[\u4E00-\u9FFF]/g], ['Japanese', /[\u3040-\u30FF]/g], ['Korean', /[\uAC00-\uD7AF]/g], ['Arabic letters', /[\u0600-\u06FF]/g], ['Hebrew', /[\u0590-\u05FF]/g], ['Greek', /[\u0370-\u03FF]/g], ['Thai', /[\u0E00-\u0E7F]/g], ['Devanagari letters', /[\u0900-\u097F]/g]].map(([n, re]) => [n, count(re)]).sort((a, b) => b[1] - a[1])[0];
const other = /^(en|fr|de|es|it|pt|nl|sv|da|nb|no|fi|pl|cs|ro|hu|tr|id|vi)$/.test(base) && most[1] > latin && most[1] > 100 ? most[0] : base && base !== 'en' && latin > 600 && common > latin / 60 ? 'English' : '';
const below = innerHeight * 3, icon = document.querySelector('link[rel~=icon]');
return {url: location.href, title: document.title.trim(), description: meta('description'), canonical: (document.querySelector('link[rel=canonical]') || {}).href || '', lang: document.documentElement.lang || '', other, icon: !!icon, iconUrl: icon ? icon.href : '', shareImage: meta('og:image') || null, badData, english,
  privacy: q('a[href]').some(a => /priva|datenschutz|confidentialit/i.test(a.textContent + ' ' + a.getAttribute('href'))), asks: fields.some(f => /^(email|tel|password)$/.test(f.type) || /e-?mail|phone/i.test(f.name + f.id + (f.placeholder || ''))),
  blocking: q('head script[src]:not([async]):not([defer]):not([type=module]),head link[rel=stylesheet]:not([media=print]):not([disabled])').length, notLazy: imgs.filter(i => seen(i) && i.complete && i.loading !== 'lazy' && i.getBoundingClientRect().top + scrollY > below).length, found, pictures, sample: all.slice(0, 8000)}; })();`}`,

  /** How much of the screen the things that stay in place cover, looked at from a grid of points. */
  covers: String.raw`const names = new Map(), whole = document.body.innerText.length; let on = 0, all = 0;
for (let x = 0.05; x < 1; x += 0.1) for (let y = 0.025; y < 1; y += 0.05) { all++; for (let e = document.elementFromPoint(innerWidth * x, innerHeight * y); e && e !== document.body && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); /* What holds most of the page, or scrolls by itself, is where the page is read. A menu down the side of a computer's screen leaves the rest free. */ if (e.innerText.length > whole / 2 || (e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(s.overflowY)) || (innerWidth > 900 && r.height > innerHeight * 0.8 && r.width < innerWidth * 0.35)) continue;
  /* A part of the page as tall as the screen that sticks while its story goes on is the page itself, and so is a backdrop without words. */
  if ((s.position === 'fixed' && (e.innerText.trim() || e.querySelector('button,a,input,img,video,iframe'))) || (s.position === 'sticky' && scrollY > 0 && r.height < innerHeight * 0.6 && Math.abs(r.top - (parseFloat(s.top) || 0)) <= 2)) { on++; const n = (e.getAttribute('aria-label') || e.innerText || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 50); names.set(n, (names.get(n) || 0) + 1); break; } } }
return {share: on / all, names: [...names].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0])};`,
  /** How much wider than the window the page is, and the innermost thing that reaches past the edge. */
  wide: `${ABOUT}${String.raw`const over = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth; if (over <= 4) return {over: 0, spot: null};
const past = e => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.right + scrollX >= innerWidth + 4; }, held = e => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
let best = Array.from(document.querySelectorAll('body *')).find(e => past(e) && !held(e) && visible(e)) || null; for (let next = best; next; next = Array.from(best.children).find(past)) best = next;
return {over: Math.round(over), spot: best ? about(best, best.innerText || best.tagName) : null};`}`,
  /** How light the page is behind everything, 0 to 1. */
  light: String.raw`for (const e of [document.body, document.documentElement]) { const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(e).backgroundColor); if (m) { const p = m[1].split(/[ ,\/]+/).map(parseFloat); if (p[3] === undefined || p[3] > 0.5) return (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255; } } return 1;`,
  /** What moves by itself and never stops. */
  moving: String.raw`const out = new Map(); for (const a of document.getAnimations ? document.getAnimations() : []) { const t = a.effect && a.effect.target; if (!t || a.playState !== 'running' || a.effect.getTiming().iterations !== Infinity) continue; const r = t.getBoundingClientRect(); if (r.width < 40 || r.height < 16 || (t.checkVisibility && !t.checkVisibility({opacityProperty: true, visibilityProperty: true}))) continue; out.set(t, (t.innerText || t.getAttribute('aria-label') || t.tagName.toLowerCase() + (t.id ? '#' + t.id : '')).replace(/\s+/g, ' ').trim().slice(0, 50)); }
for (const v of document.querySelectorAll('video[autoplay][loop]')) if (!v.paused && !v.controls && v.getBoundingClientRect().width > 80) out.set(v, 'A video that plays in a loop'); for (const m of document.querySelectorAll('marquee')) out.set(m, m.innerText.trim().slice(0, 50)); return {n: out.size, names: [...new Set(out.values())].slice(0, 6)};`,
  /** Texts on this screen that stand over a picture, a film or a gradient, where no plain colour can be read off. */
  texts: `${ABOUT}${String.raw`const out = [], cx = document.createElement('canvas').getContext('2d', {willReadFrequently: true}), rgb = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return Array.from(cx.getImageData(0, 0, 1, 1).data); }, tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(), had = new Set();
while (tw.nextNode() && out.length < 60) { const n = tw.currentNode, e = n.parentElement, t = n.data.replace(/\s+/g, ' ').trim(); if (t.length < 2 || !e || had.has(e) || e.closest('script,style,noscript,[aria-hidden=true],[disabled],svg') || !visible(e)) continue; had.add(e);
  range.selectNodeContents(n); const r = range.getClientRects()[0]; if (!r || r.width < 8 || r.height < 6 || r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) continue;
  const s = getComputedStyle(e), clip = s.webkitBackgroundClip || s.backgroundClip; if (clip === 'text' || s.textShadow !== 'none' || s.mixBlendMode !== 'normal') continue;
  const under = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (under[0] !== e && !e.contains(under[0])) continue; let over = false;
  for (const x of under) { const b = getComputedStyle(x); if (/^(IMG|VIDEO|CANVAS)$/.test(x.tagName) || b.backgroundImage !== 'none') { over = true; break; } if (rgb(b.backgroundColor)[3] > 250) break; } if (!over) continue;
  let see = 1; for (let p = e; p; p = p.parentElement) see *= +getComputedStyle(p).opacity; const c = rgb(s.webkitTextFillColor || s.color), size = parseFloat(s.fontSize); out.push({...about(e, '“' + short(t) + '”'), x: r.left, y: r.top, w: r.width, h: r.height, c: c.slice(0, 3), a: c[3] / 255 * see, large: size >= 24 || (size >= 18.66 && +s.fontWeight >= 700)}); } return out;`}`,
  /** Takes the letters away for a picture, and gives them back. Given `hide`. */
  letters: String.raw`const old = document.getElementById('climb-letters'); if (old) old.remove(); if (hide) { const s = document.createElement('style'); s.id = 'climb-letters'; s.textContent = '*,*::before,*::after{color:transparent!important;-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important;caret-color:transparent!important;transition:none!important}'; document.head.appendChild(s); } return true;`,
  /**
   * Presses links without an address ("#", nothing, javascript:) and watches whether anything answers: a menu, a scroll, a request, a script that takes the press.
   * One link each time it is asked, or 'none' when there is no more. Never one without words, or one that sounds like deleting, cancelling or signing out. A page that changes by itself all
   * the time can't be judged, and isn't. Given `first`.
   */
  press: `${ABOUT}${String.raw`return (async () => { const wait = ms => new Promise(r => setTimeout(r, ms)), nowhere = Array.from(document.querySelectorAll('a[href]')).filter(a => /^(#|javascript:\s*(void\s*\(?\s*0?\s*\)?|\/\/)?\s*;?)?$/i.test(a.getAttribute('href').trim()) && seen(a));
const name = a => short(a.getAttribute('aria-label') || a.innerText || a.title || 'A link without words'), risky = /delet|remov|clear|reset|empty|cancel|log ?out|sign ?out|unsubscrib|confirm|\bpay\b|lösch|entfern|abmeld|kündig|stornier|supprim|effac|annul|déconnex|borr|elimin|cerrar sesión|apag|exclu|verwijder|usuń|удал|отмен|删除|取消|削除|삭제|취소/i, had = window.__climbPressed || (window.__climbPressed = new WeakSet());
const a = nowhere.find(x => !had.has(x) && /\p{L}{2}/u.test(name(x)) && name(x) !== 'A link without words' && !risky.test(name(x))); if (!a) return 'none'; had.add(a);
let changes = 0; const o = new MutationObserver(l => { changes += l.length; }); o.observe(document, {subtree: true, childList: true, attributes: true, characterData: true}); await wait(first ? 500 : 100); if (changes) { o.disconnect(); return 'none'; }
const asked = () => performance.getEntriesByType('resource').length; let taken = false; const see = e => { taken = e.defaultPrevented; e.preventDefault(); }; addEventListener('click', see); const y = scrollY, before = asked(), at = location.href, focus = document.activeElement; a.click(); await wait(250); removeEventListener('click', see); o.disconnect();
return {dead: !taken && !changes && scrollY === y && asked() === before && location.href === at && document.activeElement === focus ? about(a, '“' + name(a) + '”') : null}; })()`}`,
} as const;

const some = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`);
const short = (url: string) => { try { const u = new URL(url); return `${u.hostname}${u.pathname.length > 60 ? `/…${u.pathname.slice(-50)}` : u.pathname}`; } catch { return url.slice(0, 80); } };
/** A server that turns climbOS away says nothing about the file. */
const gone = (n?: { status: number }) => !!n && n.status >= 400 && ![401, 403, 429].includes(n.status);

/** What a page says of itself, held to words of a sensible length and to numbers. A page can change what the scripts here bring back, and all of it goes into a report. */
const LETTERS = 200;
const line = (v: unknown, most = LETTERS) => (typeof v === "string" ? cutUnits(v.replace(/\s+/g, " ").trim(), most) : ""), count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(1_000_000, v) : 0), listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 60) : []);
const spotOf = (v: unknown): Spot => { const s = (v ?? {}) as Partial<Spot>; return { say: line(s.say), selector: line(s.selector), snippet: line(s.snippet) }; };
function pageOf(p: CraftPage): CraftPage {
  const sample = line(p.sample, 8000), english = sample ? tongueOf(sample) === "en" : p.english === true;
  const found = Object.fromEntries(Object.entries(p.found && typeof p.found === "object" ? p.found : {}).slice(0, 60).map(([id, f]) => [id, { n: count(f?.n), of: count(f?.of), spots: listOf(f?.spots).slice(0, 8).map(spotOf) }]).filter(([id]) => id !== "slips" || english));
  return { url: line(p.url, 2000), title: line(p.title, 300), description: line(p.description, 400), canonical: line(p.canonical, 2000), lang: line(p.lang, 35), other: (sample && line(p.lang, 35) ? otherTongue(sample, line(p.lang, 35)) : null) ?? line(p.other, 40), icon: p.icon === true, iconUrl: line(p.iconUrl, 2000), shareImage: line(p.shareImage, 2000) || null, badData: count(p.badData), privacy: p.privacy === true, asks: p.asks === true, english,
    blocking: count(p.blocking), notLazy: count(p.notLazy), found, pictures: listOf(p.pictures).map((x) => { const i = (x ?? {}) as Partial<CraftPage["pictures"][number]>; return { url: line(i.url, 500), natural: count(i.natural), shown: count(i.shown) }; }) };
}
const held = (x: Craft): Craft => ({ ...x, desktop: x.desktop.map(pageOf), phone: x.phone.map(pageOf), ...(x.over ? { over: { looked: count(x.over.looked), faint: listOf(x.over.faint).slice(0, 30).map(spotOf) } } : {}), ...(x.widths ? { widths: x.widths.map((w) => ({ width: w.width, over: count(w.over), spot: w.spot ? spotOf(w.spot) : null })) } : {}),
  ...(x.covers ? { covers: x.covers.map((c) => ({ device: c.device, share: Math.min(1, count(c.share)), names: listOf(c.names).slice(0, 3).map((n) => line(n, 60)) })) } : {}), ...(x.dark ? { dark: { light: count(x.dark.light), faint: count(x.dark.faint), of: count(x.dark.of), examples: listOf(x.dark.examples).slice(0, 8).map((e) => line(e)) } } : {}),
  ...(x.still ? { still: { n: count(x.still.n), names: listOf(x.still.names).slice(0, 6).map((n) => line(n, 60)) } } : {}), ...(x.pressed ? { pressed: { tried: count(x.pressed.tried), dead: listOf(x.pressed.dead).slice(0, 10).map(spotOf) } } : {}) });

export function craftChecks(from: Craft): Check[] {
  const x = held(from), out: Check[] = [], home = x.desktop[0], both = [...x.desktop, ...x.phone];
  if (!home) return out;
  const add = (id: string, area: CheckArea, title: string, result: CheckResult, detail: string, examples: string[] = [], places: Place[] = []) => out.push({ id, area, title, result, detail, examples: result === "pass" ? [] : [...new Set(examples)].slice(0, 8), weight: 0, ...(places.length && result !== "pass" ? { places: places.slice(0, 8) } : {}) });
  const at = (s: Spot): Place => ({ page: home.url, selector: s.selector, snippet: s.snippet });
  /** Whether any text was read at all. Nothing is said of words nobody saw. */
  const read = both.some((p) => (p.found.words?.of ?? 0) > 0);
  /** One kind of fault over all pages. What stands in a menu or footer is on every page and is told once. Without `always`, nothing is said when there was nothing to look at. */
  const over = (id: string, area: CheckArea, title: string, bad: "warning" | "fail", good: string, say: (n: number) => string, always = false, pages = both) => {
    const all = pages.flatMap((p) => (p.found[id] ? [{ page: p.url, ...p.found[id]! }] : [])), once = new Map<string, Place>();
    // A picture is told once, whatever its size on each screen.
    const same = new Set<string>(); for (const f of all) for (const s of f.spots) { const k = /^(sharp|stretched|phoneZoom)$/.test(id) ? s.say.replace(/: [^:]*$/, "") : s.say; if (!same.has(k)) { same.add(k); once.set(s.say, { page: f.page, selector: s.selector, snippet: s.snippet }); } }
    const n = once.size + Math.max(0, ...all.map((f) => f.n - f.spots.length));
    if (n || (always && read) || all.some((f) => f.of)) add(id, area, title, n ? bad : "pass", n ? say(n) : good, [...once.keys()], [...once.values()]);
  };

  over("pictures", "design", "Pictures that load", "fail", "Every picture on the pages loads.", (n) => `${some(n, "picture")} ${n === 1 ? "doesn’t" : "don’t"} load, so people see an empty space or a broken sign.`);
  over("sharp", "design", "Sharp pictures", "warning", "No picture is shown much larger than its file.", (n) => `${some(n, "picture")} ${n === 1 ? "is" : "are"} shown much larger than the file, so ${n === 1 ? "it looks" : "they look"} blurry.`);
  over("stretched", "design", "Pictures in their own shape", "warning", "No picture is squeezed or stretched.", (n) => `${some(n, "picture")} ${n === 1 ? "is" : "are"} squeezed or stretched out of shape.`);
  over("overlap", "design", "Text on top of text", "fail", "No text lies on top of other text.", (n) => `In ${some(n, "place")}, one text lies on top of another.`, true);
  over("cutText", "design", "Text that is cut off", "warning", "No text is cut off by its box.", (n) => `${some(n, "text")} ${n === 1 ? "is cut off by the box around it" : "are cut off by the boxes around them"}.`, true);
  if (x.widths?.length) {
    const wide = x.widths.filter((w) => w.over > 4), spots = wide.flatMap((w) => (w.spot ? [{ ...w.spot, say: `At ${w.width} pixels: ${w.spot.selector}` }] : []));
    add("sizes", "design", "Tablets and small laptops", wide.length ? "warning" : "pass", wide.length ? `The home page is wider than the screen at ${wide.map((w) => `${w.width} pixels (by ${w.over})`).join(" and ")}, so people have to scroll sideways.` : `The home page fits at ${x.widths.map((w) => w.width).join(" and ")} pixels.`, spots.map((s) => s.say), spots.map(at));
  }
  if (x.covers?.length) {
    const bad = x.covers.filter((c) => c.share > 0.3);
    add("covers", "design", "What covers the page", bad.some((c) => c.share > 0.5) ? "fail" : bad.length ? "warning" : "pass", bad.length ? `Bars and boxes that stay in place cover ${bad.map((c) => `${Math.round(c.share * 100)}% of the screen on a ${c.device === "phone" ? "phone" : "computer"}`).join(" and ")}.` : "Bars and boxes that stay in place leave most of the screen free.", bad.flatMap((c) => c.names.filter(Boolean).map((n) => `“${n}”`)));
  }
  const share = x.named?.find((n) => n.what === "share"), icon = x.named?.find((n) => n.what === "icon");
  if (icon) add("icon", "design", "Icon in the browser tab", gone(icon) ? "warning" : "pass", gone(icon) ? "The site has no icon, so its tab and bookmarks show an empty sign." : "The site has an icon of its own.");

  over("leftovers", "text", "Text that was never filled in", "fail", "No filler text and no unfilled blanks were seen.", (n) => `${some(n, "place")} still ${n === 1 ? "shows" : "show"} filler text, an unfilled blank or a program’s own words.`, true);
  over("letters", "text", "Broken letters", "warning", "Every letter is shown as it should be.", (n) => `${some(n, "text")} ${n === 1 ? "shows" : "show"} broken signs instead of letters.`, true);
  if (x.desktop.some((p) => p.english)) over("slips", "text", "Spelling slips", "warning", "No common misspellings or doubled words were seen. This isn’t a full spelling check.", (n) => `${some(n, "common misspelling or doubled word", "common misspellings or doubled words")}. This isn’t a full spelling check.`, true);
  over("year", "text", "The year in the footer", "warning", "The copyright year is up to date.", () => "The copyright year is out of date, which can make a site look abandoned.");
  over("comfort", "text", "Comfortable to read", "warning", "Paragraphs have a comfortable width and enough room between their lines.", (n) => `${some(n, "paragraph")} ${n === 1 ? "is" : "are"} hard on the eyes: too wide, too tight, all in capitals or pulled to both edges.`);

  if (x.over?.looked) { const { looked, faint } = x.over; add("onPicture", "accessibility", "Text over pictures", faint.length ? (faint.length / looked > 0.2 ? "fail" : "warning") : "pass", faint.length ? `${faint.length} of ${some(looked, "text")} over a picture or a colour gradient ${faint.length === 1 ? "is" : "are"} too faint to read easily.` : `${some(looked, "text")} over a picture or a colour gradient can be read.`, faint.map((s) => s.say), faint.map(at)); }
  if (x.dark) { const { faint, light, of, examples } = x.dark, worse = faint > light && faint / Math.max(1, of) > 0.03; add("dark", "accessibility", "Dark mode", worse ? "fail" : "pass", worse ? `The site has a dark look, and ${faint} of ${some(of, "text")} are too faint in it. In its light look it’s ${light}.` : "The site has a dark look, and its text can be read there.", examples); }
  over("altWords", "accessibility", "Picture descriptions that say something", "warning", "No description is only a file name.", (n) => `${some(n, "picture description")} ${n === 1 ? "is" : "are"} a file name or an empty word, which tells a blind visitor nothing.`);
  over("linkWords", "accessibility", "Links that say where they go", "warning", "Links say where they go.", (n) => `${some(n, "link")} only ${n === 1 ? "says" : "say"} something like “Click here” or “Read more”. Screen readers can list links without the text around them.`);
  const others = x.desktop.filter((p) => p.other);
  if (x.desktop.some((p) => p.lang)) add("langRight", "accessibility", "The right language", others.length ? "fail" : "pass", others.length ? `The page says its language is “${others[0]!.lang}”, but most of its text is in ${others[0]!.other}. Screen readers will pronounce it wrong.` : "The language the pages name fits their text.", others.map((p) => p.url));
  over("sound", "accessibility", "Sound that starts by itself", "fail", "Nothing starts playing with sound.", (n) => `${some(n, "video or sound", "videos or sounds")} ${n === 1 ? "is" : "are"} set to start with the sound on.`);
  over("captions", "accessibility", "Captions", "warning", "Videos have captions.", (n) => `${some(n, "video")} ${n === 1 ? "has" : "have"} no caption file. Captions that are part of the film itself can’t be seen from here.`);
  if (x.still) add("motion", "accessibility", "Less motion", x.still.n ? "warning" : "pass", x.still.n ? `${some(x.still.n, "part")} of the home page ${x.still.n === 1 ? "keeps" : "keep"} moving for people who asked their device for less motion.` : "Nothing keeps moving for people who asked their device for less motion.", x.still.names);

  if (x.pressed?.tried) { const { tried, dead } = x.pressed; add("deadControls", "links", "Links that do nothing", dead.length ? "fail" : "pass", dead.length ? `${dead.length} of ${some(tried, "link")} without an address did nothing when pressed.` : `${tried === 1 ? "The one link" : `All ${tried} links`} without an address did something when pressed.`, dead.map((s) => s.say), dead.map(at)); }
  over("anchors", "links", "Links to a part of the page", "warning", "Links to a part of the page find it.", (n) => `${some(n, "link")} ${n === 1 ? "points" : "point"} to a part of the page that isn’t there.`);
  over("testLinks", "links", "Links to a test site", "fail", "No link goes to a test site.", (n) => `${some(n, "link")} ${n === 1 ? "goes" : "go"} to a test site or somebody’s own computer.`, true);
  over("contacts", "links", "Email and phone links", "fail", "Email and phone links are complete.", (n) => `${some(n, "email or phone link")} ${n === 1 ? "has" : "have"} no real address or number.`);
  over("social", "links", "Links to social media", "warning", "Links to social media go to a page of their own.", (n) => `${some(n, "link")} ${n === 1 ? "opens" : "open"} the network’s front page, not the business’s own.`);
  const lost = [...new Map(x.files.filter((f) => gone(f) && f.kind !== "document" && !/favicon|\.map(\?|$)/.test(f.url)).map((f) => [f.url, f])).values()];
  if (x.files.length) add("files", "links", "Files that are missing", lost.some((f) => /script|stylesheet/.test(f.kind)) ? "fail" : lost.length ? "warning" : "pass", lost.length ? `${some(lost.length, "file")} the pages ask for ${lost.length === 1 ? "isn’t" : "aren’t"} there.` : "Every file the pages ask for is there.", lost.map((f) => `${f.status}: ${short(f.url)}`));
  if (x.missing) { const { status, home: back } = x.missing, right = status === 404 || status === 410; add("notFound", "links", "A page that doesn’t exist", right && back ? "pass" : "warning", right ? (back ? "A wrong address gets a “not found” page with a way back." : "A wrong address gets a “not found” page without a link back to the site.") : status < 400 ? "A wrong address is answered as if the page existed, so search engines may list pages that aren’t there." : `A wrong address gets error ${status} instead of “not found”.`); }

  over("phoneZoom", "mobile", "Fields on an iPhone", "warning", "Fields are large enough that an iPhone doesn’t zoom in.", (n) => `${some(n, "field")} ${n === 1 ? "has" : "have"} text under 16 pixels, so an iPhone zooms in when someone taps ${n === 1 ? "it" : "them"}.`, false, x.phone);
  over("required", "forms", "Which fields are needed", "warning", "Forms show which fields must be filled in.", (n) => `${some(n, "form")} ${n === 1 ? "has" : "have"} needed fields without saying so.`);
  over("paste", "forms", "Pasting into fields", "warning", "No field was seen that stops people from pasting.", (n) => `${some(n, "field")} ${n === 1 ? "doesn’t" : "don’t"} let people paste, which can also stop password managers.`);
  if (x.desktop.some((p) => p.english && p.asks)) { const there = x.desktop.some((p) => p.privacy); add("privacyPage", "privacy", "A privacy page", there ? "pass" : "warning", there ? "The pages link to one." : "The site asks for personal details, and no link to a privacy page was seen."); }
  over("sendSafe", "security", "How forms send", "fail", "Forms send what people type safely.", (n) => `${some(n, "form")} ${n === 1 ? "sends" : "send"} what people type in a way others can read.`);
  if (x.certificate !== undefined) add("certificate", "security", "Certificate", x.certificate < 7 ? "fail" : x.certificate < 21 ? "warning" : "pass", `The certificate behind the padlock runs out in ${some(Math.max(0, x.certificate), "day")}.${x.certificate < 21 ? " After that, browsers warn people away." : ""}`);

  // The same page reached by two addresses is one page here.
  const pages = [...new Map(x.desktop.map((p) => [p.canonical && sameSite(p.canonical, p.url) ? p.canonical : p.url, p])).values()];
  const same = (of: (p: CraftPage) => string) => { const by = new Map<string, CraftPage[]>(); for (const p of pages) if (of(p)) by.set(of(p).toLowerCase(), [...(by.get(of(p).toLowerCase()) ?? []), p]); return [...by.values()].filter((l) => l.length > 1); };
  if (pages.length > 1) { const t = same((p) => p.title), d = same((p) => p.description), n = (l: CraftPage[][]) => l.reduce((a, b) => a + b.length, 0); add("sameTitles", "search", "A title for each page", t.length || d.length ? "warning" : "pass", t.length || d.length ? `${[t.length ? `${n(t)} pages share a title` : "", d.length ? `${n(d)} pages share a description` : ""].filter(Boolean).join(", and ")}, so they look the same in search results.` : "Every page has its own title and description.", [...t.flatMap((l) => l.map((p) => `“${p.title.slice(0, 50)}”: ${short(p.url)}`)), ...d.flatMap((l) => l.map((p) => `“${p.description.slice(0, 50)}”: ${short(p.url)}`))]); }
  const long = x.desktop.filter((p) => p.title.length > 70);
  if (x.desktop.some((p) => p.title)) add("titleLength", "search", "Length of titles", long.length ? "warning" : "pass", long.length ? `${some(long.length, "title")} ${long.length === 1 ? "is" : "are"} so long that search results may cut ${long.length === 1 ? "it" : "them"} off.` : "No title is so long that search results would cut it off.", long.map((p) => `${some(p.title.length, "letter")}: “${p.title.slice(0, 80)}”`));
  const path = (u: string) => { try { return new URL(u).pathname; } catch { return ""; } }, away = x.desktop.filter((p) => p.canonical && !sameSite(p.canonical, p.url)), toHome = x.desktop.slice(1).filter((p) => p.canonical && !away.includes(p) && path(p.canonical) === "/" && path(p.url) !== "/");
  if (x.desktop.some((p) => p.canonical)) add("canonical", "search", "The address search engines should list", away.length ? "fail" : toHome.length ? "warning" : "pass", away.length ? `${some(away.length, "page")} ${away.length === 1 ? "tells" : "tell"} search engines to list another website instead.` : toHome.length ? `${some(toHome.length, "page")} ${toHome.length === 1 ? "tells" : "tell"} search engines to list the home page instead.` : "Pages name an address on this site.", [...away, ...toHome].map((p) => `${short(p.url)} names ${short(p.canonical)}`));
  add("shareImage", "search", "Picture when shared", !home.shareImage ? "warning" : gone(share) ? "fail" : "pass", !home.shareImage ? "The home page names no picture for links shared in messages and on social media." : gone(share) ? "The picture named for shared links isn’t there." : "Shared links to the home page have a picture.", gone(share) ? [share!.url] : []);
  const bad = x.desktop.filter((p) => p.badData);
  if (bad.length) add("dataErrors", "search", "Structured data that can’t be read", "fail", `${some(bad.length, "page")} ${bad.length === 1 ? "has" : "have"} structured data with a mistake in it, so search engines skip it.`, bad.map((p) => p.url));
  if (x.ways?.length) { const closed = x.ways.filter((w) => !w.opens), two = x.ways.filter((w) => w.opens && !w.same), names = (l: { typed: string }[]) => l.map((w) => w.typed).join(" and "); add("oneAddress", "search", "Other ways to type the address", closed.length ? "fail" : two.length ? "warning" : "pass", closed.length || two.length ? `${[closed.length ? `${names(closed)} ${closed.length === 1 ? "doesn’t" : "don’t"} open` : "", two.length ? `${names(two)} ${two.length === 1 ? "opens" : "open"} without moving on to the main address` : ""].filter(Boolean).join(", and ")}.` : "They all lead to the same address."); }

  // Speed, from the files themselves.
  const ok = [...new Map(x.files.filter((f) => f.status >= 200 && f.status < 300).map((f) => [f.url, f])).values()], own = ok.filter((f) => sameSite(f.url, home.url)), size = (l: FileSeen[]) => l.reduce((t, f) => t + f.size, 0), largest = (l: FileSeen[]) => [...l].sort((a, b) => b.size - a.size);
  if (ok.some((f) => f.kind === "image")) {
    const shown = new Map(both.flatMap((p) => p.pictures).sort((a, b) => a.shown - b.shown).map((p) => [p.url, p])), heavy = largest(ok.filter((f) => { const p = shown.get(f.url); return f.kind === "image" && (f.size > 800_000 || (f.size > 150_000 && !!p && p.natural > p.shown * 3)); }));
    add("heavyPictures", "speed", "Size of pictures", heavy.length ? (size(heavy) > 3_000_000 ? "fail" : "warning") : "pass", heavy.length ? `${some(heavy.length, "picture file")} ${heavy.length === 1 ? "is" : "are"} much larger than needed, ${kb(size(heavy))} together.` : "No picture file is much larger than needed.", heavy.map((f) => { const p = shown.get(f.url); return `${kb(f.size)}${p ? `, ${p.natural} pixels wide, shown at ${p.shown}` : ""}: ${short(f.url)}`; }));
    const early = Math.max(0, ...both.map((p) => p.notLazy));
    add("lazy", "speed", "Pictures further down", early > 8 ? "warning" : "pass", early > 8 ? `${early} pictures far down one page load at once instead of when someone gets there.` : "Few or no pictures far down the page load before they’re needed.");
  }
  const words = own.filter((f) => /document|stylesheet|script|fetch|xhr/.test(f.kind) && f.size > 20_000), loose = largest(words.filter((f) => !f.packed));
  if (words.length) add("compressed", "speed", "Packed files", loose.length ? "warning" : "pass", loose.length ? `${some(loose.length, "text file")} ${loose.length === 1 ? "is" : "are"} sent without compression, ${kb(size(loose))} together.` : "Text files are sent compressed.", loose.map((f) => `${kb(f.size)}: ${short(f.url)}`));
  const still = own.filter((f) => /stylesheet|script|image|font/.test(f.kind)), fresh = largest(still.filter((f) => !f.kept)), many = fresh.length / Math.max(1, still.length) > 0.3;
  if (still.length > 3) add("kept", "speed", "Kept for the next visit", many ? "warning" : "pass", many ? `${fresh.length} of ${some(still.length, "file")} from this site must be asked for again on the next visit.` : "Browsers may keep most of the site’s files for the next visit.", fresh.map((f) => short(f.url)));
  add("blocking", "speed", "Files that hold up the page", home.blocking > 12 ? "fail" : home.blocking > 6 ? "warning" : "pass", `${some(home.blocking, "script or style file", "script and style files")} must arrive before the home page shows anything.${home.blocking > 6 ? " Fewer would show it sooner." : ""}`);
  if (ok.length) {
    const foreign = ok.filter((f) => !sameSite(f.url, home.url) && /^https?:/.test(f.url)), hosts = new Map<string, number>();
    for (const f of foreign) { const h = new URL(f.url).hostname; hosts.set(h, (hosts.get(h) ?? 0) + f.size); }
    add("others", "speed", "Files from other addresses", hosts.size > 15 || size(foreign) > 2_500_000 ? "warning" : "pass", hosts.size ? `${some(foreign.length, "file")} from ${some(hosts.size, "other address", "other addresses")}, ${kb(size(foreign))} together.` : "The pages load nothing from other addresses.", [...hosts].sort((a, b) => b[1] - a[1]).map(([h, s]) => `${kb(s)} from ${h}`));
    const fonts = largest(ok.filter((f) => f.kind === "font")), much = fonts.length > 8 || size(fonts) > 500_000;
    if (fonts.length) add("fonts", "speed", "Fonts", much ? "warning" : "pass", `${some(fonts.length, "font file")}, ${kb(size(fonts))} together.${much ? " Fewer would load faster." : ""}`, fonts.map((f) => `${kb(f.size)}: ${short(f.url)}`));
  }
  return out;
}

const LAYOUT = ["stretched", "overlap", "cutText", "comfort", "letters", "year"];
/** An email's links and pictures as they stand in its own code. The page people are shown has other addresses, and no pictures from elsewhere. */
export type MailParts = { links: { href: string; text: string }[]; pictures: { src: string; alt: string | null }[] };
/** The small faults of an email's own page. Its links are read and never opened, since that could unsubscribe someone or count as a click. */
export function mailCraft(wide: CraftPage, narrow: CraftPage | null, { links, pictures }: MailParts): Check[] {
  const desktop = pageOf(wide), phone = narrow && pageOf(narrow);
  const both = [desktop, ...(phone ? [phone] : [])], sum = (id: string) => { const all = both.flatMap((p) => p.found[id] ?? []); return { n: Math.max(0, ...all.map((f) => f.n)), of: Math.max(0, ...all.map((f) => f.of)), spots: all.flatMap((f) => f.spots) }; };
  const tiny = sum("textSize"), bare = pictures.filter((p) => p.alt === null), out: Check[] = [], say = (id: string, title: string, result: CheckResult, detail: string, spots: Spot[]) => out.push({ id, area: "accessibility", title, result, detail, examples: result === "pass" ? [] : [...new Set(spots.map((s) => s.say))].slice(0, 8), weight: 0 });
  if (tiny.of) say("textSize", "Text size", tiny.n ? "warning" : "pass", tiny.n ? `Some text is as small as ${Math.min(...tiny.spots.map((s) => parseFloat(s.say)))} pixels. Under 12 is hard to read for many people.` : "No text is under 12 pixels.", tiny.spots);
  const plain = (examples: string[]) => examples.map((e) => ({ say: e, selector: "", snippet: "" })), named = (l: { text: string }) => `“${l.text.trim().slice(0, 50) || "A link without words"}”`;
  if (pictures.length) say("alt", "Image descriptions", bare.length ? "warning" : "pass", bare.length ? `${some(bare.length, "picture")} ${bare.length === 1 ? "has" : "have"} no description. Many mail apps hide pictures at first and show the description instead.` : "Every picture has a description, or is marked as decoration.", plain(bare.map((p) => p.src.split(/[?#]/)[0]!.split("/").pop()!.slice(-50) || "A picture")));
  const vague = links.filter((l) => /^(click here|click|here|this|link)[\s.…>→»]*$/i.test(l.text.trim())), test = links.filter((l) => /^https?:\/\/(localhost|127\.|10\.|192\.168\.|(staging|stage|uat)[.-]|[^/]*\.(local|localhost|test|ngrok\.io|ngrok-free\.app)([:/]|$))/i.test(l.href)), empty = links.filter((l) => /^(#|javascript:.*)?$/i.test(l.href.trim()));
  const direct = links.filter((l) => /^(mailto|tel|sms):/i.test(l.href)), wrong = direct.filter((l) => (/^mailto:/i.test(l.href) ? !/^mailto:([^@\s?]+(@|%40)[^@\s?]+\.[a-z]{2,}|\?|.*(\{\{|\*\||%%))/i.test(l.href) : !/\{\{|\*\||%%/.test(l.href) && l.href.replace(/\D/g, "").length < 3));
  if (links.length) { say("linkWords", "Links that say where they go", vague.length ? "warning" : "pass", vague.length ? `${some(vague.length, "link")} only ${vague.length === 1 ? "says" : "say"} something like “Click here”. Screen readers can list links without the text around them.` : "Links say where they go.", plain(vague.map(named)));
    say("testLinks", "Links to a test site", test.length ? "fail" : "pass", test.length ? `${some(test.length, "link")} ${test.length === 1 ? "goes" : "go"} to a test site or somebody’s own computer.` : "No link goes to a test site.", plain(test.map((l) => `${named(l)} goes to ${short(l.href)}`)));
    say("emptyLinks", "Links without an address", empty.length ? "fail" : "pass", empty.length ? `${some(empty.length, "link")} ${empty.length === 1 ? "has" : "have"} no address to open.` : "Every link has an address.", plain(empty.map(named))); }
  if (direct.length) say("contacts", "Email and phone links", wrong.length ? "fail" : "pass", wrong.length ? `${some(wrong.length, "email or phone link")} ${wrong.length === 1 ? "has" : "have"} no real address or number.` : "Email and phone links are complete.", plain(wrong.map(named)));
  for (const c of out) if (["testLinks", "emptyLinks", "contacts"].includes(c.id)) c.area = "links";
  return [...out, ...craftChecks({ desktop: [desktop], phone: phone ? [phone] : [], files: [] }).filter((c) => LAYOUT.includes(c.id))];
}
/** Filler text and common slips in the words of anything else that is tested. `blanks`: a blank for a name belongs in it, as in an email that is still to be sent. */
export function wordCraft(texts: string[], blanks: boolean): Check[] {
  const left = new RegExp(blanks ? FILLER : `${FILLER}|${BLANKS}`, "gi"), wrong = new RegExp(`\\b(${MISSPELT.join("|")})\\b`, "gi"), all = texts.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean), words = all.join(" ");
  const seen = (re: RegExp) => [...new Set(all.flatMap((t) => [...t.matchAll(re)].map((m) => `“${t.slice(Math.max(0, m.index - 20), m.index + m[0].length + 25).trim()}”`)))], filler = seen(left), slips = seen(wrong), out: Check[] = [];
  const add = (id: string, title: string, bad: "warning" | "fail", found: string[], good: string, say: string) => out.push({ id, area: "text", title, result: found.length ? bad : "pass", detail: found.length ? say : good, examples: found.slice(0, 8), weight: 0 });
  if (words) add("leftovers", "Text that was never filled in", "fail", filler, "No filler text and no unfilled blanks were seen.", `${some(filler.length, "place")} still ${filler.length === 1 ? "shows" : "show"} filler text, an unfilled blank or a program’s own words.`);
  if ((words.match(/\b(the|and|you|your|with|for|this|from|our)\b/gi) ?? []).length > Math.max(3, words.length / 150)) add("slips", "Spelling slips", "warning", slips, "No common misspellings were seen. This isn’t a full spelling check.", `${some(slips.length, "common misspelling")}. This isn’t a full spelling check.`);
  return out;
}

/** Which of those faults a report shows among its problems: worst first, without one a problem of its own already tells. */
export const toldFaults = (checks: Check[], told: (string | null | undefined)[] = []): Check[] => (["fail", "warning"] as const).flatMap((r) => TELL.flatMap((id) => checks.filter((c) => c.id === id && isFault(c) && c.result === r && !told.includes(id))));
/** Faults anyone would want to know of, each by its name as a problem. The report's writer is told of them, though none counts in the grade. */
export const FAULTS: Readonly<Record<string, string>> = {
  pictures: "Pictures don’t load", leftovers: "Filler text or blanks left in", overlap: "Text lies on top of text", deadControls: "Links do nothing", contacts: "Email or phone links are broken", files: "Files are missing", sound: "Sound starts by itself", sendSafe: "A form isn’t safe",
  certificate: "The certificate runs out soon", oneAddress: "Some ways to type the address fail", testLinks: "Links go to a test site", emptyLinks: "Links have no address", canonical: "Search engines are sent elsewhere", onPicture: "Text over pictures is too faint", dark: "Dark mode is hard to read", covers: "Bars and boxes cover the page",
  textSize: "Text is very small", cutText: "Text is cut off", langRight: "The wrong language is named", letters: "Letters are broken", slips: "Words are misspelled", year: "The footer shows an old year", social: "Social links miss your page",
};
export const TELL: readonly string[] = Object.keys(FAULTS);
/** A document has a check of its pictures too, and it says something else. */
export const isFault = (c: Check) => Object.hasOwn(FAULTS, c.id) && (c.id !== "pictures" || c.area === "design");
