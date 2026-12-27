import { Problem } from "./call";
import { askMac, macDoes } from "./mac";

/** Saves a file the server makes. In the Mac app the server only gives the page of a PDF, and the Mac prints it. */
export async function download(address: string, name: string) {
  if (/[?&]format=(slides-)?pdf(&|$)/.test(address) && (await macDoes("print"))) {
    const page = await fetch(`${address}&print=1`).catch(() => null);
    // Where this Mac can't, the server still can.
    if (page?.ok) try { await askMac("print", { html: await page.text(), name }); return; } catch { /* below */ }
  }
  const r = await fetch(address);
  if (!r.ok) throw new Problem("export", "The report couldn’t be exported. Try again in a minute.");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
