"use client";
// The New test forms for a deck, a proposal, a one-pager and a job post. A press release uses the email form (new-test-email.tsx).
import { DOCX, FORM_TITLES, FORMS, graphemes, JOB_HOURS, JOB_WHERE, MOST_POINTS, PPTX } from "@climbos/engine";
import { byText, chosenOf, docNotes, docWhy, MOST_SHEETS, saidOf, searchedFor } from "@/lib/doc-draft";
import { MOST_JOB_TEXT, MOST_POINT, MOST_WANTED } from "@/lib/doc-words";
import { MOST_AD, MOST_TO } from "@/lib/everyday-words";
import { Field, Segmented, TextArea } from "@/ui/kit";
import { Labelled, LinesField } from "./new-test-ad";
import { Count, edits, Files, NO_HEIC, PICTURES, type FormProps } from "./new-test-parts";
import { pageOf } from "./new-test-types";

export { docWhy };

const PDF = ["application/pdf", ".pdf"], WORD = [DOCX, ".docx"], SLIDES = [PPTX, ".pptx"];
const Note = ({ children }: { children: React.ReactNode }) => <p className="text-meta text-fg-2">{children}</p>;
/** A row of choices with its name above it. */
function Choice<T extends string>({ title, value, options, onChange }: { title: string; value: T; options: { id: T; title: string }[]; onChange: (v: T) => void }) {
  return <div className="flex min-w-0 flex-col gap-1.5"><span aria-hidden="true" className="text-ui font-medium">{title}</span><Segmented label={title} value={value} options={options} onChange={onChange} /></div>;
}
/** What to know about the file or text before the start. */
const Notes = ({ d }: Pick<FormProps, "d">) => docNotes(pageOf(d)!).map((n) => <Note key={n}>{n}</Note>);

function Sender({ d, set }: Pick<FormProps, "d" | "set">) {
  const { field } = edits({ d, set });
  return <div className="flex flex-col gap-1"><Labelled title="Who sends it"><Field label="Who sends it" placeholder="Such as Larkfield Boots" maxLength={200} value={pageOf(d)!.fields?.sender ?? ""} onChange={(v) => field("sender", v)} /></Labelled><Note>As the reader would know them, such as your company’s name.</Note></div>;
}

/** Slides, flipped through one by one. */
export function DeckForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, { change } = edits({ d, set });
  return (
    <>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The deck</h2>
        <div className="flex flex-col gap-2">
          <Files label="The deck" one files={s.files} accept={[...PDF, ...SLIDES]} limits={`One PDF or PowerPoint file, up to 25 MB. People see the first ${MOST_SHEETS} slides.`} onAdd={(files) => add(files)} remove={remove} retry={retry} />
          <Notes d={d} />
        </div>
        <Labelled title="Name of this deck"><Field label="Name of this deck" placeholder="Such as Larkfield for retailers" maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <Sender d={d} set={set} />
      </section>
    </>
  );
}

const FROM = [{ id: "file", title: "Upload a file" }, { id: "text", title: "Paste the text" }] as const;
/** A proposal, or a one-pager, case study or lead magnet: a file or its text. */
export function PaperForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, one = s.type === "onePager", text = byText(s), { change, field } = edits({ d, set });
  return (
    <>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">{one ? "The document" : "The proposal"}</h2>
        {one && <div className="flex flex-col gap-1.5">
          <Choice title="What kind of document it is" value={chosenOf(s, "form", FORMS)} options={FORMS.map((id) => ({ id, title: FORM_TITLES[id] }))} onChange={(form) => field("form", form, { template: undefined })} />
          <Note>{chosenOf(s, "form", FORMS) === "onePager" ? "Each reader gets about half a minute." : "Readers take as long as it holds them."}</Note>
        </div>}
        <div className="flex flex-col gap-2">
          <Segmented label="How you add it" value={text ? "text" : "file"} options={[...FROM]} onChange={(from) => field("from", from)} />
          {text ? <>
            <TextArea label="The text" rows={10} maxLength={100_000} placeholder="Paste the text readers should see." value={s.text} onChange={(t) => change({ text: t })} />
            <Note>Start a line with # for a heading.</Note>
          </> : <Files label="File" one files={s.files} accept={[...PDF, ...WORD, ...(one ? PICTURES : [])]} limits={one ? `One PDF, Word file or picture, up to 25 MB. ${NO_HEIC}` : `One PDF or Word file, up to 25 MB. People see the first ${MOST_SHEETS} pages.`} onAdd={(files) => add(files)} remove={remove} retry={retry} />}
          <Notes d={d} />
        </div>
        <Labelled title="Name"><Field label="Name" placeholder={one ? "Such as Larkfield in one page" : "Such as New boots for Harbour Stores"} maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <Sender d={d} set={set} />
        {one && <LinesField label="What should people remember?" title="What should people remember? (optional)" rows={3} most={MOST_POINTS} limit={MOST_POINT} measure={graphemes} placeholder="One thing per line" note="Readers are never told. The report shows who remembered what." value={fields.points ?? ""} onChange={(v) => field("points", v)} />}
      </section>
    </>
  );
}

