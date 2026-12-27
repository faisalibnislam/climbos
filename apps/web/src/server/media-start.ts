// Starting a test of a video, a song or a recording. The person's browser made small clips and stills of their file and measured its sound, and stored each as a file of its own.
// That browser is a stranger's, so the server reads all of it again and measures the clips itself: what listening costs follows how long they really are. Nothing here is paid for.
import "server-only";
import { isPicture, MEDIA_FORMS, type Subject, type SubjectFile } from "@climbos/engine";
import { partsAhead, readPrepared, watchPage, type PreparedFile } from "@climbos/engine/media";
import { cut } from "@climbos/cloud/cut";
import { CLIPS, MOST_CLIP, PREPARED } from "@climbos/cloud/uploads";
import { oneLine } from "@/lib/subject-lines";
import { isMedia, kindOfMedia, LONG_LINK, mediaForm, MOST_MINUTES, NO_BRAND, NO_SECONDS, noMedia, NOT_NOW, thingOf, typedOf, type MediaKind } from "@/lib/media-words";
import { sameVersions } from "@/lib/same-versions";
import { MOST_TITLE, ORDERS } from "@/lib/writing-words";
import { cloud, CloudError } from "./cloud";
import { filesOf, readFiles, scenePicture, type Here } from "./files";
import type { Shape } from "./social-start";
import type { Work } from "./writing-start";
import { listener, videoAt } from "./youtube";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** The longest side of a still as the browser makes them, with a little room for rounding. An estimate counts on it. */
const STILL = 970;
/** How far a clip's length may be from what was said of it, in seconds. Sound is packed in blocks, and a slow copy has a picture every half second. */
const CLOSE = 2;

/** How long a clip really is, and whether it has a picture. Null when it is no clip. */
async function measured(bytes: Uint8Array): Promise<{ seconds: number; film: boolean } | null> {
  const { ALL_FORMATS, BufferSource, Input } = await import("mediabunny"), input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
  try { const seconds = await input.computeDuration(); return Number.isFinite(seconds) && seconds > 0 ? { seconds, film: (await input.getVideoTracks()).length > 0 } : null; } catch { return null; } finally { input.dispose(); }
}

/** What was prepared, checked against its own files. */
async function preparedOf(here: Here, files: SubjectFile[], type: MediaKind, link: boolean): Promise<PreparedFile | null> {
  const unread = (why: string) => bad(`This ${thingOf(type)} can’t be read: ${why}`), own = files.filter((f) => f.mime === PREPARED), clips = files.filter((f) => CLIPS.includes(f.mime)), pictures = files.filter((f) => isPicture(f.mime));
  if (link && !own.length && !files.length) return null;
  if (link && clips.length) return bad("Add the video file or a link, not both.");
  if (own.length !== 1) return bad(noMedia(type));
  const [json, ...drawn] = await readFiles(here, [own[0]!, ...pictures]);
  let p: PreparedFile;
  try { p = readPrepared((() => { try { return JSON.parse(new TextDecoder().decode(json)) as unknown; } catch { return null; } })()); } catch (e) { return bad(e instanceof Error ? e.message : noMedia(type)); }
  if (!link && !p.clips.length) return bad(noMedia(type));
  if (link && p.clips.length) return bad("Add the video file or a link, not both.");
  const by = (all: SubjectFile[]) => new Map(all.map((f) => [f.name, f])), clipAt = by(clips), pictureAt = by(pictures);
  if (p.clips.some((c) => !clipAt.has(c.name))) return unread("one of its clips is missing.");
  if (p.stills.some((s) => !pictureAt.has(s.name))) return unread("one of its stills is missing.");
  if (p.first && (p.first.orders.length > ORDERS || p.first.orders.some((o) => !pictureAt.has(o.picture)))) return unread("a picture of its first look is missing.");
  // Everything here is told to visitors or paid for, so nothing nobody named may be among it. A cover is the one thing that is only for the report.
  const named = new Set([...p.clips, ...p.stills].map((x) => x.name).concat(p.first?.orders.map((o) => o.picture) ?? [], "cover.jpg"));
  if (files.length !== new Set(files.map((f) => f.name)).size || files.some((f) => f !== own[0] && !named.has(f.name))) return unread("there is something in it that climbOS didn’t make.");
  if (clips.some((f) => f.size > MOST_CLIP)) return unread(`a clip is over ${MOST_CLIP / 1_000_000} MB.`);
  if (clips.some((f) => f.mime.startsWith("video/") !== (type === "video"))) return unread("its clips aren’t the right kind.");
  const stills = new Set(p.stills.map((s) => s.name));
  pictures.forEach((f, i) => { const { width, height } = scenePicture(f, drawn[i]!); if (stills.has(f.name) && Math.max(width, height) > STILL) unread("a still is too large."); });
  // Two at a time: together they can be a hundred megabytes, and only their times are wanted.
  // One that was listened to before was measured then, and its file is gone since.
  const known = clips.length ? await cloud("listen.known", { ...here, ids: clips.map((f) => f.asset) }) : [], left = p.clips.filter((c) => !known.includes(clipAt.get(c.name)!.asset));
  await Promise.all([0, 1].map(async () => {
    for (let c = left.shift(); c; c = left.shift()) {
      const [bytes] = await readFiles(here, [clipAt.get(c.name)!]), is = await measured(bytes!);
      if (!is) return unread("one of its clips is damaged.");
      if (is.film !== (type === "video")) return unread("its clips aren’t the right kind.");
      if (Math.abs(is.seconds - (c.to - c.from)) > CLOSE) return unread("a clip isn’t as long as it says.");
    }
  }));
  return p;
}

