import { Problem } from "./call";

/** Saves a file the server makes. */
export async function download(address: string, name: string) {
  const r = await fetch(address);
  if (!r.ok) throw new Problem("export", "The report couldn’t be exported. Try again in a minute.");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob()); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