/** A CV, and the job it is held against. */
export function CvForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, text = byText(s), { change, field } = edits({ d, set }), ad = graphemes(fields.ad?.trim() ?? "");
  return (
    <>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The CV</h2>
        <div className="flex flex-col gap-2">
          <Segmented label="How you add it" value={text ? "text" : "file"} options={[...FROM]} onChange={(from) => field("from", from)} />
          {text ? <>
            <TextArea label="The text" rows={10} maxLength={100_000} placeholder="Paste the CV as people read it." value={s.text} onChange={(t) => change({ text: t })} />
            <Note>Start a line with # for a heading.</Note>
          </> : <Files label="File" one files={s.files} accept={[...PDF, ...WORD]} limits="One PDF or Word file, up to 25 MB" onAdd={(files) => add(files)} remove={remove} retry={retry} />}
          <Notes d={d} />
        </div>
        <Labelled title="Name of this test"><Field label="Name of this test" placeholder="Such as CV for bakeries" maxLength={200} value={s.title} onChange={(title) => change({ title })} /></Labelled>
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The job</h2>
        <Labelled title="Which job is it for? (optional)"><Field label="Which job is it for?" placeholder="Such as Baker at a small bakery" maxLength={MOST_TO} value={fields.role ?? ""} onChange={(v) => field("role", v)} /></Labelled>
        <div className="flex flex-col gap-1"><Labelled title="The job ad (optional)" count={ad > MOST_AD * 0.9 && <Count n={ad} of={MOST_AD} over={ad > MOST_AD} />}><TextArea label="The job ad" rows={6} placeholder="Paste the ad, and readers hold the CV against it." value={fields.ad ?? ""} onChange={(v) => field("ad", v)} /></Labelled><Note>Readers judge the work only, never age, origin, family or looks.</Note></div>
      </section>
    </>
  );
}

const WHERE = { site: "On site", hybrid: "Hybrid", remote: "Remote" } as const, HOURS = { full: "Full-time", part: "Part-time", contract: "Contract" } as const;
/** What a post that names no place or hours starts with. Nothing of it is drawn. */
const UNSAID = { id: "", title: "Not said" } as const;
/** A job post among others on a job site. */
export function JobForm({ d, set, chat = false }: FormProps & { /** A chat app plays the test, so climbOS writes nothing. */ chat?: boolean }) {
  const s = pageOf(d)!, fields = s.fields ?? {}, wanted = graphemes((fields.wanted ?? "").trim()), long = graphemes(s.text.trim()), { change, field } = edits({ d, set });
  return (
    <>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The job</h2>
        <Labelled title="Job title"><Field label="Job title" placeholder="Such as Baker" maxLength={200} height="h-10" value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="Company"><Field label="Company" placeholder="Such as Larkfield Bakery" maxLength={200} value={fields.company ?? ""} onChange={(v) => field("company", v)} /></Labelled>
          <Labelled title="Place (optional)"><Field label="Place" placeholder="Such as Leeds" maxLength={200} value={fields.place ?? ""} onChange={(v) => field("place", v)} /></Labelled>
        </div>
        <div className="flex flex-col gap-1"><Labelled title="Pay (optional)"><Field label="Pay" placeholder="Such as £13 an hour" maxLength={200} className="tabular-nums" value={fields.pay ?? ""} onChange={(v) => field("pay", v)} /></Labelled><Note>As the post shows it. Leave it empty if the post shows none.</Note></div>
        <div className="flex flex-wrap gap-x-6 gap-y-4">
          <Choice title="Where the work is" value={saidOf(s, "where", JOB_WHERE)} options={[UNSAID, ...JOB_WHERE.map((id) => ({ id, title: WHERE[id] }))]} onChange={(v) => field("where", v)} />
          <Choice title="Hours" value={saidOf(s, "hours", JOB_HOURS)} options={[UNSAID, ...JOB_HOURS.map((id) => ({ id, title: HOURS[id] }))]} onChange={(v) => field("hours", v)} />
        </div>
        <Labelled title="The post" count={long > MOST_JOB_TEXT * 0.9 && <Count n={long} of={MOST_JOB_TEXT} over={long > MOST_JOB_TEXT} />}><TextArea label="The post" rows={10} placeholder="Paste the post as job seekers read it." value={s.text} onChange={(text) => change({ text })} /></Labelled>
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The search</h2>
        <Labelled title="What people search for"><Field label="What people search for" placeholder="The job in the title, if left empty" maxLength={200} value={searchedFor(s)} onChange={(v) => field("term", v)} /></Labelled>
        <div className="flex flex-col gap-1"><Labelled title="Who should apply? (optional)" count={wanted > 0 && <Count n={wanted} of={MOST_WANTED} over={wanted > MOST_WANTED} />}><TextArea label="Who should apply?" rows={3} placeholder="Such as Bakers with a year or two in a shop, who can start at five" value={fields.wanted ?? ""} onChange={(v) => field("wanted", v)} /></Labelled><Note>Job seekers are never told. The report’s writer uses it to say whether the right people would apply.</Note></div>
      </section>
      <div className="flex flex-col gap-1">
        {fields.boardOf?.trim() ? <>
          <Note>The earlier test’s other posts are used again, at no charge.</Note>
          <Note>{chat ? "If they can’t be, built-in ones stand around yours, in English only." : "If they can’t be, such as after a new search, climbOS writes seven others for one small charge."}</Note>
        </> : chat ? <Note>With a chat app, climbOS’s built-in posts stand around yours. They cost nothing, and are in English only.</Note> : <>
          <Note>climbOS writes seven other posts for the same search so yours sits among them. That is one small charge when the test starts.</Note>
          <Note>If they can’t be written, built-in posts are used. Those are in English only.</Note>
        </>}
      </div>
    </>
  );
}
