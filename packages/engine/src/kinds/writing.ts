// Novels and stories, scripts, video scripts and articles: read part by part, without a browser. Each form, such as a play, is a kind of its own, because people come to it in another way.
import type { Says } from "../prompts.ts";
import { text, type Subject, type SubjectType } from "../types.ts";
import { writingChecks } from "../writingChecks.ts";
import type { WorkForm } from "../writing.ts";
import { a, asking, CURIOSITY, fill, forms, known, more, NO_TASK, NOTHING, RISK, SOLD, stops, watches } from "./parts.ts";
import { situated, socialHabit } from "./words.ts";
import type { Kind } from "./index.ts";

type Writing = Extract<SubjectType, "story" | "script" | "videoScript" | "article" | "speech">;
/** What each type can be, as `fields.form` says it. The first is used when that is missing. */
export const WORK_FORMS = { story: ["novel", "shortStory", "children"], script: ["film", "tv", "stage"], videoScript: ["video", "podcast", "ad"], article: ["article", "essay", "post"], speech: ["speech"] } as const satisfies Record<Writing, readonly string[]>;
export type WritingForm = (typeof WORK_FORMS)[Writing][number];
/** The form that says how a text is split into parts, see `sections` and `pieces`. Null for a type that isn't read part by part. */
export function workFormOf({ type, fields }: Pick<Subject, "type" | "fields">): WorkForm | null {
  if (type === "story") return fields.form === "shortStory" || fields.form === "children" ? "story" : "novel";
  // A speech is met as spoken words are: its opening on its own, then a little more at a time.
  if (type === "speech") return "videoScript";
  return type === "script" || type === "videoScript" || type === "article" ? type : null;
}

type Asks = Record<Exclude<keyof typeof text.interview.input_schema.properties, "task_outcome">, string>;
type Form = {
  noun: string; plural: string; reader: string; place?: string; /** What the study calls it. Without it, `noun`. */ thing?: string; studyName: string;
  /** The study: what people are doing, who wants to know, what they do with it, whom they sound like, and how real people do it. */
  doing: string; maker: string; take: "read" | "watch" | "hear"; voice: string; habits: string;
  /** What each part is answered with: the question, how much they want more, what going on and stopping mean, and the reasons to stop in this form's words. */
  asked: string; want: string; on: string; stop: string; why: string;
  asks: Asks; told(subject?: Subject): string; first?: string; reason: string; arrives: string; usual: string; says: Omit<Says, "it">; media?: true;
  steps: number; pace: number; /** The title of a part, as an example for the report's writer. */ part: string; /** What the study did, beyond cutting it into parts. */ study?: string; caveat: string;
  /** It is over once it was said, so people answer the closing questions from memory. */ once?: true; named?: Kind["named"];
};

/** What is known of it before the first part, each only when the writer gave it. */
const cover = (s: Subject | undefined, title: string, line: string, genre: string) => known([title, s?.title], [line, s?.fields.line, 300], [genre, s?.fields.genre, 60]);

const PAPER = ["You find screens hard and would rather have paper.", "You manage to read on a screen, but not for long.", "You read on screens every day without trouble.", "You do most of your reading on screens."];
const reads = { technology: PAPER, curiosity: CURIOSITY, risk: RISK, attention: ["You are easily distracted and forget what you read a page ago.", "Your attention drifts after a few pages.", "You stay focused for a while.", "You stay focused and remember details."], reading: ["You seldom read anything long, and a full page of text puts you off.", "You skim, and read closely only when something holds you.", "You read a fair amount and give a text some time.", "You read closely and notice small things."] };
/** Whether they believe a story, which isn't the same as trusting its maker. */
const BELIEF = ["You go along with a story easily.", "You go along with a story as long as it makes sense.", "Things in a story have to add up before you believe them.", "You notice every slip in a story, and each one costs it some of your belief."];
const BOOKS = ["What a book costs hardly matters to you.", "You notice what a book costs.", "You think twice before you pay for a book, and often borrow one.", "You borrow books or read for free, and pay only for one you badly want."];
const SEATS = ["What it costs to see something hardly matters to you.", "You notice what it costs to see something.", "You think twice before you pay to see something, and often wait until it is free.", "You pay to see something only when you badly want to."];

// ---- Stories

const TALE = "not_for_me: it isn't their kind of story. confused: they lost the thread. lost_trust: they stopped believing in it. bored: it drags, or they don't care what happens to these people.";
/** What a novel and a short story share. */
const tale = {
  reader: "reader", studyName: "reading study", maker: "The author", take: "read", voice: "someone reading at home", why: TALE, says: { ...reads, trust: BELIEF, price: BOOKS },
  caveat: "Simulated readers are good at finding where a story loses people. They don’t predict sales, reviews or prizes.",
} satisfies Partial<Form>;
const tells = (thing: string, again: string, intent: string): Asks => ({
  purpose: `What the ${thing} is about, as this person would tell a friend who asks. Say if they couldn't follow it`,
  could_do: "The people and moments they still remember, in their own words. Only what stuck. Empty when nothing did",
  clarity: "How clear it was who was who and what was going on. 1 is they were lost, 3 is so-so, 5 is always clear", ease: "How easily it read. 1 is hard work, 3 is so-so, 5 is they forgot they were reading",
  trust: "How much they believed in the people and in what happens to them. 1 is not at all, 3 is on and off, 5 is fully", trust_reason: "What made them believe in it, or stop believing",
  best: `The moment that held them most, and in which part, ${NOTHING}`, worst: `The moment they were closest to putting it down, or did, and in which part, ${NOTHING}`,
  confusing_words: "Names, words or sentences they stumbled over. Each as it stands there, without saying why. Empty when none", one_change: "The one thing they would want to be different, said the way a reader would, or 'Nothing'", would_return: again, intent,
});

