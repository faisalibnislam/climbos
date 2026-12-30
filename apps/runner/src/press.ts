// What a press would do, looked up before it is made. The guard inside every page (browser.ts) stops paying, ordering and sending details, as for a visitor. The guide of a walk goes further: it presses nothing that signs in or up, sends, deletes or leaves the website.
// It goes by how a form is built first, since that is the same in every language, and by words where there is no form.
import { cutUnits, type Point } from "@climbos/engine";
import type { Frame } from "playwright";
import type { CloudBrowser } from "./browser.ts";
import { DEEP } from "./things.ts";

export type Target = { /** The words on it, or its name. */ label: string; /** The address it opens, or nothing. */ link: string; button: boolean; field: boolean; /** It sends a form. */ submits: boolean; search: boolean; /** The form puts something in a basket. */ basket: boolean; password: boolean; /** The field, or one of the form, is for a payment card or a bank account. */ card: boolean; /** Fields of the form for words, those for a search left out. */ asks: number };
const TARGET = `${DEEP}${String.raw`
let el = null; if (focus) { el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; } else el = under(x, y);
if (!el || el === document.body || el === document.documentElement) return null;
let on = up(el, BUTTON + ',' + LINK + ',' + FIELD + ',label,[onclick]') || el; if (on.tagName === 'LABEL' && on.control) on = on.control;
const field = on.matches(FIELD), form = on.form || up(on, 'form'), sends = b => (b.tagName === 'BUTTON' && b.type === 'submit') || b.matches('input[type=submit],input[type=image]'), isSearch = f => f.type === 'search' || f.getAttribute('role') === 'searchbox' || /(^|[^a-z])(search|query|q|s)([^a-z]|$)/i.test((f.name || '') + ' ' + (f.id || '')) || /search/i.test((f.placeholder || '') + ' ' + (f.getAttribute('aria-label') || ''));
const CARD = /card.?(number|no\b)|\bcvv|\bcvc|\biban\b|cc-(number|csc|exp)|kartennummer|num[eé]ro de (la )?(carte|tarjeta)/i, about = f => [f.name, f.id, f.autocomplete, f.placeholder, f.getAttribute('aria-label'), f.labels && f.labels[0] ? f.labels[0].innerText : ''].join(' ');
const fields = form ? Array.from(form.elements).filter(f => f.matches('input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image],[type=checkbox],[type=radio],[type=range],[type=number],[type=color]),textarea')) : [], words = fields.filter(f => !isSearch(f)), button = !field && sends(on) && form ? on : field && focus && form ? Array.from(form.elements).find(sends) || form : null;
const to = up(on, 'a[href]'), link = to && /^https?:$/.test(to.protocol) && (to.getAttribute('href') || '').trim()[0] !== '#' ? to.href : '';
return {label: button && button !== form ? nameOf(button) : nameOf(on), link: button ? '' : link, button: !link && !field, field, submits: !!button, search: !!form && !words.length && (fields.length > 0 || form.getAttribute('role') === 'search'), basket: !!form && /(^|[^a-z])(cart|basket|bag|trolley|warenkorb|panier|carrito|cesta|carrello|winkelwagen)([^a-z]|$)/i.test((form.getAttribute('action') || '') + ' ' + (form.id || '') + ' ' + nameOf(on)), password: fields.some(f => f.type === 'password'), card: (field ? [on] : fields).some(f => CARD.test(about(f))), asks: words.length};`}`;
/** What is at this point, or what has the focus. Null when there is nothing, or the page doesn't say. */
export async function pressable(b: CloudBrowser, at: Point | null, /** The frame it is in, when that isn't the page itself. */ where?: Frame): Promise<Target | null> {
  const t = await b.run<Target>(TARGET, { x: at?.x ?? 0, y: at?.y ?? 0, focus: at === null }, where);
  if (!t || typeof t !== "object") return null;
  return { label: cutUnits(String(t.label ?? "").replace(/\s+/g, " ").trim(), 80).trim(), link: typeof t.link === "string" && URL.canParse(t.link) ? t.link : "", button: t.button === true, field: t.field === true, submits: t.submits === true, search: t.search === true, basket: t.basket === true, password: t.password === true, card: t.card === true, asks: Number.isInteger(t.asks) ? t.asks : 0 };
}

/** Steps that a walk never takes. */
export type Final = "pay" | "send" | "sign up" | "sign in" | "delete" | "leave";
const DELETES = /\b(delete|unsubscribe|deactivate|log ?out|sign ?out|close (my |your )?account|cancel (my |your |this )?(order|booking|subscription|membership|plan|account))\b|lösch|kündig|stornier|supprim|résili|désabonn|\bborrar\b|darse de baja|cancelar (la |mi |tu )?(suscripción|cuenta|pedido)|\bexcluir\b|verwijder|\bopzeggen\b|usuń|удал|削除|退会|解約|删除|刪除|注销|삭제|탈퇴|해지|احذف|מחק/i;
const WITH = /\b(continue|sign ?(in|up)|log ?in|register|join|weiter|anmelden|continuer|connecter|continuar|iniciar sesión|continua|accedi|doorgaan|inloggen)\b.{0,12}\b(google|apple|facebook|microsoft|github|linkedin|sso|passkey)\b/i;
const JOINS = /\b(sign ?up|register|subscribe|join|create (an? |my |your )?account|start (my |your )?(free )?trial|registrieren|konto erstellen|s['’]inscrire|créer (un |mon )?compte|registrarse|crear (una )?cuenta|registrati|registreren)\b|登録|注册|註冊|가입/i;
const SENDS = /^\W*(send|submit)\b/i, PAYS = /\b(pay|payment|order|purchase|donate|buy)\b|bezahl|zahlungspflichtig|bestell|kauf|payer|commande|achat|pagar|pedido|compra|paga|ordina|betal|支払|注文|購入|付款|支付|购买|결제|주문/i;
const DELETES_AT = /(^|[/_.?&=-])(delete|unsubscribe|deactivate|log-?out|sign-?out)([/_.?&=-]|$)/i;
/** Why a press on this isn't the guide's to make. `outside` says whether an address belongs to another website. */
export function finalOf(t: Target, outside: (url: string) => boolean): Final | null {
  if (t.link) return outside(t.link) ? "leave" : DELETES.test(t.label) || DELETES_AT.test(new URL(t.link).pathname + new URL(t.link).search) ? "delete" : null;
  if (t.search || (t.field && !t.submits)) return null;
  if (WITH.test(t.label)) return "sign in";
  if (DELETES.test(t.label)) return "delete";
  if (t.submits && t.password) return JOINS.test(t.label) || t.asks > 2 ? "sign up" : "sign in";
  if (t.submits && t.card) return "pay";
  if (t.submits && t.asks > 0 && !t.basket) return JOINS.test(t.label) ? "sign up" : PAYS.test(t.label) ? "pay" : "send";
  return SENDS.test(t.label) ? "send" : null;
}
/** What the guard stopped, when it stopped a press on this. It says only which words were on it. */
export const stoppedAs = (label: string, t: Target | null): Final => (t?.password ? (JOINS.test(label) ? "sign up" : "sign in") : JOINS.test(label) ? "sign up" : PAYS.test(label) || !t?.asks ? "pay" : "send");
