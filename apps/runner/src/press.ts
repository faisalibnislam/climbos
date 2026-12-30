// What a press would do, looked up before it is made. The guard inside every page (browser.ts) stops paying, ordering and sending details, as for a visitor. The guide of a walk goes further: it presses nothing that orders, books, votes, signs in or up, sends, deletes or leaves the website. What a press sends all the same is held back by the browser (sends.ts).
// It goes by how a form is built first, since that is the same in every language, and by words where there is no form.
import { cutUnits, type Point } from "@climbos/engine";
import type { Frame } from "playwright";
import type { CloudBrowser } from "./browser.ts";
import { kindAt } from "./sends.ts";
import { DEEP } from "./things.ts";

export type Target = { /** The words on it, or its name. */ label: string; /** The address it opens, or nothing. */ link: string; button: boolean; field: boolean; /** It sends a form. */ submits: boolean; /** With POST. */ post: boolean; /** The form, or the button, searches, filters or sorts. */ search: boolean; /** The form, or the button, puts something in a basket. */ basket: boolean; /** One of several to choose from, such as a tab. */ choice: boolean; /** A link that a script on it takes over. */ scripted: boolean; password: boolean; /** The field, or one of the form, is for a payment card or a bank account. */ card: boolean; /** Fields of the form for words, those for a search left out. */ asks: number };
const TARGET = `${DEEP}${String.raw`
let el = null; if (focus) { el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; } else el = under(x, y);
if (!el || el === document.body || el === document.documentElement) return null;
let on = up(el, BUTTON + ',' + LINK + ',' + FIELD + ',label,[onclick]') || el; if (on.tagName === 'LABEL' && on.control) on = on.control;
const field = on.matches(FIELD), form = on.form || up(on, 'form'), sends = b => (b.tagName === 'BUTTON' && b.type === 'submit') || b.matches('input[type=submit],input[type=image]'), isSearch = f => f.type === 'search' || f.getAttribute('role') === 'searchbox' || /(^|[^a-z])(search|query|q|s)([^a-z]|$)/i.test((f.name || '') + ' ' + (f.id || '')) || /search/i.test((f.placeholder || '') + ' ' + (f.getAttribute('aria-label') || ''));
const CARD = /card.?(number|no\b)|\bcvv|\bcvc|\biban\b|cc-(number|csc|exp)|kartennummer|num[eé]ro de (la )?(carte|tarjeta)/i, about = f => [f.name, f.id, f.autocomplete, f.placeholder, f.getAttribute('aria-label'), f.labels && f.labels[0] ? f.labels[0].innerText : ''].join(' ');
const fields = form ? Array.from(form.elements).filter(f => f.matches('input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image],[type=checkbox],[type=radio],[type=range],[type=number],[type=color]),textarea')) : [], words = fields.filter(f => !isSearch(f)), button = !field && sends(on) && form ? on : field && focus && form ? Array.from(form.elements).find(sends) || form : null;
const to = up(on, 'a[href]'), link = to && /^https?:$/.test(to.protocol) && (to.getAttribute('href') || '').trim()[0] !== '#' ? to.href : '';
const label = button && button !== form ? nameOf(button) : nameOf(on), apart = t => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_/-]/g, ' '), path = t => { try { return new URL(t, location.href).pathname; } catch (e) { return ''; } }, about2 = form ? apart(path((button && button.getAttribute && button.getAttribute('formaction')) || form.getAttribute('action') || '') + ' ' + (form.id || '') + ' ' + (form.getAttribute('name') || '') + ' ' + (form.getAttribute('class') || '')) : '';
const BASKET = /(^|[^\p{L}])(cart|basket|shopping bag|to (my |your )?bag|trolley|warenkorb|einkaufswagen|einkaufskorb|panier|carrito|cesta|carrinho|carrello|winkelwagen|winkelmand(je)?|koszyka?|varukorg(en)?|(indkøbs)?kurv(en)?|ostoskoriin|корзину|кошик|sepete)([^\p{L}]|$)|カート|购物车|購物車|장바구니|ตะกร้า/iu, SEARCH = /(^|[^\p{L}])(search|filters?|facets?|sort|sort by|suche|filtern|sortieren|recherche|rechercher|filtrer|trier|buscar|filtrar|ordenar por|cerca|filtra|zoeken|zoek|sorteren|sök|søg|szukaj|filtruj|поиск|найти)([^\p{L}]|$)|検索|絞り込|搜索|搜尋|筛选|篩選|검색|필터/iu;
return {label, link: button ? '' : link, button: !link && !field, field, submits: !!button, post: !!button && ((button !== form && button.getAttribute('formmethod')) || form.getAttribute('method') || '').toLowerCase() === 'post', search: form ? !words.length && (fields.length > 0 || form.getAttribute('role') === 'search' || SEARCH.test(about2) || SEARCH.test(label)) : SEARCH.test(label), basket: BASKET.test(about2) || BASKET.test(label), choice: on.matches('[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],[role=menuitemradio],[role=menuitemcheckbox]'), scripted: !!link && [to, on].some(e => ['onclick', 'onmousedown', 'onpointerdown', 'data-method', 'data-turbo-method', 'data-remote', 'hx-post', 'hx-put'].some(a => e.hasAttribute(a))), password: fields.some(f => f.type === 'password'), card: (field ? [on] : fields).some(f => CARD.test(about(f))), asks: words.length};`}`;
/** What is at this point, or what has the focus. Null when there is nothing, or the page doesn't say. */
export async function pressable(b: CloudBrowser, at: Point | null, /** The frame it is in, when that isn't the page itself. */ where?: Frame): Promise<Target | null> {
  const t = await b.run<Target>(TARGET, { x: at?.x ?? 0, y: at?.y ?? 0, focus: at === null }, where);
  if (!t || typeof t !== "object") return null;
  return { label: cutUnits(String(t.label ?? "").replace(/\s+/g, " ").trim(), 80).trim(), link: typeof t.link === "string" && URL.canParse(t.link) ? t.link : "", button: t.button === true, field: t.field === true, submits: t.submits === true, post: t.post === true, search: t.search === true, basket: t.basket === true, choice: t.choice === true, scripted: t.scripted === true, password: t.password === true, card: t.card === true, asks: Number.isInteger(t.asks) ? t.asks : 0 };
}

