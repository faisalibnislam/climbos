// Reads a page as a screen reader does, for people who hear it instead of seeing it. Names, roles and what is hidden come from axe-core,
// the same library the accessibility checks use, so "button, no name" is the page's fault and not ours. The order is the page's own.
// Playwright's snapshot isn't used: the kind with references also lists what aria-hidden hides, leaves out pictures without a description
// and gives no reference to a control that is there but can't be seen, such as a styled checkbox.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Frame, JSHandle, Page as Tab } from "playwright";

/** The library as text, because a strict site would refuse to load it. */
export const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
/** Lines a page may give (more than a reader is told, so a cut is known), characters of one run of text, frames read, and how deep. */
const MOST_LINES = 600, MOST_TEXT = 4000, MOST_FRAMES = 12, DEEPEST = 3;

/** Runs in the page with `s` ({axe, ids, els, next}, kept outside the page's reach), `own`, `most` and `long`. Returns lines in the format heardOf reads. A frame leaves a line of its own: "frame N name". */
const READ = String.raw`
const { axe } = s, doc = document, out = [], K = axe.commons;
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
  const NAMED = new Set(['region','form','group','radiogroup','toolbar','menu','menubar','tablist','tabpanel','tree','grid','figure','article','progressbar','meter','math']);
  const LIVE = new Set(['alert','status','log']);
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
  let buf = '', from = null, live = 0, mine = 0, focusNext = false, targetNext = false;
  const line = (e, role, name, marks, text) => {
    if (e && e === active) focusNext = true;
    const m = [...marks, 'ref=e' + ref(e)];
    if (focusNext) m.push('active'); if (targetNext) m.push('target'); if (live) m.push('live'); if (mine) m.push('own');
    focusNext = targetNext = false;
    out.push('- ' + role + (name ? ' ' + q(name) : '') + m.map(x => ' [' + x + ']').join('') + (text ? ': ' + q(text) : ''));
  };
  const flush = () => { const t = spoken(buf); buf = ''; if (t) line(from, 'text', '', [], t.slice(0, long)); from = null; };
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
    if (n === 'select') { for (const o of [...e.options].slice(0, 41)) out.push('  - option ' + q(tidy(o.label || o.text).slice(0, 200))); about(v); return; }
    about(v);
    if (role === 'combobox' || role === 'listbox') { for (const c of kids(v)) walk(c); flush(); return; }
    if (!field(role)) for (const c of inner(v)) control(c, roleOf(c));
  };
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
    for (const c of cells) if (inner(c).length || headingIn(c) || axe.utils.querySelectorAll(c, 'table,iframe').length) rich = true;
    return rich ? null : cells.filter(seen).map(c => spoken(plain(c)) || 'blank');
  };
  function walk(v, called) {
    if (out.length >= most) return;
    if (v.props.nodeType === 3) { if (v.parent && seen(v.parent)) { if (!from && v.props.nodeValue.trim()) from = v.actualNode.parentElement; buf += v.props.nodeValue; } return; }
    if (v.props.nodeType !== 1) return;
    const e = v.actualNode, n = v.props.nodeName;
    if (/^(script|style|noscript|template|head|link|meta|title)$/.test(n) || at(v, 'aria-hidden') === 'true' || (owned.has(e) && !called)) return;
    const style = getComputedStyle(e);
    if (style.display === 'none') return;
    if (n === 'br') { buf += ' '; return; }
    const role = roleOf(v), there = seen(v), flows = style.display === 'inline' || style.display === 'contents';
    const mark = own && e.matches(own), speaks = LIVE.has(role) || (at(v, 'aria-live') && at(v, 'aria-live') !== 'off') || n === 'output';
    if (mark) { flush(); mine++; } if (speaks) { flush(); live++; }
    if (e === active && !CONTROL.has(role)) { flush(); focusNext = true; } if (e === target) { flush(); targetNext = true; }
    body: {
      if (!there) { inside(v); break body; }
      if (n === 'iframe' || n === 'frame') { flush(); const x = e.getBoundingClientRect(); if (x.width > 1 && x.height > 1) out.push('frame ' + ref(e) + ' ' + q(nameOf(v))); break body; }
      if (CONTROL.has(role)) { control(v, role); break body; }
      if (n === 'svg' && !(at(v, 'role') === 'img' || nameOf(v))) break body;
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
        const rows = x => { for (const c of kids(x)) if (c.props.nodeType === 1 && c !== cap) { if (c.props.nodeName === 'tr' || roleOf(c) === 'row') { if (!seen(c) || out.length >= most) continue; const cells = row(c); if (cells) { if (cells.length) line(c.actualNode, 'row', cells.join(', '), [], ''); } else { inside(c); flush(); } } else rows(c); } };
        rows(v); break body;
      }
      const name = NAMELESS.has(role) || NAMED.has(role) ? nameOf(v) : '';
      if (NAMELESS.has(role) || (NAMED.has(role) && name)) {
        flush(); const was = out.length, f = focusNext, t = targetNext; line(e, role === 'log' ? 'status' : role, /^(alert|status|log)$/.test(role) ? tidy(at(v, 'aria-label') || '') : name, states(v, role), role === 'progressbar' || role === 'meter' ? tidy(at(v, 'aria-valuetext') || at(v, 'aria-valuenow') || '') : ''); about(v);
        inside(v); flush();
        // A place with no name and nothing in it is passed over.
        if (out.length === was + 1 && !name && role !== 'video' && role !== 'audio') { out.pop(); focusNext = f; targetNext = t; }
        break body;
      }
      if (!flows) flush();
      inside(v);
      if (!flows) flush();
    }
    if (mark) { flush(); mine--; } if (speaks) { flush(); live--; }
  }
  // An open dialog that says nothing else can be used is all a screen reader offers.
  const shows = v => { const e = v.actualNode, r = e.getBoundingClientRect(); return seen(v) && r.width > 1 && r.height > 1 && getComputedStyle(e).visibility === 'visible' && +getComputedStyle(e).opacity > 0; };
  const modals = axe.utils.querySelectorAll(tree, 'dialog,[aria-modal="true"]').filter(v => { const e = v.actualNode; try { if (e.matches(':modal')) return true; } catch {} return at(v, 'aria-modal') === 'true' && /dialog$/.test(roleOf(v) || '') && shows(v) && (inner(v).length || spoken(plain(v))); });
  const open = modals.find(v => active && v.actualNode.contains(active)) || modals[modals.length - 1];
  walk(open || axe.utils.getNodeFromTree(doc.body) || top); flush();
} finally { axe.teardown(); }
return out;`;

