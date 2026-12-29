// The part of the developer documentation about what is met part by part. It shows only the types that can be started, so before their release it is empty.
import { startable, type SubjectType } from "@climbos/engine";
import { API_EXAMPLES, shown, type ApiExample } from "@/lib/api-examples";
import { C, Code, P, Section, Table } from "./docs-parts";

const open = (types: SubjectType[]) => types.some((t) => startable(t));
export const partsOpen = () => open(Object.keys(API_EXAMPLES) as SubjectType[]);
const NEEDS: { types: SubjectType[]; needs: React.ReactNode }[] = [
  { types: ["story", "script", "videoScript", "article"], needs: <><C>text</C>, the whole work as it is: up to 150,000 words for a novel or a script, 90,000 for a story or an article. climbOS finds its chapters, scenes and headings. <C>form</C> is <C>novel</C>, <C>shortStory</C> or <C>children</C>; <C>film</C>, <C>tv</C> or <C>stage</C>; <C>video</C>, <C>podcast</C> or <C>ad</C>; <C>article</C>, <C>essay</C> or <C>post</C>. <C>title</C>, <C>line</C> (one line about it) and <C>genre</C> are up to you</> },
  { types: ["speech"], needs: <><C>text</C>, the whole speech. <C>line</C> is the occasion, <C>fromName</C> who gives it and <C>to</C> who listens. Listeners hear it once, in order</> },
  { types: ["video"], needs: <>A public YouTube <C>link</C> with its length in <C>seconds</C>, up to 3600, and <C>form</C>: <C>youtube</C>, <C>short</C> or <C>other</C>. Any other video goes by <C>work</C></> },
  { types: ["song", "spoken", "audioAd"], needs: <><C>work</C>, the id of a recording that was tested in climbOS before</> },
  { types: ["look"], needs: <><C>form</C>, and in <C>what</C> what it is really for, which nobody in the test is told. A <C>name</C> or <C>slogan</C> goes in <C>text</C>. A <C>logo</C>, <C>poster</C> or <C>screen</C> is a picture, so it goes by <C>work</C></> },
  { types: ["idea"], needs: <><C>form</C>: <C>idea</C> or <C>pricing</C>, and the idea or the plans in <C>text</C>, up to 1,000 words. An idea needs <C>about</C>, the part of life it is about, in words that don’t give it away. <C>currency</C> and <C>per</C> (<C>once</C>, <C>month</C>, <C>year</C> or <C>use</C>) say how people name prices. Without <C>currency</C> that is the money in the text, or US dollars. <C>own</C> leaves everybody their own money, which seldom gives a range</> },
  { types: ["shelf"], needs: <>The name as <C>title</C>, what people look for in <C>what</C>, and <C>form</C>: <C>packaging</C>, <C>listing</C> or <C>local</C>. <C>price</C>, <C>rating</C>, <C>line</C> and <C>place</C> as it shows them, and in <C>rivals</C> up to five others as JSON. Without rivals, climbOS makes some up. By API the shelf is described in words</> },
];

export function PartsDocs() {
  if (!partsOpen()) return null;
  const each = (Object.entries(API_EXAMPLES) as [SubjectType, ApiExample][]).filter(([t]) => startable(t));
  return (
    <Section id="parts" title="Writing, video, sound and ideas">
      <P>People meet these part by part, and may stop. The API takes pasted text and public YouTube links. It can’t take a film, a recording or a picture, so test those once in climbOS and then use the work’s id here. Send only what you own or may test.</P>
      <Table head={["Type", "What it needs"]} rows={NEEDS.filter((n) => open(n.types)).map((n) => [<span key="a">{n.types.map((t) => <span key={t} className="block"><C>{t}</C></span>)}</span>, n.needs])} />
      <P>Everything besides <C>type</C>, <C>title</C>, <C>text</C>, <C>link</C> and <C>work</C> goes in <C>fields</C>, as text. Up to two <C>versions</C> beside the <C>subject</C> are met by the same people. By API nobody first picks a work among others, unless climbOS prepared it with that.</P>

      <h3 className="mt-10 font-semibold">What a test will take</h3>
      <P>The answer to a start has an <C>estimate</C> in credits. Send <C>{"\"estimate_only\": true"}</C> to get it without starting anything.</P>
      <Code label="Asking what a video would take">{`POST /tests
{ "estimate_only": true, "visitors": 10,
  "subject": { "type": "video", "link": "https://youtu.be/…", "fields": { "seconds": "754" } } }

{ "started": false,
  "estimate": { "credits": 571, "credits_at_most": 571, "listening": 45, "aside": 60 } }`}</Code>
      <Table head={["Field", "Meaning"]} rows={[
        [<C key="a">credits</C>, "What the test is likely to take, all versions together"],
        [<C key="a">credits_at_most</C>, "What it takes if everyone stays to the end. Never more than the limit, where the test pauses"],
        [<C key="a">listening</C>, <>For video and sound: how much of <C>credits</C> is for writing down what is seen and heard, once for everyone</>],
        [<C key="a">aside</C>, <>For video and sound: what has to be free before listening starts. What it doesn’t take comes back. With less, the start is refused with status 402</>],
      ]} />

      <h3 className="mt-10 font-semibold">Works prepared in climbOS</h3>
      <P><C>GET /works</C> lists what your team has tested and still has files of, newest first. Files are deleted 30 days after a work’s last test. Pass the <C>id</C> as <C>work</C> with its <C>type</C>, and it is tested again as it was.</P>
      <Code label="The works of a team">{`{ "data": [
  { "id": "3e0b7c52-…", "type": "song", "title": "Kitchen Light", "form": "vocals", "words": null, "seconds": 240, "until": "2027-01-28T09:31:05.000Z" }
] }`}</Code>

      <h3 className="mt-10 font-semibold">A request and an answer for each type</h3>
      <P>Below is what stands in <C>result</C> beside the findings. Visitors go by their id, such as <C>V01</C>. <C>want_to_go_on</C> and <C>mood</C> are averages from 1 to 5. Half of the answers to a price lie between <C>low</C> and <C>high</C>. Real rivals on a shelf go by a letter, and no answer holds the work itself.</P>
      <P>Visitors read a description of video and sound. They don’t hear it. Prices are what simulated people say, and they don’t predict what real people pay. Show your own readers that too.</P>
      {each.map(([type, { name, ask, answer }]) => (
        <div key={type} className="mt-8"><h4 className="font-medium">{name}</h4><Code label={`${name}: the request`}>{shown(ask)}</Code><Code label={`${name}: the answer`}>{shown(answer)}</Code></div>
      ))}
    </Section>
  );
}
