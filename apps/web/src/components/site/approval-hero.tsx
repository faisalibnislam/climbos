import { Pill } from "@/components/ui";

/*
  An example approval card for the home page hero, drawn with the app's own
  pieces. Decorative: screen readers get the caption instead. Its motion
  (the hero-* classes) is in globals.css.
*/

function MergeTag({ children }: { children: string }) {
  return <span className="ml-1 inline-flex h-5 items-center rounded-chip bg-blue-soft px-1.5 align-baseline text-meta font-medium text-blue">{children}</span>;
}

const fakeButton = "inline-flex h-8 items-center rounded-control px-3 text-ui font-medium";

export function ApprovalHero() {
  return (
    <figure className="mx-auto flex w-full max-w-md flex-col gap-3 lg:mx-0 lg:max-w-none">
      <figcaption className="sr-only">
        An example: climbOS has drafted an email to 14 opted-in people. You approve it, and it is sent.
      </figcaption>
      <div aria-hidden="true" className={`hero-card flex flex-col rounded-card border border-line bg-surface shadow-md`}>
        <div className="flex flex-col gap-1 border-b border-line px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-ui font-medium">Send 1 email to 14 opted-in people</p>
            <Pill tone="info">Outreach</Pill>
          </div>
          <p className="text-meta text-fg-2">Drafted by climbOS for Acme Dental, today 09:40</p>
        </div>
        <div className="p-4">
          <div className="flex flex-col gap-1.5 rounded-chip bg-surface-2 px-3 py-2.5">
            <p className="text-ui font-medium">Saturday appointments are open</p>
            <p className="text-ui leading-relaxed text-fg-2">
              Hi<MergeTag>First name</MergeTag>, we now see patients on Saturday mornings. If a weekday visit is hard to fit in, you can book a Saturday slot online in a minute.
            </p>
          </div>
        </div>
        <div className="grid border-t border-line px-4 py-3 [grid-template-areas:'slot'] *:[grid-area:slot]">
          <div className={`hero-actions flex flex-wrap items-center gap-2`}>
            <span className={`hero-press ${fakeButton} bg-lime text-lime-ink shadow-xs`}>Approve and send</span>
            <span className={`${fakeButton} border border-line-2 bg-surface text-fg shadow-xs`}>Edit</span>
            <span className={`${fakeButton} text-fg-2`}>Reject</span>
          </div>
          <div className={`hero-done flex flex-wrap items-center justify-between gap-2`}>
            <span className="flex items-center gap-2 text-ui font-medium text-sage">
              <span className="grid size-5 place-items-center rounded-full bg-lime-soft">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path className="hero-tick" d="M2.5 6.25 5 8.5l4.5-5" />
                </svg>
              </span>
              Sent to 14 people
            </span>
            <Pill tone="good">Approved by you, 09:41</Pill>
          </div>
        </div>
      </div>
      <div aria-hidden="true" className={`hero-next flex items-center justify-between gap-3 rounded-card border border-line bg-surface px-4 py-3`}>
        <span className="min-w-0">
          <span className="block truncate text-ui font-medium">Welcome email for new enquiries</span>
          <span className="block text-meta text-fg-2">Next, waiting for your yes</span>
        </span>
        <Pill tone="info">Journey</Pill>
      </div>
    </figure>
  );
}
