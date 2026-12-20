// The CRM: people, companies, deals, tasks, notes, import, merge and export. What a signed-in browser may ask for.
import "server-only";
import { sheetUrl } from "@climbos/crm/sheet";
import { cloud, CloudError } from "../cloud";
import { signedIn, type Ask, type Team } from "./shared";

export const crmDirect = [
  "crmLink.connect", "crmLink.disconnect", "crmLink.status", "crmLink.check", "happenings.list", "consent.set", "consent.get",
  "crm.fields", "crm.list", "crm.get", "crm.totals", "crm.search", "crm.exportPiece", "crm.create", "crm.change", "crm.undo", "crm.remove", "crm.restore", "crm.erase", "crm.merge", "crm.replied", "crm.addField", "crm.changeField", "crm.removeField",
  "views.list", "views.save", "views.remove", "crmSync.look", "crmSync.stopLook", "crmSync.lookOf", "crmSync.duplicates", "crmSync.notSame",
  "imports.create", "imports.addRows", "imports.suggest", "imports.match", "imports.start", "imports.control", "imports.list", "imports.get", "imports.rows", "imports.failed", "imports.records",
] as const;

/** An answer to the browser can't be larger than this. */
const MOST = 4_000_000, GOOGLE = /(^|\.)(google|googleusercontent)\.com$/;
/** A shared Google sheet as CSV text. Only Google's own addresses are ever opened, also after a redirect. */
async function readSheet(link: string): Promise<string> {
  const first = sheetUrl(link), signal = AbortSignal.timeout(20_000), shut = "climbOS can’t open this sheet. In Google Sheets, choose Share, then “Anyone with the link”, and try again.";
  if (!first) throw new CloudError("invalid", "Paste a link to a Google Sheet, such as https://docs.google.com/spreadsheets/d/…");
  try {
    for (let at = new URL(first), hops = 0; hops < 6; hops++) {
      const r = await fetch(at, { redirect: "manual", signal, headers: { accept: "text/csv" }, cache: "no-store" });
      if (r.status >= 300 && r.status < 400) {
        await r.body?.cancel();
        at = new URL(r.headers.get("location") ?? "", at);
        if (at.protocol !== "https:" || at.port || at.username || !GOOGLE.test(at.hostname) || at.hostname === "accounts.google.com") throw new CloudError("invalid", shut);
        continue;
      }
      if (!r.ok || !r.body || !/^text\/csv/i.test(r.headers.get("content-type") ?? "")) { await r.body?.cancel(); throw new CloudError("invalid", r.status === 404 ? "There’s no sheet at this link." : shut); }
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { size += p.length; if (size > MOST) throw new CloudError("invalid", "This sheet is larger than 4 MB. Download it as a CSV file and import that instead."); parts.push(p); }
      return Buffer.concat(parts).toString("utf8");
    }
  } catch (e) { if (e instanceof CloudError) throw e; }
  throw new CloudError("offline", "Google Sheets didn’t answer. Try again in a minute.");
}
export const crmCustom = {
  /** The text goes through `table` from @climbos/crm/sheet, like a file. */
  "imports.readSheet": async (a: Ask, p: { team: Team; link: string }) => {
    await cloud("imports.list", { token: signedIn(a), team: p.team }); // only for someone in the team
    return { text: await readSheet(String(p.link)) };
  },
};