/** Steps that a walk never takes. */
export type Final = "pay" | "book" | "send" | "sign up" | "sign in" | "delete" | "leave";
const DELETES = /\b(delete|unsubscribe|deactivate|log ?out|sign ?out|close (my |your )?account|cancel (my |your |this )?(order|booking|subscription|membership|plan|account))\b|lösch|kündig|stornier|supprim|résili|désabonn|\bborrar\b|darse de baja|cancelar (la |mi |tu )?(suscripción|cuenta|pedido)|\bexcluir\b|verwijder|\bopzeggen\b|usuń|удал|削除|退会|解約|删除|刪除|注销|삭제|탈퇴|해지|احذف|מחק/i;
const WITH = /\b(continue|sign ?(in|up)|log ?in|register|join|weiter|anmelden|continuer|connecter|continuar|iniciar sesión|continua|accedi|doorgaan|inloggen)\b.{0,12}\b(google|apple|facebook|microsoft|github|linkedin|sso|passkey)\b/i;
const JOINS = /\b(sign ?up|register|subscribe|join|create (an? |my |your )?account|start (my |your )?(free )?trial|registrieren|konto erstellen|s['’]inscrire|créer (un |mon )?compte|registrarse|crear (una )?cuenta|registrati|registreren)\b|登録|注册|註冊|가입/i;
const SENDS = /^\W*(send|submit)\b/i;
const alone = (list: string) => `(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`;
/** Paying, ordering and giving, in the languages of the visitors that climbOS has most of. The ones without spaces come last, and so do German words that are joined to others. */
const PAYS = new RegExp(`${alone("pay|payment|orders?|purchase|donate|buy|checkout and pay|bezahl\\p{L}*|zahl(en|ung)|bestell(en|ung)?|kauf(en)?|spenden?|payer|paiement|commander?|commande|acheter|achat|faire un don|donner|pagar|pago|pedir|pedido|comprar?|encomendar|doar|donar|pagare?|ordina(re)?|acquista(re)?|compra(re)?|dona(re)?|betalen|betaal|bestel(len)?|kopen|koop|doneer|köp|beställ|betala|køb|bestil|betal|kjøp|kup|kupuję|zamów|zamawiam|zapłać|купить|заказать|оплатить|купити|замовити|satın al|sipariş ver|öde|beli|pesan|bayar|mua|đặt hàng|thanh toán")}|(zahlungs|kosten)pflichtig|支払|注文|購入|寄付|付款|支付|购买|購買|下单|下單|捐款|捐赠|결제|주문|구매|기부|ซื้อ|สั่งซื้อ|ชำระเงิน|खरीदें|ऑर्डर|اشتر|اطلب|ادفع|קנה|הזמן|שלם`, "iu");
const BOOKS = new RegExp(`${alone("book(ing)?(?! (details?|review|club|list|series|cover|shop|store|tour dates))|reserv(e|ed|ation|ieren|ierung)|\\p{L}*reservier\\p{L}*|rsvp|schedule (a|an|my|your|now)|buchen|buchung|termin vereinbaren|réserve[rz]?|réservation|reservar?|reservación|agendar|marcar|prenota(re|zione)?|boek(en)?|reserveer|reserveren|boka|bestill time|varaa|rezerwuj|zarezerwuj|забронировать|забронювати|записаться|rezervasyon yap|reservasi|đặt (bàn|phòng|chỗ)")}|予約|预订|預訂|预约|預約|예약|จอง|बुक करें|احجز`, "iu");
const VOTES = new RegExp(`${alone("vote|abstimmen|stimme abgeben|voter|votar?|stem(men)?|rösta|głosuj|голосовать|проголосовать|oy ver")}|投票|투표|โหวต`, "iu");
/** Words around these that only look at something or explain it, and names of things. */
const AROUND = /\b(sort(ing)? order|order by|in order|orders? (history|status|details|number|tracking|summary|lookup)|(track|view|see|find|check) (my |your |an? )?(orders?|bookings?|reservations?|payments?)|(my|your) (orders?|bookings?|reservations?)|payment (methods?|options|details))\b|bestell(status|übersicht|verlauf|nummer)/giu;
const HELP = /^\W*(how|what|why|who|which|where|when|ways to|guide to|learn|wie|was|warum|comment|pourquoi|cómo|qué|come|cosa|hoe|wat|waarom)(?!\p{L})/iu, INTO_BASKET = /shopping bag|cart|basket|bag|trolley|warenkorb|einkaufswagen|einkaufskorb|cesta de la compra|carrito de (la )?compras?|carrinho de compras|panier|carrito|cesta|carrinho|carrello|winkelwagen|winkelmand(je)?/giu;
/** What the words on something mean, when that is ordering, booking or voting. A basket is told by its own words, so "Add book to cart" is none of these. */
export function meansOf(label: string, basket = false): "pay" | "book" | "send" | null {
  if (HELP.test(label)) return null;
  const words = label.replace(AROUND, " ");
  if (basket) return PAYS.test(words.replace(INTO_BASKET, " ")) ? "pay" : null;
  return PAYS.test(words) ? "pay" : BOOKS.test(words) ? "book" : VOTES.test(words) ? "send" : null;
}
const DELETES_AT = /(^|[/_.?&=-])(delete|unsubscribe|deactivate|log-?out|sign-?out)([/_.?&=-]|$)/i, FROM = /^(utm_|ref|source|src|campaign|gclid|fbclid|lang|locale|hl|_ga)/i;
/** What a link does as soon as it is opened: an address for ordering, booking or voting that already says what. A plain "/book" is only the page where one can. */
function atOnce(t: Target): Final | null {
  const u = new URL(t.link), kind = kindAt(t.link);
  return kind && [...u.searchParams.keys()].some((k) => !FROM.test(k)) ? meansOf(t.label) ?? kind : null;
}
/** Why a press on this isn't the guide's to make. `outside` says whether an address belongs to another website. */
export function finalOf(t: Target, outside: (url: string) => boolean): Final | null {
  if (t.link) return outside(t.link) ? "leave" : DELETES.test(t.label) || DELETES_AT.test(new URL(t.link).pathname + new URL(t.link).search) ? "delete" : (t.scripted ? meansOf(t.label, t.basket) : null) ?? atOnce(t);
  if (t.choice || (t.field && !t.submits)) return null;
  const means = meansOf(t.label, t.basket);
  if (t.search && !means) return null;
  if (WITH.test(t.label)) return "sign in";
  if (DELETES.test(t.label)) return "delete";
  if (t.submits && t.password) return JOINS.test(t.label) || t.asks > 2 ? "sign up" : "sign in";
  if (means) return means;
  if (t.submits && t.card) return "pay";
  // Whatever else sends a form is final too, but for a basket. One that only asks, without a word typed, turns a page.
  if (t.submits && (t.post || t.asks > 0) && !t.basket) return JOINS.test(t.label) ? "sign up" : "send";
  return SENDS.test(t.label) ? "send" : null;
}
/** What the guard stopped, when it stopped a press on this. It says only which words were on it. */
export const stoppedAs = (label: string, t: Target | null): Final => (t?.password ? (JOINS.test(label) ? "sign up" : "sign in") : JOINS.test(label) ? "sign up" : meansOf(label) ?? (t?.asks ? "send" : "pay"));
/** What was to be sent by a press and was held back: by the words on it, or by where it went. */
export const heldAs = (label: string, url: string): Final => (JOINS.test(label) ? "sign up" : DELETES.test(label) ? "delete" : meansOf(label) ?? kindAt(url) ?? "send");