const novel: Form = {
  ...tale, noun: "novel", plural: "novels", place: "book", doing: "reading a novel", steps: 45, pace: 0.3, part: "Chapter 3",
  habits: `How real people read a novel
- They give a new book a page or two, then perhaps a chapter. Many books are put down there, and that is a normal result. So is reading to the end.
- They read on because they want to know what happens, or because they like being with these people. Good sentences alone don't keep them.
- They read fast where they are held and skim where they aren't. They forget names and small things, and seldom leaf back.
- Not knowing something yet is fine while they want to find out. Once they stop caring, it is a reason to stop.
- They measure it against the books they love. They don't know who wrote it or how long it took, and they make no allowances for that.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, what held them and what didn't, and whether they read on or put the book down.",
  want: more("to know what comes next", "they can't put it down"), on: "read on", stop: "put the book down for good",
  asks: tells("story", "How likely they are to read on, or, if they finished it, to read another book by this author. 1 is never, 3 is maybe, 5 is certainly", "Whether they would buy this book after what they have read: now, maybe later, unlikely or no"),
  told: (s) => `You felt like reading something new and picked this novel.${cover(s, "It is called", "The cover says", "It was among the books under")} That is all you know about it. Read it the way you read at home, and put it down when you normally would.`,
  first: "You want something new to read, and the picture shows several books. Look at the covers the way you do in a shop. Which one would you pick to read the first page? Picking none of them is a normal answer.",
  reason: "to be looking for a novel to read right now", usual: "You have an evening to yourself and feel like reading.",
  arrives: "Each of them has just picked up a novel they know nothing about. Give each a moment in their own day for reading, how much time they have, what they last read, and what makes them give up on a book. Let their tastes differ: some usually read other kinds of books. Don't mention this novel, and don't say whether they will like it.",
};
const shortStory: Form = {
  ...tale, noun: "short story", plural: "short stories", place: "story", doing: "reading a short story", steps: 24, pace: 0.6, part: "Part 2",
  habits: `How real people read a short story
- They expect it to get going at once, because there is so little of it. Many stop on the first page, and that is a normal result. So is reading to the end.
- They read it in one sitting or not at all. When their mind has wandered twice, they seldom come back.
- They read on because they want to know, or because of one person in it. Good sentences alone don't keep them.
- They want the ending to have been worth it. One that just stops can leave them cold, and so can one that explains itself.
- They measure it against stories they remember. They don't know who wrote it, and they make no allowances for that.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, what held them and what didn't, and whether they read on or stop.",
  want: more("to know how it goes on", "nothing could make them stop now"), on: "read on", stop: "stop reading it for good",
  asks: tells("story", "How likely they are to read another story by this author. 1 is never, 3 is maybe, 5 is certainly", "Whether they would buy a book of stories like this one: now, maybe later, unlikely or no"),
  told: (s) => `You have a little time, and this short story is in front of you.${cover(s, "It is called", "Under the title it says", "It stands under")} That is all you know about it. Read it the way you normally would, and stop when you normally would.`,
  first: "You have a little time and want something short to read. The picture shows several stories. Which one would you start? Starting none of them is a normal answer.",
  reason: "to be reading a short story right now", usual: "You have half an hour to yourself and feel like reading.",
  arrives: "Each of them has a short story in front of them that they know nothing about. Give each a moment in their own day for reading, how much time they have, and what they last read and what they made of it. Let their tastes differ: some seldom read stories. Don't mention this story, and don't say whether they will like it.",
};
/** Read by the adult who would read it aloud. climbOS has no child visitors, so nobody speaks for a child as if it were there. */
const children: Form = {
  ...tale, noun: "children’s story", plural: "children’s stories", place: "book", thing: "story", doing: "reading a story they might read aloud to a child", voice: "someone sitting on the edge of a child's bed", steps: 24, pace: 0.6, part: "Part 2",
  habits: `How real people read a story they might read to a child
- They have one child in mind, a child they know, and try each page on that child in their head. Would the child listen, laugh or ask something, or have run off by now?
- They hear their own voice. Long sentences, words they'd have to explain and pages where nothing happens are tiring to read aloud.
- They know that a good story is asked for again and again, and that they are the one who has to read it again and again.
- They judge for themselves which age it suits. They notice what may frighten a child or teach it something they don't want, and most don't like a lesson that is rubbed in.
- They speak for themselves. They can guess what a child would make of it, and they never say that a child said or did something.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, how it would go with the child they have in mind, and whether they read on or put the book back.",
  want: more("to read on to that child", "they'd start again from the front tonight"), on: "read on", stop: "put the book back for good",
  why: "not_for_me: it isn't the kind of story they'd read to a child. confused: they lost the thread, or a child would. lost_trust: something in it isn't right for a child. bored: it drags, or a child wouldn't sit through it.",
  asks: {
    ...tells("story", "How likely they are to read it aloud a second time when a child asks for it. 1 is never, 3 is maybe, 5 is certainly", "Whether they would buy it for a child: now, maybe later, unlikely or no"),
    could_do: "The moments and people they think a child would remember or ask about. Empty when there were none", clarity: "How clear the story would be to the child they had in mind. 1 is not at all, 3 is so-so, 5 is completely", ease: "How well it reads aloud. 1 is hard work, 3 is so-so, 5 is it reads itself",
    trust: "How right it felt for a child of the age they had in mind. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What made it feel right or wrong for a child, and which age they think it suits",
    confusing_words: "Words or sentences a child wouldn't follow, or that they stumbled over themselves. Each as it stands there, without saying why. Empty when none", one_change: "The one thing they would want to be different before they read it to a child, or 'Nothing'",
  },
  told: (s) => `You are looking for a story to read aloud to a child you know, and picked this one.${cover(s, "It is called", "The cover says", "It was among the books under")} Read it for yourself first, with that child in mind, and put it back when you normally would.`,
  first: "You are looking for a story to read aloud to a child you know, and the picture shows several children’s books. Look at the covers the way you do in a shop. Which one would you pick? Picking none of them is a normal answer.",
  reason: "to be choosing a story to read to a child right now", usual: "A child in your family likes to be read to, and you need a new story for this evening.",
  arrives: "Each of them is an adult who reads aloud to a child: their own, a grandchild, a niece or nephew, a neighbour's child, or a class. Give each that child's age, what the child likes and how long they sit still, when the two read together, and which stories they are tired of. Don't mention this story, and don't say whether they or the child will like it.",
  caveat: "Adults read this story with a child in mind, and no child heard it. Simulated readers are good at finding where a story loses people. They don’t predict sales, reviews or prizes.",
};

// ---- Scripts. Nobody is asked to judge a script: people take it as the film, the episode or the evening it wants to be.

const SCENES = "not_for_me: it isn't their kind of story. confused: they can't follow who is who or what is going on. lost_trust: they stopped believing in these people. bored: it drags, or they don't care how it ends.";
const played = {
  thing: "script", studyName: "script study", maker: "The writer", take: "watch", why: SCENES, says: { ...watches, trust: BELIEF, price: SEATS }, steps: 45, pace: 0.35, part: "INT. KITCHEN - DAY",
  study: "People read the script and pictured it. Nobody saw a performance, so say nothing about acting, pictures or music. They weren't asked about the format of the page.",
} satisfies Partial<Form>;
/** What people who picture a script notice, whatever it is made for. */
const PICTURED = `- They see it in their head and hear the voices. What they can't picture, and people they can't tell apart, they lose.
- They aren't in the business. The headings and directions only tell them where they are. They judge what happens and what people say.
- A scene in which nothing changes drags. They notice when people tell each other what both already know, and when everyone talks alike.`;
const shown = (what: string, again: string, intent: string): Asks => ({
  ...tells(what, again, intent),
  could_do: "The people, scenes and lines they still remember, in their own words. Only what stuck. Empty when nothing did", ease: "How well it kept moving. 1 is it dragged most of the time, 3 is it had slow stretches, 5 is it never dragged",
  trust: "How real the people and what people say to each other sounded. 1 is nobody talks like that, 3 is on and off, 5 is they could hear them", trust_reason: "What sounded real, or a line that didn't",
  best: `The scene that held them most, by its title, ${NOTHING}`, worst: `The scene that dragged most, or where they stopped, by its title, ${NOTHING}`,
  confusing_words: "Names they mixed up, and words or lines they didn't understand. Each as it stands there, without saying why. Empty when none", one_change: "The one thing they would want to be different, said the way someone in the audience would, or 'Nothing'",
});
const film: Form = {
  ...played, noun: "film script", plural: "film scripts", reader: "viewer", place: "script", doing: "taking in a film that exists only as a script so far", voice: "someone watching at home",
  habits: `How real people take in a film they get as a script
${PICTURED}
- They give a film about ten minutes to win them. After that they reach for their phone, and later they switch it off. Both are normal results, and so is staying to the end.
- They measure it against films they have paid to see, and they make no allowances because it hasn't been made yet.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have seen this part in their head, what held them and what dragged, and whether they watch on or switch it off.",
  want: more("to see what happens next", "nothing could make them switch it off"), on: "watch on", stop: "switch it off for good",
  asks: shown("film", "How likely they are to see it through to the end, or, if they did, to see the next film by these people. 1 is never, 3 is maybe, 5 is certainly", "Whether they would watch it once it is made: as soon as it is out, maybe later, unlikely or no"),
  told: (s) => `This film hasn't been made yet, so you get it as a script: where each scene plays, what happens and what people say.${cover(s, "It is called", "In one line:", "It is announced as")} That is all you know about it. See it in your head as if it were on at home, and stop where you would have switched it off.`,
  first: "You want to watch a film tonight, and the picture shows what there is. Which one would you put on? Putting on none of them is a normal answer.",
  reason: "to be choosing a film to watch right now", usual: "You have an evening to yourself and want to watch something.",
  arrives: "Each of them is about to watch a film they know nothing about. Give each an evening of their own for it, who is with them if anyone, what they last watched, and what makes them switch a film off. Let their tastes differ: some usually watch other kinds of films. Don't mention this film, and don't say whether they will like it.",
  caveat: "Simulated viewers read a script and saw no film. They are good at finding scenes that drag. They don’t predict ticket sales, ratings or awards.",
};
const tv: Form = {
  ...played, noun: "TV script", plural: "TV scripts", reader: "viewer", place: "script", doing: "taking in an episode that exists only as a script so far", voice: "someone watching at home",
  habits: `How real people take in an episode they get as a script
${PICTURED}
- They give a new series ten minutes, and one episode if it is lucky. There is always something else to put on. Stopping early is a normal result, and so is staying to the end.
- What brings them back is somebody they want to see again, or a question left open that they care about.
- They measure it against the series they love, and they make no allowances because it hasn't been made yet.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have seen this part in their head, what held them and what dragged, and whether they watch on or put on something else.",
  want: more("to see what happens next", "nothing could make them switch it off"), on: "watch on", stop: "put on something else and not come back",
  asks: shown("episode", "How likely they are to watch the next episode. 1 is never, 3 is maybe, 5 is certainly", "Whether they would watch it once it is made: as soon as it is out, maybe later, unlikely or no"),
  told: (s) => `This episode hasn't been made yet, so you get it as a script: where each scene plays, what happens and what people say.${cover(s, "It is called", "In one line:", "It is announced as")} That is all you know about it. See it in your head as if it were on at home, and stop where you would have put on something else.`,
  first: "You want something to watch tonight, and the picture shows several series. Which one would you try? Trying none of them is a normal answer.",
  reason: "to be choosing a series to try right now", usual: "You have an evening to yourself and want to watch something.",
  arrives: "Each of them is about to try a series they know nothing about. Give each an evening of their own for it, who is with them if anyone, what they are watching these days, and what makes them give up on a series. Let their tastes differ: some usually watch other things. Don't mention this series, and don't say whether they will like it.",
  caveat: "Simulated viewers read a script and saw no episode. They are good at finding scenes that drag. They don’t predict ratings or whether a series is picked up.",
};
const stage: Form = {
  ...played, noun: "play", plural: "plays", reader: "theatregoer", thing: "play", studyName: "theatre study", doing: "taking in a play that hasn't been staged yet", voice: "someone in the audience, whispering to a friend", part: "Act 1, Scene 2",
  habits: `How real people take in a play they get in writing
- They see a stage in their head: a few people, some light and not much else. What they can't picture, and people they can't tell apart, they lose.
- They aren't in the business. The directions only tell them where they are. They judge what happens and what people say.
- A play is mostly talk, so they notice when a speech goes on after its point is made, and when everyone talks alike.
- In a theatre people seldom walk out. Their mind does, and some go home at the interval. That is a normal result, and so is staying to the end.
- They measure it against evenings they have paid for, and they make no allowances because it hasn't been staged yet.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have seen this part in their head, what held them and what dragged, and whether they stay or have had enough.",
  want: more("to see what happens next", "they are on the edge of their seat"), on: "stay in their seat", stop: "stop following it, and go home at the interval",
  asks: shown("play", "How likely they are to see it through to the end, or, if they did, to see another play by this writer. 1 is never, 3 is maybe, 5 is certainly", "Whether they would buy a ticket to watch it on a stage: now, maybe later, unlikely or no"),
  told: (s) => `This play hasn't been staged yet, so you get it in writing: what happens and what people say.${cover(s, "It is called", "In one line:", "It is announced as")} That is all you know about it. See it in your head from a seat in the audience, and stop where it would have lost you for good.`,
  first: "You want an evening at the theatre, and the picture shows what is on. Which one would you buy a ticket for? Buying none is a normal answer.",
  reason: "to be spending an evening at the theatre", usual: "You have an evening free and somebody suggested the theatre.",
  arrives: "Each of them is about to see a play they know nothing about. Give each an evening of their own for it, who is with them if anyone, how often they go to a theatre and what they last saw, and what makes their mind wander there. Let their tastes differ: some would rather have seen a film. Don't mention this play, and don't say whether they will like it.",
  caveat: "Simulated theatregoers read a play and saw no performance. They are good at finding scenes that drag. They don’t predict ticket sales or reviews.",
};

