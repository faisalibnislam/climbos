// Reads a page as a screen reader does, for people who hear it instead of seeing it. Names, roles and what is hidden come from axe-core,
// the same library the accessibility checks use, so "button, no name" is the page's fault and not ours. The order is the page's own.
// Playwright's snapshot isn't used: the kind with references also lists what aria-hidden hides, leaves out pictures without a description
// and gives no reference to a control that is there but can't be seen, such as a styled checkbox.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Around } from "@climbos/engine";
import type { Frame, JSHandle, Page as Tab } from "playwright";

/** The library as text, because a strict site would refuse to load it. */
export const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
/** Lines a page may give (more than a reader is told, so a cut is known), characters of one run of text, frames read, and how deep. */
const MOST_LINES = 2400, MOST_TEXT = 4000, MOST_FRAMES = 12, DEEPEST = 3;
/** Characters of a whole page, and milliseconds spent on one frame. The browser gives a page 8 seconds in all. */
const MOST_CHARS = 600_000, LONGEST = 4000;

/**
 * Put in every page before it loads, only for people who hear it. It remembers which elements a page listens for clicks on, since nothing else tells,
 * and opens closed shadow roots, because a real screen reader reads what is in them. Roots written closed in the HTML itself stay closed.
 */
export const LISTENS = `(() => {
const heard = new WeakSet(), on = EventTarget.prototype.addEventListener, attach = Element.prototype.attachShadow;
EventTarget.prototype.addEventListener = function (kind) { try { if (/^(click|mousedown|mouseup)$/.test(kind) && this instanceof Element) heard.add(this); } catch (e) {} return on.apply(this, arguments); };
if (attach) Element.prototype.attachShadow = function (how) { return attach.call(this, how && how.mode === 'closed' ? {...how, mode: 'open'} : how); };
Object.defineProperty(window, '__wgHears', {value: heard});
})();`;

