// A site that isn't the team's own is tested as its robots.txt asks. Every page is asked about before it is opened, redirects included, and no form is
// sent. In place of a page that stays closed, and of a form that isn't sent, visitors get a short page of the study's own, so they know to go back.
import { CLOSED_TITLE, text } from "@climbos/engine";
import { robotsSay } from "@climbos/cloud/robots";
import { fetchText, until, type Reach } from "./net.ts";

/** Said when nobody could tell whether the site may be visited. That isn't a refusal, so a watch tries again. */
export const UNSURE = "climbOS couldn’t read this site’s robots.txt, so it didn’t test it.";

export type Said = "yes" | "no" | "unknown";
/** The most sites whose robots.txt is kept, each up to half a megabyte. A stranger's page can name as many of its own as it likes, and the oldest is then asked for again. */
const MOST_SITES = 60;
/** Reads each site's robots.txt once and answers for its pages. One for a whole test. */
export class Manners {
  private sites = new Map<string, ReturnType<typeof fetchText>>();
  /** `seconds` is how long one robots.txt may take in all. */
  constructor(private reach: Reach = {}, private seconds = 15) {}
  /** Whether an address may be opened. "unknown" when its robots.txt couldn't be read, and then it isn't opened either. `signal` ends the wait, and the answer is still kept for whoever asks next. */
  async may(address: string, signal?: AbortSignal): Promise<Said> {
    if (!URL.canParse(address)) return "unknown";
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || url.pathname === "/robots.txt") return "yes";
    let answer = this.sites.get(url.origin);
    if (!answer && this.sites.size >= MOST_SITES) this.sites.delete(this.sites.keys().next().value!);
    if (!answer) this.sites.set(url.origin, (answer = fetchText(`${url.origin}/robots.txt`, text.agents.desktop, { ...this.reach, may: undefined }, 500_000, this.seconds)));
    return robotsSay(await until(signal, answer), url.pathname + url.search);
  }
  /** Whether a site gave no answer at all when asked for its robots.txt, as one that is down does. */
  async silent(address: string): Promise<boolean> { return (await this.sites.get(new URL(address).origin)) === null; }
  /** A site's robots.txt as it answered, once `may` has asked for it. Null when it gave no answer. */
  async file(address: string) { return (await this.sites.get(new URL(address).origin)) ?? null; }
  /** Drops the answers that couldn't be read, so that the next one who asks has them fetched again. */
  async forget() { for (const [origin, answer] of this.sites) if (robotsSay(await answer, "/") === "unknown") this.sites.delete(origin); }
}

/** Marks the address of the page shown in place of a form's answer. Nothing is asked of the site there. */
export const NOT_SENT = "?climbos=form-not-sent";
const page = (title: string, words: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 20px;color:#1d1f23}</style></head><body><p>${words}</p></body></html>`;
export const CLOSED_PAGE = page(CLOSED_TITLE, "The study doesn’t open this page. Go back to go on.");
export const FORM_PAGE = page("Not sent by the study", "The study doesn’t send forms on this website. Go back to go on.");
/** In place of a page inside a page that there was no room for. Without it a visitor would hold an empty box against the site. */
export const LEFT_OUT_PAGE = page("Not loaded by the study", "The study didn’t load this part, because the page around it sends too much.");
/** WebKit can't be handed a redirect, so a page of one line goes on to where it leads. Each address on the way is then asked about like any other. */
export const onward = (to: string) => `<!doctype html><meta charset="utf-8"><script>location.replace(${JSON.stringify(to).replaceAll("<", "\\u003c")})</script>`;

/** Goes to the page that says the form wasn't sent, at the address the form would have gone to and with nothing of what it holds. */
const GO = `const goNote = (form, by) => { let u; try { u = new URL((by && by.hasAttribute('formaction') && by.formAction) || form.getAttribute('action') || location.href, document.baseURI); } catch (e) {}
  if (!u || !/^https?:$/.test(u.protocol)) u = new URL(location.href);
  u.search = ${JSON.stringify(NOT_SENT)}; u.hash = ''; go(u.href); }, go = (at) => { location.href = at; };`;
/** Keeps every form of a page from being sent. `before` goes in ahead of the guard and `after` behind it, so what the guard stops as final is still reported as that. */
export const noForms = {
  before: `(() => { ${GO} HTMLFormElement.prototype.submit = function () { goNote(this, null); }; })();`,
  after: `(() => { ${GO}
    addEventListener('submit', (e) => { const form = e.composedPath()[0]; e.preventDefault(); e.stopImmediatePropagation(); if (form && form.localName === 'form') goNote(form, e.submitter); }, true);
    // A form inside a closed component is heard of only when the page is about to change.
    if (window.navigation && navigation.addEventListener) navigation.addEventListener('navigate', (e) => {
      const from = e.sourceElement, form = from && from.matches ? (from.localName === 'form' ? from : from.matches('button,input') ? from.form : null) : null;
      if (e.defaultPrevented || !form || !e.cancelable) return;
      e.preventDefault(); setTimeout(() => goNote(form, form === from ? null : from));
    });
  })();`,
};