// ---- Video scripts: words written to be said aloud

const spoken = {
  thing: "script", maker: "Whoever is going to record it", media: true, steps: 45, pace: 0.6,
  why: "not_for_me: it isn't about anything they care about. confused: they can't tell what it is about or where it is going. lost_trust: they stopped believing whoever is talking. bored: it takes too long to get to something.",
} satisfies Partial<Form>;
const HEARD = "- They hear the words and never see them written. A sentence nobody would say out loud sounds wrong at once, and a long one is lost halfway.";
const says = (what: string, again: string, intent: string): Asks => ({
  purpose: `What the ${what} is about, as this person would tell a friend, and whether the opening made that clear`, could_do: "What they still remember from it, in their own words. Only what stuck. Empty when nothing did",
  clarity: "How clear it was what they would get out of it. 1 is not at all, 3 is so-so, 5 is completely", ease: "How well it kept moving. 1 is it dragged most of the time, 3 is it had slow stretches, 5 is it never dragged",
  trust: "How much they trust whoever is talking. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What raised or lowered their trust",
  best: `The moment that held them most, and in which part, ${NOTHING}`, worst: `The moment they were closest to leaving, or did, and in which part, ${NOTHING}`,
  confusing_words: "Sentences that nobody would say out loud like that, quoted, and words they didn't understand. Each as it stands there, without saying why. Empty when none", one_change: "The one thing they would want to be different, or 'Nothing'", would_return: again, intent,
});
const video: Form = {
  ...spoken, noun: "video script", plural: "video scripts", reader: "viewer", place: "video", studyName: "viewing study", doing: "taking in a video that exists only as a script so far", take: "watch", voice: "someone watching on their own", says: { ...watches, trust: ["You trust what people in videos say easily.", "You trust someone who seems to know the subject.", "You want to know who is talking and why before you trust them.", "You are suspicious of everyone in a video until they prove themselves."], price: SOLD, media: socialHabit }, part: "Part 2",
  habits: `How real people watch a video
- They decide within seconds. They came for one thing, and whatever stands before it tries their patience.
${HEARD}
- They leave the moment they have what they came for, or see that it won't come. Few videos are watched to the end, so leaving early is a normal result, and so is staying.
- They have heard most advice before. Something they can picture or use keeps them longer than another promise.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have heard this part, what held them and what didn't, and whether they stay or leave the video. After the first part, start with its opening lines: would they have been enough to make them stay?",
  want: more("to see the rest", "nothing could make them leave now"), on: "keep watching", stop: "leave the video for good",
  asks: says("video", "How likely they are to watch another video from the same people. 1 is never, 3 is maybe, 5 is certainly", "Whether they would do something with it, such as like it, send it to someone or subscribe: now, maybe later, unlikely or no"),
  told: (s) => `You picked this video out of a list.${cover(s, "Its title is", "Under it stood", "It was suggested under")} It hasn't been filmed yet, so you get in writing what will be said and shown. Take it in as if it were playing, and stop where you would have left.`,
  first: "You have a few minutes and want to watch something. The picture shows what is suggested to you. Which video would you play? Playing none of them is a normal answer.",
  reason: "to be watching a video right now", usual: "You have a few minutes to yourself.",
  arrives: "Each of them has just picked a video. Give each a moment in their own day for it, how much time they have, and how much they already know about its subject, which can be nothing at all. Don't mention this video or what is said in it, and don't say whether they will like it.",
  study: "People read the script and pictured the video. Nobody saw it and nobody heard it, so say nothing about pictures, voices, music or editing.",
  caveat: "Simulated viewers read a script and saw no video. They are good at finding where it loses people. They don’t predict views, watch time or subscribers.",
};
const podcast: Form = {
  ...spoken, noun: "podcast script", plural: "podcast scripts", reader: "listener", place: "episode", studyName: "listening study", doing: "taking in a podcast episode that exists only as a script so far", take: "hear", voice: "someone with their hands in the washing-up", says: { ...video.says, trust: ["You trust what people in a podcast say easily.", "You trust someone who seems to know the subject.", "You want to know who is talking and why before you trust them.", "You are suspicious of everyone you listen to until they prove themselves."] }, part: "Part 2",
  habits: `How real people listen to a podcast
- They listen while doing something else. They catch most of it, and they can't look back.
- They give a show they don't know a few minutes. A long welcome, or people amusing each other, uses those up.
${HEARD}
- They stay for something they didn't know, for a story that goes somewhere, or because they like the company. Switching off early is a normal result, and so is staying.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have heard this part, what held them and what didn't, and whether they keep listening or switch it off. After the first part, start with its opening lines: would they have been enough to make them stay?",
  want: more("to hear the rest", "nothing could make them switch it off"), on: "keep listening", stop: "switch it off for good",
  asks: says("episode", "How likely they are to put on another episode. 1 is never, 3 is maybe, 5 is certainly", "Whether they would follow the show or tell someone about it: now, maybe later, unlikely or no"),
  told: (s) => `You put on this podcast episode.${cover(s, "It is called", "Under it stood", "It was listed under")} It hasn't been recorded yet, so you get in writing what will be said. Take it in as if it were in your ears while you do something else, and stop where you would have switched it off.`,
  first: "You want something to listen to, and the picture shows a list of episodes. Which one would you put on? Putting on none of them is a normal answer.",
  reason: "to be putting on a podcast right now", usual: "You have half an hour of housework ahead of you and want something to listen to.",
  arrives: "Each of them has just put on a podcast they don't know. Give each what they are doing meanwhile, how long that takes, and how much they already know about its subject, which can be nothing at all. Don't mention this podcast or what is said in it, and don't say whether they will like it.",
  study: "People read the script and imagined hearing it. In fact nobody heard it, so say nothing about voices, sound or music.",
  caveat: "Simulated listeners read a script and heard nothing. They are good at finding where it loses people. They don’t predict downloads or followers.",
};
/** Nobody picks an ad, so there is no first look, and nobody is told its working title. */
const ad: Form = {
  ...spoken, noun: "ad script", plural: "ad scripts", reader: "viewer", place: "ad", studyName: "viewing study", doing: "sitting through an ad that exists only as a script so far", take: "watch", voice: "someone waiting for the thing they really wanted to see", says: { ...video.says, trust: ["You believe what an ad says easily.", "You believe an ad that sounds sensible.", "You want proof before you believe an ad.", "You believe nothing an ad says until it is proven to you."] }, part: "Part 1",
  habits: `How real people sit through an ad
- Nobody came for it. It stands between them and what they wanted, and they skip it or look away as soon as they can. That is a normal result.
- It has a line or two to be about something they care about. Who is talking, and what is being sold, often passes them by.
${HEARD}
- They have heard every promise before. One thing they can picture does more than five claims.
- At most they remember one thing. Few buy anything because of one ad.
- They don't stay to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have heard this part of the ad, what held them and what didn't, and whether they let it play or skip it. After the first part, start with its opening lines: would they have been enough to keep them?",
  want: more("to hear the rest", "they've forgotten it is an ad"), on: "let it play", stop: "skip it, or stop paying attention",
  asks: {
    ...says("ad", "How likely they are to pay attention when the ad comes on again. 1 is never, 3 is maybe, 5 is certainly", "Whether they would do what the ad wants, such as look it up or buy it: now, maybe later, unlikely or no"),
    purpose: "What the ad was for, as far as they could tell, and whether the opening made that clear. Say if they aren't sure", could_do: "What they'd still remember tomorrow, such as who it was from and one thing it said. Only what stuck. Empty when nothing did",
    clarity: "How clear it was what is on offer and from whom. 1 is not at all, 3 is so-so, 5 is completely", trust: "How much they believe what it says. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What made them believe it or doubt it",
  },
  told: () => "You were about to watch something, and this ad comes first. It hasn't been made yet, so you get in writing what will be said and shown. Take it in as if it were playing, and stop where you would have skipped it or stopped paying attention.",
  reason: "to be watching something of their own when an ad comes on", usual: "You are about to watch something you picked.",
  arrives: "None of them is looking for an ad. Each is about to watch or listen to something they picked themselves. Give each that moment in their own day, and what they are in the middle of. Don't mention the ad, what it sells or a need for it.",
  study: "People read the script and pictured the ad. Nobody saw it and nobody heard it, so say nothing about pictures, voices, music or editing. Skipping an ad is normal, so say what lost them, and don't report the skipping itself.",
  caveat: "Simulated viewers read a script and saw no ad. They are good at finding what an ad leaves unclear. They don’t predict clicks or sales.",
};

// ---- A speech

const speech: Form = {
  noun: "speech", plural: "speeches", reader: "listener", place: "room", studyName: "listening study", doing: "listening to a speech in a room full of people", maker: "Whoever gives it", take: "hear", voice: "somebody in the fifth row, whispering to whoever sits beside them", once: true, steps: 24, pace: 0.6, part: "Part 2",
  says: { ...watches, trust: ["You believe what people say from the heart.", "You go along with a speaker who sounds sensible.", "You notice when somebody says what they are expected to say.", "You are wary of big words."], price: SOLD },
  habits: `How real people listen to a speech
- They hear it once, in order. They can't go back, and what they missed is gone.
- Their minds wander, and come back for a name they know, a story, a pause or a laugh.
- One thought at a time gets through. Lists, dates and long sentences are lost halfway. A sentence nobody would say out loud sounds wrong at once.
- They want to know early why they are listening and how long it will be. After the second ending they wait for the real one.
- Afterwards they remember a moment or two and how it felt. That is a normal result.
- They stay in their seats out of politeness. Their attention doesn't, and it owes nobody anything.`,
  asked: "Say what this person thinks now that they have heard this part, what held them and what didn't, and whether they are still listening. After the first part, start with how it opens: did it make them look up?",
  want: more("to hear the rest", "they hang on every word"), on: "keep listening", stop: "stop listening for good, though they stay in their seat",
  why: "not_for_me: it has nothing to do with them. confused: they lost the thread, or who is meant. lost_trust: it sounds put on. bored: it drags, or says the same thing again.",
  asks: {
    purpose: "What the speech was about, as this person would tell somebody who wasn't there. Say if they couldn't follow it", could_do: "The moments, names and sentences they still remember. Only what stuck. Empty when nothing did",
    clarity: "How clear it was what the speaker wanted to say. 1 is not at all, 3 is so-so, 5 is completely", ease: "How well it held them. 1 is their mind was elsewhere, 3 is on and off, 5 is they listened all the way",
    trust: "How sincere it sounded. 1 is put on, 3 is unsure, 5 is straight from the heart", trust_reason: "How it made them feel, and what did that",
    best: `The moment that held or moved them most, and in which part, ${NOTHING}`, worst: `The moment they lost interest or felt uneasy, and in which part, ${NOTHING}`,
    confusing_words: "Sentences that nobody would say out loud like that, quoted, and names or words they couldn't place. Each as they heard it, without saying why. Empty when none", one_change: "The one thing they would want to be different, or 'Nothing'",
    would_return: "How gladly they would hear this person speak again. 1 is never, 3 is it depends, 5 is any time", intent: "Whether they would go up to the speaker, or tell somebody about it: right after, maybe later, unlikely or no",
  },
  told: (s) => `You are in the room when ${s?.fields.fromName?.trim() ? "this person gives a speech" : "somebody you know gives a speech"}.${known(["The speaker is", s?.fields.fromName, 80], ["The occasion:", s?.fields.line, 300], ["It was written for these people:", s?.fields.to, 200])} You hear it once, from the first word to the last, and can't go back. Listen the way you normally would.`,
  reason: "to be sitting in the room when a speech is given", usual: "You came because you know the speaker.",
  arrives: "Each of them is in the room when a speech is given, and knows the speaker, some well and some only a little. Give each how they know the speaker, how they feel today and who sits beside them. Don't mention what the speech says, and don't say whether they will like it.",
  study: "People got the words of the speech as if they were hearing them. In fact nobody heard it, so say nothing about the voice, the pace of speaking or the room. Staying in their seat is politeness, so say where their attention went.",
  caveat: "Simulated listeners read the words and heard nobody. They are good at finding where a speech loses people. They don’t predict applause.",
  named: { short: ["Clear", "Held them", "Sincere"], purpose: "What it was about", clarity: "Clear what is meant", ease: "Held their attention", trust: "Sounded sincere", again: "Would gladly hear them again", back: "would gladly hear the speaker again", got: "could say what it was about", doubted: "What sounded put on", act: "Would they go up to the speaker, or tell somebody?" },
};