/** Runs in the page with `s` ({axe, ids, els, next}, kept outside the page's reach), `own`, `most`, `chars`, `longest` and `long`. Returns lines in the format heardOf reads. A frame leaves a line of its own: "frame N name". A page that goes on ends with "cut". */
const READ = String.raw`
const { axe } = s, doc = document, out = [], K = axe.commons, until = performance.now() + longest;
let used = 0, cut = false;
const full = () => cut || (cut = out.length >= most || used > chars || performance.now() > until);
if (!doc.body) return out;
const tree = axe.setup(doc.documentElement), top = Array.isArray(tree) ? tree[0] : tree;
try {
  const q = t => JSON.stringify(String(t)), tidy = t => String(t || '').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
  // Icon fonts draw with letters no language has. Nothing reads them out.
  const spoken = t => tidy(String(t || '').replace(/[\ue000-\uf8ff]|[\u{f0000}-\u{10fffd}]/gu, ' '));
  const ref = e => { let n = s.ids.get(e); if (!n) { n = s.next++; s.ids.set(e, n); s.els.set(n, e); } return n; };
  const seen = v => K.dom.isVisibleToScreenReaders(v), at = (v, n) => v.attr(n), kids = v => v.children || [];
  const CONTROL = new Set(['link','button','checkbox','radio','switch','textbox','searchbox','combobox','listbox','option','menuitem','menuitemcheckbox','menuitemradio','tab','treeitem','slider','spinbutton']);
  const NAMELESS = new Set(['banner','navigation','main','complementary','contentinfo','search','dialog','alertdialog','alert','status','log','video','audio','table']);
  const NAMED = new Set(['region','form','group','radiogroup','toolbar','menu','menubar','tablist','tabpanel','tree','grid','figure','article','math']);
  const LIVE = new Set(['alert','status','log']);
  const WRITTEN = /^(text|heading|img|row)$/;
  const field = r => r === 'textbox' || r === 'searchbox' || r === 'spinbutton';
  const editable = e => e.isContentEditable && !(e.parentElement && e.parentElement.isContentEditable);
  const roleOf = v => { const n = v.props.nodeName, e = v.actualNode; return n === 'video' || n === 'audio' ? n : K.aria.getRole(v) || (editable(e) ? 'textbox' : null); };
  // Words a style sheet adds are read out too.
  const made = (e, w) => { const c = getComputedStyle(e, w).content; return /^["']/.test(c) ? spoken(c.replace(/^["']|["']( \/ .*)?$/g, '').replace(/\\(["'\\])/g, '$1')) : ''; };
  const nameOf = v => {
    const e = v.actualNode;
    let n = spoken(K.text.accessibleTextVirtual(v));
    // Words the page sets apart are read apart, also when nothing but the style sheet separates them.
    const apart = v.props.nodeName === 'img' ? '' : spoken(plain(v)); if (apart && n.replace(/ /g, '') === apart.replace(/ /g, '')) n = apart;
    const hint = tidy(at(v, 'placeholder') || '');
    // The label's text comes with the field's own hint inside it.
    if (hint && n !== hint && n.endsWith(' ' + hint) && e.labels && e.labels.length && !at(v, 'aria-label') && !at(v, 'aria-labelledby')) n = n.slice(0, -hint.length - 1);
    if (!n && v.props.nodeName === 'input' && e.type === 'file') n = 'Choose file';
    if (!n && !field(roleOf(v))) n = [made(e, '::before'), made(e, '::after')].filter(Boolean).join(' ');
    return n;
  };
  const plain = v => v.props.nodeType === 3 ? (v.parent && seen(v.parent) ? v.props.nodeValue : '') : at(v, 'aria-hidden') === 'true' ? '' : v.props.nodeName === 'img' ? ' ' + nameOf(v) + ' ' : kids(v).map(c => c.props.nodeType !== 1 || /^(inline|contents)$/.test(getComputedStyle(c.actualNode).display) ? plain(c) : ' ' + plain(c) + ' ').join('');
  let active = doc.activeElement; while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  if (active === doc.body || active === doc.documentElement) active = null;
  const target = location.hash.length > 1 ? doc.querySelector(':target') : null;
  let buf = '', from = null, live = 0, mine = 0, card = null, focusNext = false, targetNext = false;
  const line = (e, role, name, marks, text) => {
    if (e && e === active) focusNext = true;
    const m = [...marks, 'ref=e' + ref(e)];
    if (focusNext) m.push('active'); if (targetNext) m.push('target'); if (live) m.push('live'); if (mine) m.push('own');
    if (card && WRITTEN.test(role)) { m.push('clickable'); s.cards.set(e, card); }
    focusNext = targetNext = false;
    const said = '- ' + role + (name ? ' ' + q(name) : '') + m.map(x => ' [' + x + ']').join('') + (text ? ': ' + q(text) : '');
    used += said.length; out.push(said);
  };
  const flush = () => { const t = spoken(buf); buf = ''; for (let n = 0; n < t.length && !full(); n += long) line(from, 'text', '', [], t.slice(n, n + long)); from = null; };
  const about = v => { const ids = tidy(at(v, 'aria-describedby') || ''), root = v.actualNode.getRootNode(); const t = spoken(ids ? ids.split(' ').map(i => { const e = root.getElementById && root.getElementById(i); return e ? e.textContent : ''; }).join(' ') : at(v, 'aria-description') || ''); if (t) out.push('  - /description: ' + q(t.slice(0, 400))); };
  const states = (v, role) => {
    const e = v.actualNode, m = [], n = v.props.nodeName, aria = (k, as) => { const x = at(v, 'aria-' + k); if (x && x !== 'undefined') m.push((as || k) + '=' + x.replace(/[^\w-]/g, '')); };
    if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role)) { if (n === 'input') m.push('checked=' + (e.indeterminate ? 'mixed' : e.checked)); else m.push('checked=' + (at(v, 'aria-checked') || 'false').replace(/\W/g, '')); }
    if (/^(tab|option|treeitem)$/.test(role) && at(v, 'aria-selected') === 'true') m.push('selected');
    if (n === 'summary') m.push('expanded=' + !!(e.parentElement && e.parentElement.open)); else aria('expanded');
    aria('pressed'); aria('current');
    if (e.matches(':disabled') || at(v, 'aria-disabled') === 'true') m.push('disabled');
    if (e.required || at(v, 'aria-required') === 'true') m.push('required');
    if (field(role) && (e.readOnly || at(v, 'aria-readonly') === 'true')) m.push('readonly');
    aria('invalid');
    return m;
  };
  const held = (v, role) => {
    const e = v.actualNode;
    if (v.props.nodeName === 'select') return [...e.selectedOptions].map(o => tidy(o.label || o.text)).join(', ');
    if (e.type === 'password') return '•'.repeat(Math.min(20, e.value.length));
    if (e.type === 'file') return '';
    if (field(role) || role === 'slider' || role === 'combobox') { const x = 'value' in e && typeof e.value === 'string' ? e.value : at(v, 'aria-valuetext') || at(v, 'aria-valuenow') || (editable(e) || role === 'combobox' ? plain(v) : ''); return tidy(x).slice(0, 400); }
    return '';
  };
  // Controls inside a control or a heading, which a reader also stops at.
  const inner = (v, found = []) => { for (const c of kids(v)) if (c.props.nodeType === 1) { const r = roleOf(c); if (seen(c) && CONTROL.has(r)) found.push(c); else inner(c, found); } return found; };
  const levelOf = v => { const x = Number(at(v, 'aria-level')) || Number((/^h([1-6])$/.exec(v.props.nodeName) || [])[1]) || 2; return Math.min(9, Math.max(1, x)); };
  const headingIn = v => { for (const c of kids(v)) if (c.props.nodeType === 1 && seen(c)) { if (roleOf(c) === 'heading') return c; const h = headingIn(c); if (h) return h; } return null; };
  const control = (v, role, level) => {
    flush();
    const e = v.actualNode, n = v.props.nodeName, h = level ? null : role === 'link' || role === 'button' ? headingIn(v) : null, name = nameOf(v), held_ = held(v, role);
    const marks = states(v, role); if (level || h) marks.unshift('level=' + (level || levelOf(h)));
    line(e, role, name, marks, held_);
    // The headings list says the heading's own words, not all that the link around it says.
    const own_ = h ? nameOf(h) : ''; if (own_ && own_ !== name) out.push('  - /heading: ' + q(own_.slice(0, 400)));
    if (n === 'select') { for (const o of [...e.options].slice(0, 41)) out.push('  - option ' + q(tidy(o.label || o.text).slice(0, 200))); about(v); return; }
    about(v);
    if (role === 'combobox' || role === 'listbox') { for (const c of kids(v)) walk(c); flush(); return; }
    if (!field(role)) for (const c of inner(v)) control(c, roleOf(c));
  };
  const hears = window.__wgHears, parentOf = e => e.parentElement || (e.getRootNode().host || null);
  const hand = e => /pointer$/.test(getComputedStyle(e).cursor);
  /** 'hand' when the mouse pointer says it can be pressed from here on, 'hears' when only a listener does, else null. */
  const presses = v => {
    const e = v.actualNode; if (/^(html|body|label|iframe|frame)$/.test(v.props.nodeName) || !e.getBoundingClientRect) return null;
    const up = parentOf(e); if (hand(e) && !(up && hand(up))) return 'hand';
    return e.onclick || e.hasAttribute('onclick') || e.onmousedown || e.onmouseup || (hears && hears.has(e)) ? 'hears' : null;
  };
  const within = v => { for (const c of kids(v)) if (c.props.nodeType === 1 && seen(c) && (presses(c) || within(c))) return true; return false; };
  // Something small that takes a click and has nothing else in it to stop at.
  const PLAIN = /^(none|presentation|generic|listitem|paragraph|cell|gridcell|strong|emphasis|term|definition|caption|code|time|mark)$/;
  const lone = (v, role) => { if (role && !PLAIN.test(role)) return null; if (inner(v).length || headingIn(v) || within(v)) return null; const t = tidy(at(v, 'aria-label') || '') || spoken(plain(v)) || nameOf(v), r = v.actualNode.getBoundingClientRect(); return t.length <= 200 && (t || r.width > 1 && r.height > 1) ? { name: t } : null; };
  const gauge = (v, role) => {
    const e = v.actualNode, said = tidy(at(v, 'aria-valuetext') || ''), now = tidy(at(v, 'aria-valuenow') || ''), n = v.props.nodeName;
    if (said || now) return said || now;
    if (n === 'progress') return e.position < 0 ? '' : Math.round(e.position * 100) + '%';
    return n === 'meter' && e.max > e.min ? Math.round((e.value - e.min) / (e.max - e.min) * 100) + '%' : '';
  };
  const listed = v => { let n = 0; for (const c of kids(v)) if (c.props.nodeType === 1) { const r = roleOf(c); if (r === 'listitem') { if (seen(c)) n++; } else if (!r || /^(none|presentation|generic)$/.test(r)) n += listed(c); } return n; };
  const owned = new Set();
  for (const v of axe.utils.querySelectorAll(tree, '[aria-owns]')) for (const i of tidy(at(v, 'aria-owns')).split(' ')) { const e = v.actualNode.getRootNode().getElementById?.(i); if (e && !e.contains(v.actualNode) && e !== v.actualNode) owned.add(e); }
  const ownedBy = v => tidy(at(v, 'aria-owns') || '').split(' ').filter(Boolean).map(i => v.actualNode.getRootNode().getElementById?.(i)).filter(e => e && owned.has(e)).map(e => axe.utils.getNodeFromTree(e)).filter(Boolean);
  const inside = v => {
    const e = v.actualNode, before = made(e, '::before'), after = made(e, '::after');
    if (before && seen(v)) { from = from || e; buf += ' ' + before + ' '; }
    // What is folded away isn't read, only the line that opens it.
    const all = kids(v), shut = v.props.nodeName === 'details' && !e.open;
    for (const c of shut ? all.filter(c => c.props.nodeName === 'summary').slice(0, 1) : all) walk(c);
    for (const c of ownedBy(v)) walk(c, true);
    if (after && seen(v)) { from = from || e; buf += ' ' + after + ' '; }
  };
  const row = v => {
    const cells = []; let rich = false;
    const look = x => { for (const c of kids(x)) if (c.props.nodeType === 1) { const n = c.props.nodeName; if (n === 'td' || n === 'th' || /^(cell|gridcell|columnheader|rowheader)$/.test(roleOf(c) || '')) cells.push(c); else look(c); } };
    look(v);
    for (const c of cells) if (inner(c).length || headingIn(c) || presses(c) || within(c) || axe.utils.querySelectorAll(c, 'table,iframe').length) rich = true;
    return rich ? null : cells.filter(seen).map(c => spoken(plain(c)) || 'blank');
  };
  function walk(v, called) {
    if (full()) return;
    if (v.props.nodeType === 3) { if (v.parent && seen(v.parent)) { if (!from && v.props.nodeValue.trim()) from = v.actualNode.parentElement; buf += v.props.nodeValue; } return; }
    if (v.props.nodeType !== 1) return;
    const e = v.actualNode, n = v.props.nodeName;
    if (/^(script|style|noscript|template|head|link|meta|title|defs|desc|symbol|metadata|clippath|mask|pattern)$/.test(n) || at(v, 'aria-hidden') === 'true' || (owned.has(e) && !called)) return;
    const style = getComputedStyle(e);
    if (style.display === 'none') return;
    if (n === 'br') { buf += ' '; return; }
    // Words drawn at a place of their own.
    if (n === 'text' && e.ownerSVGElement) { if (seen(v)) { buf += ' '; for (const c of kids(v)) walk(c); buf += ' '; } return; }
    const role = roleOf(v), there = seen(v), flows = style.display === 'inline' || style.display === 'contents';
    const mark = own && e.matches(own), speaks = LIVE.has(role) || (at(v, 'aria-live') && at(v, 'aria-live') !== 'off') || n === 'output';
    if (mark) { flush(); mine++; } if (speaks) { flush(); live++; }
    const click = there && !CONTROL.has(role) ? presses(v) : null, was_ = card;
    if (e === active && !CONTROL.has(role)) { flush(); focusNext = true; } if (e === target) { flush(); targetNext = true; }
    body: {
      if (!there) { inside(v); break body; }
      if (n === 'iframe' || n === 'frame') { flush(); const x = e.getBoundingClientRect(); if (x.width > 1 && x.height > 1) out.push('frame ' + ref(e) + ' ' + q(nameOf(v))); break body; }
      if (CONTROL.has(role)) { control(v, role); break body; }
      if (click) {
        const one = lone(v, role);
        if (one) { flush(); const c = card; card = null; line(e, 'clickable', one.name, [], ''); card = c; about(v); break body; }
        if (click === 'hand' || role === 'heading' || role === 'img') { flush(); card = e; }
      }
      if (n === 'svg' && !(at(v, 'role') === 'img' || nameOf(v))) { flush(); inside(v); flush(); break body; }
      if (role === 'img' || n === 'svg' || /^graphics/.test(role || '')) {
        flush(); const name = nameOf(v), x = e.getBoundingClientRect();
        // A dot of one pixel counts visitors. It is skipped unless it says something.
        if (name || n !== 'img' || at(v, 'width') !== '1' && at(v, 'height') !== '1' && !(e.complete && e.naturalWidth === 1 && x.width <= 1)) { line(e, 'img', name, [], ''); about(v); }
        break body;
      }
      if (role === 'heading') {
        flush(); const name = nameOf(v), all = inner(v), level = levelOf(v);
        if (all.length === 1 && nameOf(all[0]) === name && name) { control(all[0], roleOf(all[0]), level); break body; }
        line(e, 'heading', name, ['level=' + level], ''); for (const c of all) control(c, roleOf(c)); break body;
      }
      if (role === 'table' || role === 'grid' || role === 'treegrid') {
        flush(); const name = nameOf(v) === spoken(plain(v)) ? '' : nameOf(v), cap = kids(v).find(c => c.props.nodeName === 'caption');
        if (n === 'table' && role === 'table' && !K.table.isDataTable(e)) { inside(v); flush(); break body; }
        line(e, 'table', (cap && spoken(plain(cap))) || name, [], '');
        const rows = x => { for (const c of kids(x)) if (c.props.nodeType === 1 && c !== cap) { if (c.props.nodeName === 'tr' || roleOf(c) === 'row') { if (!seen(c) || full()) continue; const cells = row(c); if (cells) { if (cells.length) { const k = card; if (presses(c)) card = c.actualNode; line(c.actualNode, 'row', cells.join(', '), [], ''); card = k; } } else { inside(c); flush(); } } else rows(c); } };
        rows(v); break body;
      }
      if (role === 'meter' || role === 'progressbar') { flush(); const name = nameOf(v), at_ = gauge(v, role); if (name || at_) { line(e, role, name, [], at_); about(v); } break body; }
      const size = role === 'list' ? listed(v) : 0;
      if (size) {
        flush(); const was = out.length, f = focusNext, t = targetNext; line(e, 'list', at(v, 'aria-label') || at(v, 'aria-labelledby') ? nameOf(v) : '', ['size=' + size], '');
        inside(v); flush();
        if (out.length === was + 1) { out.pop(); focusNext = f; targetNext = t; }
        break body;
      }
      const name = NAMELESS.has(role) || NAMED.has(role) ? nameOf(v) : '';
      if (NAMELESS.has(role) || (NAMED.has(role) && name)) {
        flush(); const was = out.length, f = focusNext, t = targetNext; line(e, role === 'log' ? 'status' : role, /^(alert|status|log)$/.test(role) ? tidy(at(v, 'aria-label') || '') : name, states(v, role), ''); about(v);
        inside(v); flush();
        // A place with no name and nothing in it is passed over.
        if (out.length === was + 1 && !name && role !== 'video' && role !== 'audio') { out.pop(); focusNext = f; targetNext = t; }
        break body;
      }
      if (!flows) flush();
      inside(v);
      if (!flows) flush();
    }
    if (card !== was_) { flush(); card = was_; }
    if (mark) { flush(); mine--; } if (speaks) { flush(); live--; }
  }
  // An open dialog that says nothing else can be used is all a screen reader offers.
  const shows = v => { const e = v.actualNode, r = e.getBoundingClientRect(); return seen(v) && r.width > 1 && r.height > 1 && getComputedStyle(e).visibility === 'visible' && +getComputedStyle(e).opacity > 0; };
  const modals = axe.utils.querySelectorAll(tree, 'dialog,[aria-modal="true"]').filter(v => { const e = v.actualNode; try { if (e.matches(':modal')) return true; } catch {} return at(v, 'aria-modal') === 'true' && /dialog$/.test(roleOf(v) || '') && shows(v) && (inner(v).length || spoken(plain(v))); });
  const open = modals.find(v => active && v.actualNode.contains(active)) || modals[modals.length - 1];
  walk(open || axe.utils.getNodeFromTree(doc.body) || top); flush();
} finally { axe.teardown(); }
if (cut) out.push('cut');
return out;`;

