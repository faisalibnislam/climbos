// Fix briefs for the owner's own website (pages recipes): climbOS can read it
// but not edit it, so each change becomes exact instructions for their web
// person, per page, with ready-to-paste copy and HTML. Built only from what
// climbOS read on the page (SitePageElements) and what the owner entered.

import type { FixBrief, SitePageElements } from "../types";
import type { CtaChange, FormChange, PageChange, PriceChange, QuotesChange, TiersChange } from "./pages-puck";

type Item = FixBrief["items"][number];

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const q = (xs: string[]) => xs.map((x) => `“${x}”`).join(", ");
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "your website";
  }
};
const pathOf = (u: string) => {
  try {
    const p = new URL(u).pathname;
    return p === "/" ? "your home page" : p;
  } catch {
    return u;
  }
};
const top = (p: SitePageElements) => (p.h1 ? `the top of ${p.url}, under the heading “${p.h1}”` : `the top of ${p.url}`);

const BUTTON_CSS = `.cos-btn{display:inline-block;padding:14px 22px;border-radius:10px;background:var(--brand,#1f2937);color:#fff;font:600 16px/1.2 system-ui,sans-serif;text-decoration:none}
.cos-btn:hover{filter:brightness(1.1)}`;

function unreadable(p: SitePageElements): Item {
  return { what: "Make this change by hand", where: p.url, why: `climbOS couldn't read this page (${p.problem ?? "no answer"}), so it can't say exactly what's there.` };
}