// ---- Articles

const TRUST = (thing: string) => ["You trust what you read easily.", `You trust ${thing} that sounds sensible.`, "You want to see where a claim comes from before you trust it.", `You are suspicious of ${thing} until it proves itself.`];
const online = {
  reader: "reader", studyName: "reading study", maker: "The writer", take: "read", steps: 24, pace: 0.6, part: "Part 2",
  why: "not_for_me: it isn't about anything they care about. confused: they can't follow it. lost_trust: they stopped believing the writer. bored: it takes too long, or says nothing new.",
  caveat: "Simulated readers are good at finding where a text loses people. They don’t predict traffic, shares or search results.",
} satisfies Partial<Form>;
const argues = (thing: string, again: string, intent: string): Asks => ({
  purpose: `What the ${thing} says, as this person would tell a friend in a sentence or two. Say if they aren't sure`, could_do: "What they learned or will remember, in their own words. Only what stuck. Empty when nothing did",
  clarity: "How clear it was what the writer wants to say. 1 is not at all, 3 is so-so, 5 is completely", ease: "How easily it read. 1 is hard work, 3 is so-so, 5 is it read itself",
  trust: "How much they trust the writer to be right and honest. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What raised or lowered their trust",
  best: `What was most worth reading, and in which part, ${NOTHING}`, worst: `Where they were closest to stopping, or did, and in which part, ${NOTHING}`,
  confusing_words: "Words or sentences they didn't understand. Each as it stands there, without saying why. Empty when none", one_change: "The one thing they would want to be different, or 'Nothing'", would_return: again, intent,
});
const article: Form = {
  ...online, noun: "article", plural: "articles", doing: "reading an article", voice: "someone reading on their own", says: { ...reads, trust: TRUST("an article"), price: SOLD },
  habits: `How real people read an article
- They came because of the headline. They read the first lines, then skim, and many leave before the end. That is a normal result, and so is finishing it.
- They look for what the headline promised. When it comes late or never, they go.
- They ask themselves how the writer knows. A claim with nothing behind it weighs little, and one thing they know to be wrong costs the writer the rest.
- They have read most of it somewhere before. Something new, or something they can use, keeps them.
- They seldom share anything, and then only what they'd put their own name to.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, what was worth reading and what wasn't, and whether they read on or leave.",
  want: more("to read the rest", "nothing could make them stop now"), on: "read on", stop: "close it for good",
  asks: argues("article", "How likely they are to read another article by the same writer. 1 is never, 3 is maybe, 5 is certainly", "Whether they would share it or send it to someone: now, maybe later, unlikely or no"),
  told: () => "You came across this article while reading online, and opened it. Read it the way you normally would, and close it when you have had enough.",
  first: "You have a few minutes to read, and the picture shows several headlines. Which one would you open? Opening none of them is a normal answer.",
  reason: "to be reading an article online right now", usual: "You have a few minutes to yourself and are reading online.",
  arrives: "Each of them has come across an article while reading online. Give each a moment in their own day for it, how much time they have, and how much they already know about its subject, which can be nothing at all. Don't mention this article or what it says, and don't say whether they will like it.",
};
const essay: Form = {
  ...online, noun: "essay", plural: "essays", doing: "reading an essay", voice: "someone reading on their own", says: { ...reads, trust: TRUST("an essay"), price: SOLD },
  habits: `How real people read an essay
- They give it a page to show them a mind they want to follow. Many stop there, and that is a normal result. So is finishing it.
- They don't have to agree. They stop when they can't tell where it is going, or when it says the same thing again in other words.
- A fine phrase with nothing in it costs the writer something. A small thing that was really seen keeps them.
- They ask themselves how the writer knows, and notice when a doubt they have is passed over.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, what was worth reading and what wasn't, and whether they read on or stop.",
  want: more("to see where it goes", "nothing could make them stop now"), on: "read on", stop: "stop reading it for good",
  asks: argues("essay", "How likely they are to read another essay by the same writer. 1 is never, 3 is maybe, 5 is certainly", "Whether they would share it or send it to someone: now, maybe later, unlikely or no"),
  told: () => "You came across this essay while reading online, and opened it. Read it the way you normally would, and stop when you have had enough.",
  first: "You have some time to read, and the picture shows several titles. Which one would you open? Opening none of them is a normal answer.",
  reason: "to be reading an essay right now", usual: "You have half an hour to yourself and feel like reading.",
  arrives: "Each of them has come across an essay while reading online. Give each a moment in their own day for it, how much time they have, and what they think about such subjects, which can be nothing at all. Don't mention this essay or what it says, and don't say whether they will like it.",
};
const post: Form = {
  ...online, noun: "post", plural: "posts", doing: "reading a post that came up between others", voice: "someone passing the time on their phone", media: true, says: { ...reads, trust: TRUST("a post"), price: SOLD, media: socialHabit },
  habits: `How real people read a post
- It came up between other posts. The first line decides whether they read a second one, and passing over it is a normal result.
- They read quickly, for as long as each line gives them something.
- They have seen the usual advice and the usual stories many times. When a story turns out to sell something, they feel used.
- Liking is cheap, commenting is rare and sharing is rarer.
- They don't read on to be polite, and they don't try to help the study.`,
  asked: "Say what this person thinks now that they have read this part, what was worth reading and what wasn't, and whether they read on or move on to the next post.",
  want: more("to read the rest", "nothing could make them stop now"), on: "read on", stop: "move on to the next post",
  asks: argues("post", "How likely they are to stop for the next post by the same writer. 1 is never, 3 is maybe, 5 is certainly", "Whether they would like it, comment on it or share it: now, maybe later, unlikely or no"),
  told: () => "This post came up while you were passing the time online. Read as much of it as you normally would, and move on when you have had enough.",
  first: "You are passing the time, and the picture shows several posts. Which one would you stop for? Stopping for none of them is a normal answer.",
  reason: "to be passing the time with posts right now", usual: "You have a few minutes to yourself.",
  arrives: "None of them is looking for anything in particular. Each is passing the time with whatever posts come up. Give each a moment in their own day for it, and what is on their mind. Don't mention this post or what it says.",
};