/** Focuses element `n`. "gone", "no" when the keyboard can't get there, "yes", or "arrows" and "across" when its list has the focus and the arrow keys lead there, down or to the side. */
const FOCUS = String.raw`
const e = s.els.get(n);
if (!e || !e.isConnected || (e.checkVisibility && !e.checkVisibility({ visibilityProperty: true }))) return 'gone';
const has = x => { const a = x.getRootNode().activeElement; return a === x || !!(x.shadowRoot && x.shadowRoot.activeElement); };
e.focus({ preventScroll: false });
if (has(e)) return 'yes';
// Words in a card that takes the click: the keyboard gets there when the card itself takes the focus.
const card = s.cards.get(e);
if (card && card !== e && card.tabIndex >= 0) { card.focus(); if (has(card)) return 'yes'; }
// The words of a label press what they belong to.
const of = e.closest('label')?.control;
if (of) { of.focus(); if (has(of)) return 'yes'; }
const role = e.getAttribute('role') || '', root = e.getRootNode();
if (/^(menuitem|menuitemcheckbox|menuitemradio|treeitem|tab|row|gridcell)$/.test(role)) {
  // A menu can keep the focus itself and only mark the item it is at. Or what opened it keeps it.
  const box = e.closest('[role=menu],[role=menubar],[role=tree],[role=tablist],[role=grid],[role=treegrid]');
  const keeper = box && (box.hasAttribute('tabindex') ? box : box.id && [...root.querySelectorAll('[aria-activedescendant]')].find(x => ((x.getAttribute('aria-controls') || '') + ' ' + (x.getAttribute('aria-owns') || '')).split(/\s+/).includes(box.id)));
  if (!keeper) return 'no';
  if (!has(keeper)) keeper.focus();
  return !has(keeper) ? 'no' : /^(menubar|tablist)$/.test(box.getAttribute('role')) || box.getAttribute('aria-orientation') === 'horizontal' ? 'across' : 'arrows';
}
if (role !== 'option') return 'no';
const list = e.closest('[role=listbox]');
const keeper = list && ([...root.querySelectorAll('[aria-controls],[aria-owns]')].find(x => list.id && ((x.getAttribute('aria-controls') || '') + ' ' + (x.getAttribute('aria-owns') || '')).split(/\s+/).includes(list.id)) || list);
if (!keeper) return 'no';
if (!has(keeper)) keeper.focus();
return has(keeper) ? 'arrows' : 'no';`;
const THERE = String.raw`const e = s.els.get(n), a = e && e.getRootNode().activeElement; return !!e && (a === e || (!!a && !!e.id && a.getAttribute('aria-activedescendant') === e.id));`;
/** What the keyboard gets to in the card element `n` belongs to, and the addresses it gets to on the page. */
const AROUND = String.raw`
const e = s.els.get(n);
if (!e || !e.isConnected) return null;
const free = x => x.matches('a[href],area[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[contenteditable]:not([contenteditable=false])') && x.tabIndex >= 0 && !x.matches(':disabled') && !x.closest('[inert]') && (!x.checkVisibility || x.checkVisibility({ visibilityProperty: true }));
const all = (r, out) => { for (const x of r.querySelectorAll('*')) { if (out.length >= most) break; if (free(x)) out.push(x); if (x.shadowRoot) all(x.shadowRoot, out); } return out; };
const to = x => { const h = x.matches('a,area') ? x.getAttribute('href') || '' : ''; return h && !h.trim().startsWith('#') && /^https?:/.test(x.href) ? x.href.slice(0, 2000) : ''; };
return { inside: all(s.cards.get(e) || e, []).map(to), page: [...new Set(all(document, []).map(to).filter(Boolean))] };`;
/** Presses element `n`: "keys" when it has the focus and answers to a key by itself, else a click is sent to it through the page's own events, as VoiceOver and NVDA do. */
const PRESS = String.raw`
const e = s.els.get(n);
if (!e || !e.isConnected) return 'gone';
const a = e.getRootNode().activeElement;
if (a === e && e.matches('a[href],area[href],button,summary,input:is([type=checkbox],[type=radio],[type=submit],[type=button],[type=image],[type=reset],[type=file],[type=color])')) return 'keys';
if (a && a !== e && e.id && a.getAttribute('aria-activedescendant') === e.id) return 'keys';
const r = e.getBoundingClientRect(), how = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
for (const [kind, buttons] of [['mouseover', 0], ['mousedown', 1], ['mouseup', 0], ['click', 0]]) if (e.isConnected) e.dispatchEvent(new MouseEvent(kind, { ...how, buttons }));
return 'clicked';`;
const REVEAL = String.raw`const e = s.els.get(n); if (e && e.isConnected) e.scrollIntoView({ block: 'start', behavior: 'instant' });`;