/** Actions that differ from the one the owner chose. */
function others(p: SitePageElements, c: CtaChange): string[] {
  const seen = new Set<string>();
  return p.actions
    .map((a) => a.text)
    .filter((t) => {
      const k = t.toLowerCase();
      if (k === c.label.toLowerCase() || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 8);
}

function ctaItems(pages: SitePageElements[], c: CtaChange): Item[] {
  const snippet = `<a class="cos-btn" href="${esc(c.href)}">${esc(c.label)}</a>\n<style>\n${BUTTON_CSS}\n</style>`;
  return pages.flatMap((p): Item[] => {
    if (!p.ok) return [unreadable(p)];
    const rest = others(p, c);
    const items: Item[] = [
      {
        what: `Make “${c.label}” the one main button, at the top and again at the end`,
        where: `${top(p)}, and after the last section before the footer`,
        why: rest.length
          ? `This page asks visitors to do ${rest.length + 1} different things. One clear next step makes ${c.label.toLowerCase()} the easy choice.`
          : "Visitors who reach the end of the page should not have to scroll back up to act.",
        snippet,
        language: "html",
      },
    ];
    if (rest.length)
      items.push({
        what: `Turn the other buttons into plain links or move them to the footer: ${q(rest)}`,
        where: p.url,
        why: "Competing buttons pull people away from the action you want.",
      });
    return items;
  });
}

function tierTable(c: TiersChange): string {
  const cards = c.tiers
    .map((t, i) => {
      const lis = t.includes.map((x) => `      <li>${esc(x)}</li>`).join("\n");
      return `  <div class="cos-tier${i === c.highlight ? " cos-pick" : ""}">
    ${i === c.highlight ? '<p class="cos-tag">Most popular</p>\n    ' : ""}<h3>${esc(t.name)}</h3>
    <p class="cos-price">${esc(t.price)}<span>${esc(t.period)}</span></p>
    <ul>
${lis}
    </ul>
    <a class="cos-btn" href="#contact">Choose ${esc(t.name)}</a>
  </div>`;
    })
    .join("\n");
  return `<section class="cos-tiers">
${cards}
</section>
<style>
.cos-tiers{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));max-width:960px;margin:0 auto;font:16px/1.5 system-ui,sans-serif}
.cos-tier{border:1px solid #e5e7eb;border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:8px}
.cos-pick{border:2px solid var(--brand,#1f2937)}
.cos-tag{font-size:13px;font-weight:600;margin:0}
.cos-price{font-size:28px;font-weight:700;margin:0}.cos-price span{font-size:15px;font-weight:400}
.cos-tier ul{margin:0;padding-left:18px;flex:1}
${BUTTON_CSS}
</style>`;
}

function tierItems(pages: SitePageElements[], c: TiersChange): Item[] {
  const snippet = tierTable(c);
  return pages.slice(0, 2).flatMap((p): Item[] => {
    if (!p.ok) return [unreadable(p)];
    return [
      {
        what: `Show your ${c.tiers.length} packages side by side: ${c.tiers.map((t) => `${t.name} ${t.price}${t.period}`).join(", ")}`,
        where: `${p.url}, after the section that describes what you do${p.prices.length ? ` (it now shows ${q(p.prices.slice(0, 4))}; replace those)` : ""}`,
        why: `Clear packages let buyers choose quickly. “${c.tiers[c.highlight]?.name ?? c.tiers[0]!.name}” is highlighted as the one most clients should pick.`,
        snippet,
        language: "html",
      },
    ];
  });
}

/** Why a form field can usually go, by what it asks. Null: keep it. */
export function fieldAdvice(f: { name: string; label: string; type: string }, c: FormChange): { keep: boolean; why: string } {
  const s = `${f.name} ${f.label}`.toLowerCase();
  if (f.type === "email" || /e-?mail/.test(s)) return { keep: true, why: "You need it to reply." };
  if (/phone|mobile|tel/.test(s) || f.type === "tel") return c.keepPhone ? { keep: true, why: "You said you call people back." } : { keep: false, why: "You reply by email, so a phone number is one more reason to stop." };
  if (/message|enquiry|inquiry|comment|question|details|how can we help/.test(s) || f.type === "textarea")
    return c.keepMessage ? { keep: true, why: "People say what they need in their own words." } : { keep: false, why: "You said you don't need a message to reply." };
  if (/first.?name|last.?name|surname/.test(s)) return { keep: c.keepName, why: c.keepName ? "Use one “Name” field instead of first and last name." : "You said you don't need a name to reply." };
  if (/name/.test(s)) return c.keepName ? { keep: true, why: "So you can greet them." } : { keep: false, why: "You said you don't need a name to reply." };
  if (/consent|agree|privacy|terms|gdpr|captcha|recaptcha|hcaptcha|turnstile/.test(s) || f.type === "checkbox") return { keep: true, why: "Consent and spam checks stay." };
  if (/company|business|organi[sz]ation/.test(s)) return { keep: false, why: "You can find this out when you reply." };
  if (/budget|price|spend/.test(s)) return { keep: false, why: "Ask about budget when you talk; asking up front puts people off." };
  if (/hear|referr|source|find us/.test(s)) return { keep: false, why: "Useful to you, not to them. Ask once they're a customer." };
  if (/address|street|postcode|zip|city|town/.test(s)) return { keep: false, why: "Only needed when you visit or deliver. Ask later." };
  if (/subject|topic/.test(s)) return { keep: false, why: "Most people leave it blank or repeat their message." };
  if (/website|url|job|title|role|position|size|employees|industry/.test(s)) return { keep: false, why: "Nice to know, not needed to reply." };
  if (/date|time|when/.test(s) || f.type === "date") return { keep: true, why: "Keep it if people book a time on this form." };
  if (f.type === "file") return { keep: false, why: "Uploads put people off; ask for files when you reply." };
  return { keep: false, why: "Not needed to reply. Ask it later if you still want to know." };
}

function formSnippet(c: FormChange): string {
  const fields = [
    c.keepName ? '  <label>Name<input name="name" autocomplete="name" required></label>' : null,
    '  <label>Email<input type="email" name="email" autocomplete="email" required></label>',
    c.keepPhone ? '  <label>Phone <small>(we only use it to reply)</small><input type="tel" name="phone" autocomplete="tel"></label>' : null,
    c.keepMessage ? '  <label>How can we help?<textarea name="message" rows="4"></textarea></label>' : null,
    '  <button type="submit">Send</button>',
  ].filter(Boolean);
  const thanks = c.replyTime ? `\n<!-- After sending, show: Thanks, we'll reply ${esc(c.replyTime)}. -->` : "";
  return `<!-- Keep your form's action, hidden fields and spam check as they are. -->\n<form>\n${fields.join("\n")}\n</form>${thanks}`;
}

function formItems(pages: SitePageElements[], c: FormChange): Item[] {
  const withForms = pages.filter((p) => !p.ok || p.forms.some((f) => f.fields.length));
  if (!withForms.length) return [];
  return withForms.flatMap((p): Item[] => {
    if (!p.ok) return [unreadable(p)];
    return p.forms
      .filter((f) => f.fields.length)
      .slice(0, 2)
      .flatMap((f): Item[] => {
        const advice = f.fields.map((x) => ({ ...x, ...fieldAdvice(x, c) }));
        const drop = advice.filter((x) => !x.keep);
        const keep = advice.filter((x) => x.keep);
        const items: Item[] = [];
        if (drop.length)
          items.push({
            what: `Shorten the form from ${f.fields.length} fields to ${keep.length}: remove ${q(drop.map((x) => x.label || x.name))}`,
            where: `${p.url}, the form${f.submit ? ` with the “${f.submit}” button` : ""}`,
            why: drop.map((x) => `${x.label || x.name}: ${x.why}`).join(" "),
            snippet: formSnippet(c),
            language: "html",
          });
        if (c.replyTime)
          items.push({
            what: `After sending, say when people will hear back: “Thanks, we'll reply ${c.replyTime}.”`,
            where: `${p.url}, the message shown after the form is sent`,
            why: "Knowing when they'll hear back stops people sending the same enquiry elsewhere.",
          });
        return items;
      });
  });
}

function priceItems(pages: SitePageElements[], c: PriceChange): Item[] {
  const ok = pages.filter((p) => p.ok);
  const out: Item[] = pages.filter((p) => !p.ok).map(unreadable);
  for (const item of c.items) {
    const k = item.name.toLowerCase();
    const page = ok.find((p) => [p.title, p.h1, p.url].some((t) => t?.toLowerCase().includes(k))) ?? ok[0];
    if (!page) break;
    out.push({
      what: `Show “${item.price}” next to ${item.name}${item.note ? `, with what's included: ${item.note}` : ""}`,
      where: `${page.url}, beside the description of ${item.name}${page.prices.length ? ` (the page now shows ${q(page.prices.slice(0, 3))})` : ""}`,
      why: "A starting price filters for people who can buy from you, and stops others assuming the worst.",
      snippet: `<p class="cos-from">${esc(item.price.replace(/^From\s+/i, "From "))}${item.note ? ` <span>${esc(item.note)}</span>` : ""}</p>\n<style>.cos-from{font:600 18px/1.4 system-ui,sans-serif;margin:8px 0}.cos-from span{font-weight:400;font-size:15px}</style>`,
      language: "html",
    });
  }
  return out;
}

function quoteSnippet(c: QuotesChange): string {
  const figs = c.quotes
    .map((x) => `<figure class="cos-quote">\n  <blockquote>“${esc(x.text)}”</blockquote>\n  <figcaption>${esc(x.name)}${x.role ? `, ${esc(x.role)}` : ""}</figcaption>\n</figure>`)
    .join("\n");
  return `${figs}\n<style>.cos-quote{margin:16px 0;padding:16px 20px;border-left:3px solid var(--brand,#1f2937);border-radius:0 12px 12px 0;background:#f8f8f7;font:16px/1.5 system-ui,sans-serif}.cos-quote blockquote{margin:0 0 8px}.cos-quote figcaption{font-size:14px;color:#555}</style>`;
}

function quoteItems(pages: SitePageElements[], c: QuotesChange): Item[] {
  if (!c.permission || !c.quotes.length) return [];
  const ok = pages.filter((p) => p.ok);
  const deciding = ok.filter((p) => p.forms.length || p.prices.length || p.actions.length);
  const targets = (deciding.length ? deciding : ok).slice(0, 3);
  const snippet = quoteSnippet(c);
  return [
    ...pages.filter((p) => !p.ok).map(unreadable),
    ...targets.map((p): Item => {
      const where = p.forms.length ? "just above the form" : p.prices.length ? `next to the prices (${q(p.prices.slice(0, 2))})` : p.actions[0] ? `beside the “${p.actions[0].text}” button` : "near the top";
      return {
        what: `Add ${c.quotes.length === 1 ? "this customer quote" : `these ${c.quotes.length} customer quotes`}`,
        where: `${p.url}, ${where}`,
        why: `This is where people decide. ${p.quotes ? "The page has quotes elsewhere; move the strongest here." : "The page has no customer quotes yet."}`,
        snippet,
        language: "html",
      };
    }),
  ];
}

const TITLES: Record<PageChange["kind"], string> = {
  cta: "One clear next step",
  tiers: "Show your packages",
  form: "A shorter enquiry form",
  price: "Show a starting price",
  quotes: "Customer quotes where people decide",
};

const SUMMARIES: Record<PageChange["kind"], string> = {
  cta: "Each page asks visitors to do one thing, at the top and again at the end.",
  tiers: "Your packages side by side, so buyers can choose without asking for a quote.",
  form: "The form asks only what you need to reply, and says when people will hear back.",
  price: "Starting prices next to each offering, so the right people get in touch.",
  quotes: "Real quotes from customers (with their permission) next to the price or the button.",
};

/** The fix brief for the owner's site: null when there's nothing to change on the pages read. */
export function siteBrief(pages: SitePageElements[], c: PageChange): FixBrief | null {
  if (!pages.length) return null;
  const items =
    c.kind === "cta" ? ctaItems(pages, c) : c.kind === "tiers" ? tierItems(pages, c) : c.kind === "form" ? formItems(pages, c) : c.kind === "price" ? priceItems(pages, c) : quoteItems(pages, c);
  if (!items.length) return null;
  const host = hostOf(pages[0]!.url);
  return { title: `${TITLES[c.kind]} on ${host}`.slice(0, 120), summary: SUMMARIES[c.kind], items: items.slice(0, 12) };
}

export { pathOf };