/** Focuses element `n`. "gone", "no" when the keyboard can't get there, "yes", or "arrows" when its list has the focus and the arrow keys lead there. */
const FOCUS = String.raw`
const e = s.els.get(n);
if (!e || !e.isConnected || (e.checkVisibility && !e.checkVisibility({ visibilityProperty: true }))) return 'gone';
const has = x => { const a = x.getRootNode().activeElement; return a === x || !!(x.shadowRoot && x.shadowRoot.activeElement); };
e.focus({ preventScroll: false });
if (has(e)) return 'yes';
if (e.getAttribute('role') !== 'option') return 'no';
const list = e.closest('[role=listbox]'), root = e.getRootNode();
const keeper = list && ([...root.querySelectorAll('[aria-controls],[aria-owns]')].find(x => list.id && ((x.getAttribute('aria-controls') || '') + ' ' + (x.getAttribute('aria-owns') || '')).split(/\s+/).includes(list.id)) || list);
if (!keeper) return 'no';
if (!has(keeper)) keeper.focus();
return has(keeper) ? 'arrows' : 'no';`;
const THERE = String.raw`const e = s.els.get(n), a = e && e.getRootNode().activeElement; return !!e && (a === e || (!!a && !!e.id && a.getAttribute('aria-activedescendant') === e.id));`;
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
      return { axe, ids: new WeakMap(), els: new Map(), next: from };
    }, [axe, first] as const);
    const state = { ear, first };
    this.at.set(frame, state);
    return state;
  }
  private async in<T>(frame: Frame, s: State, script: string, more: Record<string, unknown>): Promise<T> {
    return (await frame.evaluate(([ear, body, names, values]) => (new Function("s", ...(names as string[]), body as string) as (...a: unknown[]) => unknown)(ear, ...(values as unknown[])), [s.ear, script, Object.keys(more), Object.values(more)] as unknown[])) as T;
  }
  private async read(frame: Frame, own: string | null, deep: number, budget: { frames: number; lines: number }): Promise<string[]> {
    const s = await this.state(frame), out: string[] = [];
    for (const line of await this.in<string[]>(frame, s, READ, { own, most: budget.lines, long: MOST_TEXT })) {
      const inner = /^frame (\d+) (.*)$/.exec(line);
      if (!inner) { out.push(line); continue; }
      if (deep >= DEEPEST || budget.frames-- <= 0) continue;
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
    try { return (await this.read(this.tab.mainFrame(), own ?? null, 0, { frames: MOST_FRAMES, lines: MOST_LINES })).join("\n"); }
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
      for (let n = 0; n < 60; n++) { if (await ask(THERE)) return true; await this.tab.keyboard.press("ArrowDown"); await wait(40); }
      return null;
    } catch { return false; }
  }
  async reveal(ref: string): Promise<void> { const at = this.find(ref); if (at) await this.in(at.frame, at.s, REVEAL, { n: at.n }).catch(() => {}); }
}