/** One of them as it was asked for: a file that was prepared, or the address of a video on YouTube. */
async function mediaOf(here: Here, { s, ids }: Shape): Promise<Work> {
  const type = s.type as Subject["type"], given = s.fields ?? {}, link = (s.link ?? given.link ?? "").trim();
  if (!isMedia(type)) return bad("Choose what to test.");
  const forms: readonly string[] = MEDIA_FORMS[type], form = mediaForm({ type, fields: given });
  if (given.form !== undefined && !forms.includes(given.form)) return bad(`form: use ${forms.slice(0, -1).join(", ")} or ${forms.at(-1)}.`);
  if (link && type !== "video") return bad("Only a video can be tested from a link, so add the file.");
  if (!link && !ids.length) return bad(noMedia(type));
  if (type === "audioAd" && !typedOf(form, given).brand) return bad(NO_BRAND);
  // What the person says it is, since YouTube doesn't tell. Listening stops there too.
  const said = Number(given.seconds);
  if (link && !(given.seconds?.trim() && Number.isInteger(said) && said >= 1)) return bad(NO_SECONDS);
  if (link && said > MOST_MINUTES * 60) return bad(LONG_LINK);
  const files = await filesOf(here, ids), p = await preparedOf(here, files, type, link !== ""), video = link ? await videoAt(link) : null, seconds = video ? said : Math.ceil(p!.seconds - 0.01);
  return {
    subject: { type, title: cut(oneLine(s.title ?? ""), MOST_TITLE) || (video?.title ?? ""), files, fields: { form, ...(video ? { link: watchPage(video.id) } : {}), ...typedOf(form, given), seconds: String(seconds) } },
    form, parts: partsAhead(video ? seconds : p!.seconds, video ? [] : p!.stills.map((x) => x.at), video ? {} : p!), looks: Boolean(p?.first && kindOfMedia(type, form).reads?.first), seconds,
  };
}
/** What a test is of, or every version of it. The first one's trouble is told first, whichever was read soonest. */
export async function mediaOfAll(here: Here, shapes: Shape[]): Promise<Work[]> {
  if (!(await listener()).ready) return bad(`${NOT_NOW} Nothing was started or charged.`);
  const got = (await Promise.allSettled(shapes.map((s) => mediaOf(here, s)))).map((r) => { if (r.status === "rejected") throw r.reason; return r.value; });
  if (got.some((w) => w.form !== got[0]!.form)) return bad(`Every version must be the same kind of ${thingOf(got[0]!.subject.type as MediaKind)}.`);
  // What people get decides, so another file name doesn't make a version different.
  const seen = got.map((w) => JSON.stringify([w.subject.title, w.subject.fields, w.subject.files.map((f) => [f.mime, f.size])]));
  const same = sameVersions(seen);
  if (same) return bad(same);
  return got;
}
