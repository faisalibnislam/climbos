"use client";
// The review of the Design council being prepared. It stays while the person looks at other pages, goes on taking in pictures meanwhile, and is there again after the page was loaded once more, until the tab is closed. It belongs to the person and the team it was typed in.
import { COUNCIL_MOST, placeTakes, type CouncilAsk, type MemberId, type PostPlace } from "@climbos/engine/council-parts";
import { useSyncExternalStore } from "react";
import type { TeamId } from "@/screens/app";
import { addPictures, type Pic } from "./review-pictures";
import { draftPlace, hasLeft } from "./works-kept";

/** What the pictures are of that aren’t a post or an ad: those two are choices of their own in the form. */
export type PicturesOf = Exclude<Extract<CouncilAsk, { kind: "pictures" }>["of"], "social" | "ad">;
export type DraftKind = CouncilAsk["kind"] | "social" | "ad";
/** Which choice of the form this was. */
export const kindOf = (ask: CouncilAsk): DraftKind => (ask.kind === "pictures" && (ask.of === "social" || ask.of === "ad") ? ask.of : ask.kind);
export type CouncilDraft = {
  kind: DraftKind; /** Of a page and of a walk. */ url: string; prototype: string; device: "phone" | "desktop"; of: PicturesOf; pictures: Pic[]; /** Where a post and where an ad appears, and the words with it. */ post: { social: PostPlace; ad: PostPlace; text: string; headline: string; button: string };
  /** Null until somebody types: then the project's business brief is asked. */ who: string | null; task: string | null; /** What the guide should do. */ does: string; rivals: string[]; /** It isn't finished. */ draft: boolean;
  /** Who sits, once the person chose. Without it, the suggested five. */ members: MemberId[] | null; freedom: CouncilAsk["freedom"]; /** A project's key or a new name. */ project: string | null; /** Whether the council reads the business brief. */ brief: boolean; /** The review this one comes after, with what it was about: the council says what became of its points. */ follows: Follows | null; /** The start's own number, so that a second press makes no second review. */ uuid: string | null;
};
export type Follows = { uuid: string; title: string; date: number; kind: DraftKind; url?: string };
export const blankCouncil = (): CouncilDraft => ({ kind: "page", url: "", prototype: "", device: "phone", of: "app", pictures: [], post: { social: "instagram", ad: "meta", text: "", headline: "", button: "" }, who: null, task: null, does: "", rivals: [], draft: false, members: null, freedom: "keep", project: null, brief: true, follows: null, uuid: null });

const BLANK = blankCouncil(), heard = new Set<() => void>();
let now = BLANK, place: string | null = null, whose = "";
const at = (user: string, team: string) => `${draftPlace(user, team)}:council`;
/** climbOS throws a picture away that no review used for a day. */
const DAY = 24 * 60 * 60 * 1000;
function kept(from: string): CouncilDraft {
  try {
    const { at: then, draft } = JSON.parse(sessionStorage.getItem(from)!) as { at: number; draft: CouncilDraft }, old = Date.now() - then > DAY;
    // The browser forgets a chosen file with the page, so one that hadn't arrived can only be chosen again.
    return { ...blankCouncil(), ...draft, pictures: draft.pictures.map((p) => (p.refused || (p.id && !old) ? p : { key: p.key, name: p.name, mime: p.mime, size: p.size, progress: 0, refused: true, error: `Choose this picture again. ${p.id ? "It was kept for a day." : "It hadn’t arrived when the page was loaded again."}` })) };
  } catch { return blankCouncil(); }
}
function keep() {
  if (!place || hasLeft(`${whose}:`)) return;
  // One that doesn't fit any more would come back as it was before, which is worse than not at all.
  try { sessionStorage.setItem(place, JSON.stringify({ at: Date.now(), draft: now })); } catch { try { sessionStorage.removeItem(place); } catch { /* a browser that keeps nothing */ } }
}
export const councilDraft = {
  now: () => now,
  /** Changes it, whatever it is by then. */
  change(to: (d: CouncilDraft) => CouncilDraft) { now = to(now); keep(); heard.forEach((l) => l()); },
  /** Whose it is. Another person's or team's is let go, and what this one had in this tab comes back. What was put in before anybody was known, by a link into the form, is theirs. */
  of(user: string, team: string) { const here = at(user, team); if (place === here) return; now = place === null && now !== BLANK ? now : kept(here); place = here; whose = user; },
  reset() { now = BLANK; place = null; whose = ""; },
};
/** The draft of this person in this team, drawn again at every change. While the page is made on the server it is empty. */
export function useCouncilDraft(user: string, team: string): CouncilDraft {
  return useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => { councilDraft.of(user, team); return now; }, () => BLANK);
}
export const councilPictures = (to: (p: Pic[]) => Pic[]) => councilDraft.change((d) => ({ ...d, pictures: to(d.pictures) }));
/** The kinds of picture the council looks at. */
export const COUNCIL_TAKES = "PNG, JPEG or WebP";
export const addToCouncil = (team: TeamId, files: readonly File[]) => { councilDraft.change((d) => ({ ...d, uuid: null })); addPictures(team, files, now.pictures, councilPictures, COUNCIL_MOST.pictures, COUNCIL_TAKES); };
/** The form for the same thing once more, held against `was` if there is one. Its pictures have to be added again. */
export function councilDraftOf(ask: CouncilAsk, members: MemberId[], project: string | null, was?: Pick<Follows, "uuid" | "title" | "date">): CouncilDraft {
  const same: CouncilDraft = { ...blankCouncil(), kind: kindOf(ask), who: ask.about.who, task: ask.about.task, rivals: ask.rivals ?? [], draft: Boolean(ask.draft), members, freedom: ask.freedom, /* Empty words say that the brief was left out. */ brief: ask.background !== "", follows: was ? { ...was, kind: kindOf(ask), ...("url" in ask ? { url: ask.url } : {}) } : null };
  switch (ask.kind) {
    case "page": return { ...same, url: ask.url };
    case "flow": return { ...same, url: ask.url, does: ask.task };
    case "pictures": {
      if (ask.of !== "social" && ask.of !== "ad") return { ...same, of: ask.of, project };
      const p = ask.post, { post } = same;
      return { ...same, project, post: { ...post, ...(p && placeTakes(ask.of, p.where) ? { [ask.of]: p.where } : {}), text: p?.text ?? "", headline: p?.headline ?? "", button: p?.button ?? "" } };
    }
    case "prototype": return { ...same, prototype: ask.url, device: ask.device, project };
  }
}