// ---- Kinds

function kindFor(type: Writing, f: Form): Kind {
  const thing = f.thing ?? f.noun;
  // A part is answered with fewer things than a step on a website. The rest of what a step holds stays empty.
  const turn = asking(text.reading.turn, { want: f.want, action: `go_on: ${f.on}. leave: ${f.stop}. When it ends here, go_on`, leave_reason: stops(f.why) }, f.asked) as unknown as typeof text.act;
  return {
    type, noun: f.noun, plural: f.plural, reader: f.reader, readers: `${f.reader}s`, ...(f.place ? { place: f.place } : {}), studyName: f.studyName,
    study: fill(text.reading.study, { doing: f.doing, study: a(f.studyName), maker: f.maker, thing, take: f.take, voice: f.voice, habits: f.habits }),
    // The turn is the act too, so the mark of a test's words covers it.
    act: turn, reads: { steps: f.steps, turn, ...(f.first ? { first: f.first } : {}), ...(f.once ? { fades: true as const } : {}) }, ...(f.named ? { named: f.named } : {}), steps: f.steps, pace: f.pace,
    interview: asking(text.interview, { ...f.asks, task_outcome: NO_TASK }),
    says: { ...f.says, it: `this ${thing}` }, wants: f.media ? ["media"] : [],
    opening: (setup, situation) => situated(setup.mode, situation, f.told(setup.subject)),
    describe: `You describe ${f.plural} for ${a(f.studyName)}.`, reason: f.reason, arrives: () => f.arrives, usual: () => f.usual, caveat: f.caveat,
    made: () => `People were asked after each part of the ${thing}. The study cut some of the parts itself, so don't report that one starts or breaks off in an odd place.${f.study ? ` ${f.study}` : ""} Say where something is by the title of its part, such as “${f.part}”, and never by a step's number. When someone stopped because it isn't their kind of ${f.noun.replace(" script", "")}, say so in the group notes and don't call it a fault. `
      + "Write findings as notes to the writer: what happened to people, where, and what to try. Never write a finding like a review: no stars, no verdict on the writer's talent, and nothing about what critics or other people think, also when you know the work.",
    checks: (subject) => writingChecks(subject), shows: () => false,
  };
}
/** A type with its forms. The first is the type itself, and `as` swaps in another when the subject names one. */
function writing<T extends Writing>(type: T, by: Record<(typeof WORK_FORMS)[T][number], Form>): Kind {
  return forms(WORK_FORMS[type].map((form) => [form, kindFor(type, by[form as keyof typeof by])]));
}
/** A novel, a short story or a children's story. */
export const story = writing("story", { novel, shortStory, children });
/** A film, an episode or a play, taken in as an audience would. */
export const script = writing("script", { film, tv, stage });
/** What will be said in a video, a podcast or an ad. */
export const videoScript = writing("videoScript", { video, podcast, ad });
/** An article, an essay or a post. */
const articles = writing("article", { article, essay, post });
/** A speech or a toast, heard once and in order. */
const speeches = writing("speech", { speech });
export { articles as article, speeches as speech };
