"use client";
// The Design council: who sits in it. Ten faces, and behind each a profile.
import { COUNCIL_NOTE, MEMBERS } from "@climbos/engine/council-parts";
import { PageHeader, Scroll } from "@/ui/kit";
import { MemberFace, useProfile } from "./council-cast";

export function CouncilWho() {
  const profile = useProfile();
  return (
    <>
      <PageHeader title="Council" subtitle="Ten simulated designers, three to ten for each review" />
      <Scroll>
        <ul aria-label="Members" className="grid gap-3 @min-[700px]/page:grid-cols-2">
          {MEMBERS.map((m) => <li key={m.id} className="grid"><button type="button" aria-label={`${m.name}, ${m.title}`} aria-describedby={`lens-${m.id}`} onClick={() => profile.open(m.id)} className="flex items-start gap-4 rounded-card border border-line-2 bg-surface p-4 text-left hover:bg-surface-2">
            <MemberFace id={m.id} size={64} /><span className="min-w-0 flex-1"><span className="block text-title">{m.name}</span><span className="block font-medium">{m.title}</span><span id={`lens-${m.id}`} className="mt-1 block text-pretty text-fg-2">{m.lens}</span></span>
          </button></li>)}
        </ul>
        <p className="max-w-[76ch] pt-4 text-pretty text-meta text-fg-2">{COUNCIL_NOTE}</p>
      </Scroll>
      {profile.sheet}
    </>
  );
}
