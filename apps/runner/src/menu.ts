// The menu of a page, opened for the Design council. Only a real menu button at the top of the page is pressed, and the page may go nowhere while it is.
import type { CloudBrowser } from "./browser.ts";
import { pressable } from "./press.ts";
import { DEEP } from "./things.ts";

/** The best menu button on the screen, with its middle. One that says it opens something comes before one that is only called a menu. A link that leads to a page is never one, nor what sends a form. */
const FIND = `${DEEP}${String.raw`
const MENU = /(^|[^\p{L}])(menu|menü|menú|menù|menue|meny|valikko|navigation|navigatie|navegación|nav|hamburger|burger|меню|μενού|メニュー|菜单|選單|메뉴|القائمة|תפריט)([^\p{L}]|$)/iu, OTHER = /cart|basket|\bbag\b|account|log-?in|sign-?in|search|language|currency|locale|cookie|close|chat|user|profile|share|theme/i, seen = [], apart = t => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
const all = []; const into = r => { for (const e of r.querySelectorAll('*')) { if (all.length >= 20000) return; all.push(e); if (e.shadowRoot) into(e.shadowRoot); } }; into(document);
for (const e of all) { if (!e.matches('button,summary,[role=button],a[href^="#"],a:not([href])[onclick]') || !visible(e)) continue; const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (r.width < 8 || r.height < 8 || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight * 0.3) continue;
  if (e.tagName === 'BUTTON' && e.type === 'submit' && e.form) continue; const top = under(x, y); if (!top || !holds(e, top)) continue;
  const says = nameOf(e) + ' ' + apart(e.id) + ' ' + apart(e.getAttribute('class')) + ' ' + apart(e.getAttribute('aria-controls')), closed = e.getAttribute('aria-expanded') === 'false' || (e.tagName === 'SUMMARY' && e.parentElement && !e.parentElement.open), opens = closed || /^(true|menu|dialog)$/.test(e.getAttribute('aria-haspopup') || ''), called = MENU.test(says), inNav = !!up(e, 'header,nav,[role=banner],[role=navigation]');
  if (e.getAttribute('aria-expanded') === 'true' || OTHER.test(says) || !(called || (opens && inNav))) continue;
  seen.push({x, y, rank: (called ? 2 : 0) + (opens ? 1 : 0)}); }
seen.sort((a, b) => b.rank - a.rank); return seen[0] ? {x: seen[0].x, y: seen[0].y} : null;`}`;
/** Whether the button that was pressed says that it is open, and how many links and buttons are on the screen. */
const OPEN = `${DEEP}${String.raw`const e = under(x, y), b = up(e, '[aria-expanded],details'), all = []; const into = r => { for (const e of r.querySelectorAll('*')) { if (all.length >= 20000) return; if (e.matches(LINK + ',' + BUTTON)) all.push(e); if (e.shadowRoot) into(e.shadowRoot); } }; into(document);
return {open: !!b && (b.getAttribute('aria-expanded') === 'true' || b.open === true), shown: all.filter(l => { if (!visible(l)) return false; const r = l.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (r.width < 3 || r.height < 3 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false; const t = under(x, y); return !!t && holds(l, t); }).length};`}`;

/** Opens the page's menu and says whether it is open now. `shut` keeps the page where it is until the browser is closed. */
export async function openMenu(b: CloudBrowser, shut: () => void): Promise<boolean> {
  await b.downTo(0);
  const at = await b.run<{ x: number; y: number }>(FIND);
  if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return false;
  const what = await pressable(b, at);
  if (!what || what.link || what.submits) return false;
  const home = b.tab.url().split("#")[0], before = await b.run<{ open: boolean; shown: number }>(OPEN, at);
  shut();
  b.takeEvents();
  const started = Date.now();
  await b.click(at);
  await b.settle(started, 5);
  const after = await b.run<{ open: boolean; shown: number }>(OPEN, at), { stopped, dialog, loadError } = b.takeEvents();
  if (b.away || b.crashed || b.died || b.tab.url().split("#")[0] !== home || stopped !== null || dialog !== null || loadError !== null || !before || !after) return false;
  return (after.open && !before.open) || after.shown > before.shown + 1;
}