type State = { ear: JSHandle; first: number };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The ears of one tab: what was read last, and which element each number means. */
export class Ears {
  private at = new Map<Frame, State>();
  private next = 1;
  /** The frame the keyboard is in, when an item in it was the last to get the focus. */
  frame: Frame | null = null;
  constructor(private tab: Tab) {}

  private async state(frame: Frame): Promise<State> {
    const known = this.at.get(frame);
    // A handle dies with its document, so a page that replaced it is read afresh and old numbers mean nothing.
    if (known && (await known.ear.evaluate(() => true).catch(() => false))) return known;
    const first = this.next;
    this.next += 1_000_000;
    // The page never sees the library: whatever it had under that name is put back.
    const ear = await frame.evaluateHandle(([source, from]) => {
      const w = window as unknown as Record<string, unknown>, had = Object.getOwnPropertyDescriptor(w, "axe");
      new Function(source as string).call(window);
      const axe = w.axe;
      delete w.axe;
      if (had) Object.defineProperty(w, "axe", had);
      return { axe, ids: new WeakMap(), els: new Map(), cards: new WeakMap(), next: from };
    }, [axe, first] as const);
    const state = { ear, first };
    this.at.set(frame, state);
    return state;
  }
  private async in<T>(frame: Frame, s: State, script: string, more: Record<string, unknown>): Promise<T> {
    return (await frame.evaluate(([ear, body, names, values]) => (new Function("s", ...(names as string[]), body as string) as (...a: unknown[]) => unknown)(ear, ...(values as unknown[])), [s.ear, script, Object.keys(more), Object.values(more)] as unknown[])) as T;
  }
  private async read(frame: Frame, own: string | null, deep: number, budget: { frames: number; lines: number; chars: number; cut: boolean }): Promise<string[]> {
    const s = await this.state(frame), out: string[] = [];
    const got = await this.in<string[]>(frame, s, READ, { own, most: budget.lines, chars: budget.chars, longest: LONGEST, long: MOST_TEXT });
    if (got.at(-1) === "cut") { got.pop(); budget.cut = true; }
    budget.lines -= got.length; budget.chars -= got.reduce((n, l) => n + l.length, 0);
    for (const line of got) {
      const inner = /^frame (\d+) (.*)$/.exec(line);
      if (!inner) { out.push(line); continue; }
      if (deep >= DEEPEST || budget.frames-- <= 0 || budget.lines <= 0) { budget.cut = true; continue; }
      const child = await this.childOf(frame, s, Number(inner[1]));
      // A frame that can't be read says nothing, as an empty one does.
      const lines = child ? await this.read(child, own, deep + 1, budget).catch(() => []) : [];
      if (lines.length) out.push(`- iframe${inner[2] === '""' ? "" : ` ${inner[2]}`} [ref=e${inner[1]}]`, ...lines);
    }
    return out;
  }
  private async childOf(frame: Frame, s: State, n: number): Promise<Frame | null> {
    const h = await frame.evaluateHandle(([ear, k]) => (ear as { els: Map<number, Element> }).els.get(k as number) ?? null, [s.ear, n] as unknown[]);
    try { return (await h.asElement()?.contentFrame()) ?? null; } finally { await h.dispose().catch(() => {}); }
  }
  async heard(own?: string): Promise<string | null> {
    const budget = { frames: MOST_FRAMES, lines: MOST_LINES, chars: MOST_CHARS, cut: false };
    try { const lines = await this.read(this.tab.mainFrame(), own ?? null, 0, budget); return [...lines, ...(budget.cut ? ["- /cut"] : [])].join("\n"); }
    catch (e) { if (!this.tab.isClosed()) console.error("screen reader", e instanceof Error ? e.message.slice(0, 300) : e); return null; }
  }
  private find(ref: string): { frame: Frame; s: State; n: number } | null {
    const n = /^e(\d{1,12})$/.test(ref) ? Number(ref.slice(1)) : 0;
    for (const [frame, s] of this.at) if (n >= s.first && n < s.first + 1_000_000 && !frame.isDetached()) return { frame, s, n };
    return null;
  }
  async focusOn(ref: string): Promise<boolean | null> {
    const at = this.find(ref);
    if (!at) return false;
    const ask = (script: string) => this.in<unknown>(at.frame, at.s, script, { n: at.n });
    try {
      const got = await ask(FOCUS);
      if (got === "gone") return false;
      if (got === "no") return null;
      this.frame = at.frame === this.tab.mainFrame() ? null : at.frame;
      if (got === "yes") return true;
      // A list a website made itself keeps the focus in one place and is moved through with the arrow keys.
      for (let n = 0; n < 60; n++) { if (await ask(THERE)) return true; await this.tab.keyboard.press(got === "across" ? "ArrowRight" : "ArrowDown"); await wait(40); }
      return null;
    } catch { return false; }
  }
  async around(ref: string): Promise<Around | null> {
    const at = this.find(ref);
    return at ? await this.in<Around | null>(at.frame, at.s, AROUND, { n: at.n, most: 500 }).catch(() => null) : null;
  }
  async pressOn(ref: string, key: "Enter" | "Space"): Promise<void> {
    const at = this.find(ref);
    // A click that leaves the page takes the answer with it.
    const did = at && (await this.in<string>(at.frame, at.s, PRESS, { n: at.n }).catch(() => "clicked"));
    if (did === "keys") await this.tab.keyboard.press(key);
  }
  async reveal(ref: string): Promise<void> { const at = this.find(ref); if (at) await this.in(at.frame, at.s, REVEAL, { n: at.n }).catch(() => {}); }
}
