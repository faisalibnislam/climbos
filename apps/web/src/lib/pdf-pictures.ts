// The pages of a PDF as pictures, drawn in the person's own browser by the pdf.js that reads their texts. Only loaded when somebody adds one: a price list is mostly a PDF.
import { jpeg, type Picture } from "./picture";
import { emptyFile } from "./empty-file";

const DAMAGED = "This PDF is damaged or didn’t arrive whole, so save it again and add the new copy.", LOCKED = "This PDF has a password, so save it without one and add it again.";
/** Where the web app keeps pdf.js's character maps, see read-work.ts. */
const MAPS = "/pdfjs/cmaps/";
/** Every page as a JPEG whose longest side is `side`. Refuses more than `most` pages, in one sentence. */
export async function pdfPictures(file: File, { side, most, progress }: { side: number; most: number; progress?: (share: number) => void }): Promise<Picture[]> {
  const none = emptyFile(file);
  if (none) throw new Error(none);
  if (file.size > 25 * 1024 * 1024) throw new Error("This PDF is over 25 MB, so save a smaller one.");
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  let worker: Worker | null = null;
  try { worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" }); } catch { /* read by the page itself */ }
  // @ts-expect-error pdf.js ships no types for its worker.
  if (!worker) (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const own = worker ? new lib.PDFWorker({ port: worker as never }) : undefined, broke = new Promise<never>((_, no) => { worker?.addEventListener("error", () => no(new Error(DAMAGED))); });
  broke.catch(() => {});
  // Letters are drawn from the shapes in the file. A font that isn't in it is the browser's own.
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), ...(own ? { worker: own } : {}), cMapUrl: MAPS, cMapPacked: true, useWorkerFetch: false, useSystemFonts: true, disableFontFace: true, enableXfa: false, verbosity: 0 });
  const draw = async () => {
    const doc = await task.promise, out: Picture[] = [];
    if (doc.numPages > most) throw new Error(`This PDF has ${doc.numPages} pages. A test takes up to ${most}, so save the pages with the prices on their own.`);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n), plain = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: side / Math.max(plain.width, plain.height) }), canvas = document.createElement("canvas"), c = canvas.getContext("2d")!;
      canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
      c.fillStyle = "#fff"; c.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: c, viewport }).promise;
      page.cleanup();
      out.push({ blob: await jpeg(canvas, "A page of this PDF couldn’t be drawn. Save it as a picture and add that."), width: canvas.width, height: canvas.height });
      progress?.(n / doc.numPages);
    }
    return out;
  };
  try { return await Promise.race([draw(), broke]); } catch (e) {
    const name = (e as Error)?.name;
    throw name === "PasswordException" ? new Error(LOCKED) : name === "InvalidPDFException" || name === "FormatError" ? new Error(DAMAGED) : e;
  } finally { void task.destroy().catch(() => {}); if (worker) setTimeout(() => { own?.destroy(); worker.terminate(); }, 100); }
}
