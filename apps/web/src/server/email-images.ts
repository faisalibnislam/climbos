// Pictures an email links to, fetched once on our server when its test starts. Readers then see them from the test's own files.
import "server-only";
import { imagesOf, remoteImages, type Email } from "@climbos/email";
import { FETCHED_MIMES, FETCHED_SIZE, MOST_FETCHED } from "@climbos/cloud/uploads";
import { fetchPublic } from "./link";

/** Pictures fetched at once, seconds for each, and seconds for all of them. */
const AT_ONCE = 4, EACH = 10, IN_ALL = 25;

/** The type a picture's first bytes show: PNG, JPEG, GIF or WebP. Anything else is null. */
export function sniff(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** The pictures worth fetching: real web addresses, no tracking pixels, at most 20. With a link, relative ones are read against it. */
export function picturesOf(email: Email, base?: string): string[] {
  if (!base) return remoteImages(email, MOST_FETCHED);
  const seen = new Set<string>();
  for (const i of imagesOf(email.html ?? "", base)) {
    if (seen.size >= MOST_FETCHED) break;
    if (/^https?:\/\//i.test(i.src) && !i.pixel) seen.add(i.src);
  }
  return [...seen];
}

/**
 * Fetches each picture with the same private-address rules as a link: 4 at a time, 10 seconds each and 25 in all (or `seconds`, when less is left), 2 MB each.
 * Its type must be PNG, JPEG, GIF or WebP, and its first bytes must agree. A picture that fails is left out; the inbox shows "Image not shown".
 */
export async function fetchImages(urls: string[], seconds = IN_ALL): Promise<{ url: string; bytes: Uint8Array; mime: string }[]> {
  const asked = urls.slice(0, MOST_FETCHED), got: ({ url: string; bytes: Uint8Array; mime: string } | null)[] = asked.map(() => null), end = Date.now() + Math.min(IN_ALL, seconds) * 1000;
  let next = 0;
  const one = async () => {
    for (let i = next++; i < asked.length; i = next++) {
      const left = (end - Date.now()) / 1000;
      if (left <= 0) return;
      try {
        const f = await fetchPublic(asked[i]!, { allowed: (m) => FETCHED_MIMES.includes(m), most: FETCHED_SIZE, seconds: Math.min(EACH, left), accept: FETCHED_MIMES.join(", ") });
        if (sniff(f.bytes) === f.mime) got[i] = { url: asked[i]!, bytes: f.bytes, mime: f.mime };
      } catch { /* left out */ }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, one));
  return got.filter((g) => g !== null);
}
