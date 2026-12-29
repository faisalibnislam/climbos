// What each "what you can test" page says. The facts come from HANDOFF.md, Features.
import { startable, type SubjectType } from "@climbos/engine";
import type { Path } from "./pages";
import type { SceneId } from "./thoughts";

export type Kind = {
  path: Path; h1: string; lede: string; scene: SceneId;
  /** How the visitors meet it, told in order. */
  story: { title: string; text: string }[];
  kinds: { title: string; list: [string, string][] };
  second?: { scene: SceneId; title: string; text: string };
  learn: { title: string; lede: string; list: [string, string][] };
  limit: { title: string; text: string };
  asked: [string, string][]; guide?: Path; next: Path[];
};
/** Every type of test, named as in the app. A test compares this list with the app's own. */
export const EVERYTHING: { group: string; types: [string, string][] }[] = [
  { group: "Websites and designs", types: [["Website", "Visitors explore it in a real browser"], ["Prototype", "People click through a design before it’s built"], ["Page", "Any text, PDF or picture, read from top to bottom"]] },
  { group: "Email", types: [["Newsletter", "Readers find it in a full inbox"], ["Cold email", "The people you target find it at work"], ["Email sequence", "Three to seven emails over several days"], ["Product email", "It arrives at the moment it would"]] },
  { group: "Ads", types: [["Search ad", "On a results page among other ads"], ["Social ad", "In a feed between other posts"], ["Banners", "In the ad places of an article"]] },
  { group: "Social and video", types: [["Social post", "Scrolled past, liked, commented on or shared"], ["Profile", "Would a stranger follow it?"], ["Video title and thumbnail", "On a screen full of videos"]] },
  { group: "Documents", types: [["Deck", "Flipped through slide by slide"], ["Proposal", "Read by the people who decide"], ["One-pager", "Skimmed for half a minute"], ["Press release", "Found in a journalist’s inbox"], ["Job post", "Met by job seekers among other jobs"]] },
  { group: "Stores and AI", types: [["App listing", "Among other apps for the same search"], ["AI answer", "What an assistant says when buyers ask"]] },
  { group: "Writing", types: [["Brand voice", "Which text sounds unlike the rest?"], ["Support replies", "Read by the customer who asked"]] },
];
/** The types that came later, each shown once it can be started. */
export const SOON: { group: string; types: [SubjectType, string, string][] }[] = [
  { group: "Video and audio", types: [["video", "Video", "Watched part by part, until they leave"], ["song", "Song", "Met in a playlist, and skipped when they would"], ["spoken", "Podcast or audiobook", "An episode or a chapter, until they switch it off"], ["audioAd", "Audio ad", "Played between two songs. Do they know whose it was?"]] },
  { group: "Stories, scripts and articles", types: [["story", "Story", "A novel, a short story or one for children"], ["script", "Script", "Film, TV or stage, scene by scene"], ["videoScript", "Video script", "For a video, a podcast or an ad, before it’s recorded"], ["article", "Article", "Who gets past the headline, and who finishes"]] },
  { group: "Jobs and career", types: [["application", "Job application", "In the inbox of someone who hires"], ["cv", "CV", "Read by people who hire, who know the job ad"], ["portfolio", "Portfolio", "Visited by people who hire"]] },
  { group: "Everyday", types: [["message", "Important message", "What people understand, and how it makes them feel"], ["speech", "Speech", "Heard once, from the first word to the last"], ["fundraiser", "Fundraiser", "Would they give, and what makes them doubt?"], ["invitation", "Invitation", "Do they know when, where and how to answer?"]] },
  { group: "Ideas, names and packages", types: [["idea", "Idea or pricing", "Do they have the problem, and what sounds fair?"], ["look", "Quick look", "A logo, name, slogan, poster or first screen, seen once"], ["shelf", "Shelf", "A package or a listing among its rivals"]] },
];
/** Every type that can be started now. */
export const everything = (): typeof EVERYTHING => [...EVERYTHING, ...SOON.map((g) => ({ group: g.group, types: g.types.filter(([id]) => startable(id)).map(([, name, note]): [string, string] => [name, note]) })).filter((g) => g.types.length)];
export const KINDS: Kind[] = [
  {
    path: "/test/websites", scene: "website", h1: "Watch people try to use your website",
    lede: "Give them something to do, such as finding a present under $20, or let them wander. They open your site in a real browser, on a phone or a computer, and go as far as their patience lasts.",
    story: [
      { title: "Each person has a reason to be there", text: "Someone needs a birthday present by Saturday. Someone else saw an ad. climbOS reads your site first, then gives every visitor a believable reason, or uses the task you write." },
      { title: "They see what a person sees", text: "Visitors look at the screen, scroll, click, type and go back. Some have small phones, poor eyesight or a slow connection, and you can add someone who uses a screen reader. If a button does nothing, they try it again and lose patience." },
      { title: "They say why they left", text: "Every step has a thought and a screenshot. At the end they answer questions about what they understood, what they trusted and whether they’d come back." },
    ],
    kinds: { title: "Four ways to run it", list: [
      ["One page or a whole journey", "Point visitors at a landing page, or let them go from the home page to the checkout."],
      ["Your site beside a competitor’s", "The same people try both, and you see where each one does better."],
      ["Before it’s built", "Upload the screens of a prototype, or paste its share link, and people click through the design."],
      ["Again after a change", "Run the same people a second time and see which problems are gone."],
    ] },
    learn: { title: "What the report tells you", lede: "It opens with a verdict and a grade, then lists the problems, worst first.", list: [
      ["What stops people", "Each problem with its severity, a fix, who ran into it and the screen it happened on."],
      ["Where they go", "Maps of where visitors clicked, how far down they got and the path they took to the goal."],
      ["Who it’s hard for", "Results by age, device, technology skill, English and access need. Small groups are marked as small."],
      ["What’s broken under the hood", "Over 60 checks of speed, text, pictures, links, phone layout, search basics and security, measured without AI."],
    ] },
    limit: { title: "Test sites you own or have permission to test", text: "Visitors never create an account, get around a bot check or finish a purchase. If a site refuses them, they leave and the report says so." },
    asked: [
      ["Can visitors reach the checkout?", "Yes. They can fill a basket and complete the form. climbOS stops the order itself before it leaves the browser."],
      ["Does it work on a site that isn’t in English?", "Yes. You can choose visitors who speak the language, and read the report in another one."],
      ["Do I have to install anything on my site?", "No. Visitors open the public address like anyone else. There’s no script or tag to add."],
      ["Will the visits show in my analytics?", "They can, because a real browser opens your pages. You’ll see a few visits around the time of the test."],
    ],
    guide: "/guides/why-people-leave-your-website", next: ["/for/online-shops", "/test/emails", "/how-it-works"],
  },
  {
    path: "/test/emails", scene: "inbox", h1: "Find out if they’d open it, before you press send",
    lede: "Your email arrives in an ordinary inbox among other people’s messages. Some readers open it, some never do, and all of them tell you why.",
    story: [
      { title: "First, only the sender and the subject", text: "Readers see your name, subject line and preview text in a list with everything else that arrived that day. Nobody tells them which email is being tested." },
      { title: "Then the email itself", text: "The people who open it read it as it would look in a mail app, on a phone or a computer. They stop where they lose interest, and say what they think it wants from them." },
      { title: "Then what they do about it", text: "They reply, click, delete it, mark it as spam or unsubscribe, and the report counts each one. You see which link got the clicks and which one nobody saw." },
    ],
    kinds: { title: "Four kinds of email", list: [
      ["Newsletters", "Add the .eml or .html file, or paste the text. When the report finds fault with the subject line, the same people can try two new ones beside it."],
      ["Cold emails", "The people you target find it in a busy work inbox, and decide whether you’ve earned a reply."],
      ["Sequences", "Three to seven emails, spread over several days. People stop getting them once they unsubscribe."],
      ["Product emails", "Welcome, receipt, password reset or trial ending. Readers know what they just did, so you see if the email answers it."],
    ] },
    second: { scene: "email", title: "See the line that loses them", text: "A friendly email can still end on a delivery price. The report quotes readers on the exact line, and counts how many reached it." },
    learn: { title: "What you find out", lede: "Counts come with the words behind them, so you know what to rewrite.", list: [
      ["Who opened it, and why", "How many picked it out of the inbox, and what the others chose instead."],
      ["Where they stopped", "The last thing each reader looked at before they closed it."],
      ["What they thought it was for", "Readers say in their own words what you want from them. It’s often not what you meant."],
      ["Whether it might land in spam", "Free checks of SPF, DKIM and DMARC, plus the subject, links, unsubscribe link and spam words. No AI, no credit."],
    ] },
    limit: { title: "These numbers aren’t your open rate", text: "Fifty simulated readers can show you that a subject line is confusing. They can’t tell you that 24% of your list will open it. After you send, type in the real rates and climbOS keeps the two side by side." },
    asked: [
      ["Does climbOS send my email to anyone?", "No. Readers see it inside a test screen. Nothing goes to your list, and nothing is sent in your name."],
      ["Which files can I add?", "An .eml or .html file, pasted text or HTML, or the “view in browser” link of an email you’ve already made."],
      ["Do the readers know they’re testing an email?", "They know they’re checking their inbox. They aren’t told which message is yours."],
    ],
    guide: "/guides/how-to-test-an-email", next: ["/for/marketing-teams", "/test/ads-and-social", "/test/websites"],
  },
  {
    path: "/test/ads-and-social", scene: "social-post", h1: "Test the ad before you pay for the clicks",
    lede: "People scroll a feed or search for something they need. Your ad is one of many things on the screen, and nobody points it out.",
    story: [
      { title: "It has to be noticed first", text: "Viewers scroll past photos, news and other ads. The report starts with how many noticed yours at all." },
      { title: "Then it has to be worth a tap", text: "Those who stop read it, like it, hide it, comment or tap through. The ones who scrolled on say what they went to instead." },
      { title: "Then the page has to match", text: "Let the people who tapped carry on to your landing page. If the page doesn’t repeat what the ad promised, they tend to leave." },
    ],
    kinds: { title: "What you can put in front of them", list: [
      ["Search ads", "Your headlines and descriptions on a results page, in different positions, among ads for the same search."],
      ["Social ads and posts", "One picture, up to ten side by side, or a video of up to 60 seconds, with or without sound."],
      ["Banners", "Up to five standard sizes on a news article. Each size is counted only for people who could see it."],
      ["Profiles", "Your page, its description, link and posts. Would a stranger follow it?"],
    ] },
    second: { scene: "search-ad", title: "On a results page, you’re one of many", text: "Every searcher sees a different mix of your headlines, so each one gets a fair turn. You learn which words people repeated back when they said why they clicked." },
    learn: { title: "What you find out", lede: "Compare up to three versions. The same people meet each one in the same place.", list: [
      ["Which version people chose", "What they did decides it. When the gap is small, the report says it’s too close to call."],
      ["Why the others scrolled on", "In their own words: too busy, no price, looked like a scam, not for me."],
      ["What breaks the platform’s limits", "Free checks of length, picture size, hashtags and claims that often get ads refused."],
      ["Whether the page keeps the promise", "How many of those who clicked stayed, and what they had expected to see."],
    ] },
    limit: { title: "We can’t forecast your click-through rate", text: "Real feeds know things about people that a test doesn’t. Use climbOS to drop the weak versions and fix the unclear ones, then let a live split test pick between the good ones." },
    asked: [
      ["Do I need to connect my ad account?", "No. Paste the text and add the picture or video."],
      ["Does it look like a real social app?", "It looks and works like one, without any app’s name or logo. The other posts are made up."],
      ["Can people hear the video?", "climbOS writes out what is said. Viewers who turn the sound on get those words, and the rest see the pictures and your captions."],
    ],
    guide: "/guides/how-to-test-ad-copy", next: ["/for/marketing-teams", "/test/emails", "/test/listings-and-ai-answers"],
  },
  {
    path: "/test/documents", scene: "deck", h1: "Know where they stop reading your deck",
    lede: "Add a PDF, PowerPoint or Word file. The kind of person it’s written for reads it page by page, and tells you what convinced them and where they gave up.",
    story: [
      { title: "The right reader opens it", text: "An investor flips through a deck. A buyer and their finance lead read the proposal. A journalist finds the press release in a full inbox, and a job seeker meets your job post among others." },
      { title: "They read at their own pace", text: "Some start with the price page. Some read every footnote. They go back, zoom in, skip ahead or put it down, and every page records who reached it." },
      { title: "They say what they’d do next", text: "Would they take the meeting, ask a question, apply, or forget about it? Their answer comes with the page that decided it." },
    ],
    kinds: { title: "What people can read", list: [
      ["Pitch decks", "Flipped through slide by slide, up to 30 of them."],
      ["Proposals", "Read by the different people who have a say in the decision."],
      ["One-pagers", "Skimmed for half a minute, the way most are."],
      ["Press releases", "Found, or missed, in a journalist’s inbox."],
      ["Job posts", "Met by job seekers among other jobs."],
      ["Any other page", "Paste a text, or add a PDF or picture."],
    ] },
    learn: { title: "What you find out", lede: "Every comment points to a page, so you know which one to open.", list: [
      ["Where attention runs out", "How many readers reached each page, and which one they went back to."],
      ["What they remembered", "Readers repeat your main point in their own words, a good test of whether there is one."],
      ["What they didn’t believe", "Claims without a source, numbers that don’t add up, small print that worries them."],
      ["What’s hard to read", "Tiny text, thin contrast, crowded pages and long sentences, checked without AI."],
    ] },
    limit: { title: "Don’t upload what you may not share", text: "The document goes to climbOS and to Anthropic, because its AI, Claude, plays the readers. Leave out other people’s private details and anything under a confidentiality agreement. You can delete a test and its files at any time." },
    asked: [
      ["Which files can I add?", "PDF, PowerPoint (.pptx) and Word (.docx) files, pictures, and pasted text."],
      ["Who can see my document?", "Your team. A report is private until someone on your team makes a link, and they can turn the link off again."],
      ["Does it rewrite my document?", "No. It tells you what to change and why. The writing stays yours."],
    ],
    next: ["/test/jobs-and-career", "/for/agencies", "/test/emails"],
  },
  {
    path: "/test/listings-and-ai-answers", scene: "app-listing", h1: "See who gets picked, and whether it’s you",
    lede: "In an app store, on a video site or in an AI assistant’s answer, people choose from a short list. Test what they pick, and what they say about yours.",
    story: [
      { title: "They look for something", text: "Each person types a search or asks a question that fits their own situation. You decide who they are. They decide what to ask." },
      { title: "Yours is one of several", text: "Your app or video sits among made-up neighbors. In an AI answer, you’re named among real competitors, or left out." },
      { title: "They choose, and say why", text: "They tap an app, press play or go with the assistant’s advice. The ones who chose something else tell you what it had." },
    ],
    kinds: { title: "Three lists to be picked from", list: [
      ["App listings", "Icon, name, subtitle, screenshots and price. Paste the store page’s address to fill it in."],
      ["Video titles and thumbnails", "One title and picture on a screen of videos, then the first seconds of the clip."],
      ["AI answers", "Each buyer asks Claude a question of their own, with web search on. Your brand is never part of the question."],
      ["Support replies and brand voice", "Customers read your reply to a question like theirs, or say which of your texts sounds unlike the rest."],
    ] },
    second: { scene: "ai-answer", title: "What the assistant says when they ask", text: "The report counts how often you were named, who was named first and which websites the answer came from. Readers then say whether the answer was enough for them." },
    learn: { title: "What you find out", lede: "Small details decide a short list, so the report goes through them one by one.", list: [
      ["How many picked yours", "And what the others chose, with their reason."],
      ["What the icon or thumbnail says", "People describe what they think it is before they read a word."],
      ["Who AI assistants recommend", "Your brand and the competitors you list, counted over many different questions."],
      ["Where the answer came from", "The sources Claude read, so you know which pages to improve."],
    ] },
    limit: { title: "One assistant, on one day", text: "The AI answers come from Claude, and they change from day to day. Other assistants answer differently. In the store and video tests the neighbors have drawn pictures, which makes a real one stand out more than it would in life. The report says both." },
    asked: [
      ["Do you ask ChatGPT or Gemini too?", "No. The answers come from Claude with web search. We’d rather say that than guess at the others."],
      ["Can I test an app that isn’t published yet?", "Yes. Add the icon, name, subtitle and screenshots yourself."],
      ["Can I name my competitors?", "Yes, for AI answers. In app and video lists the neighbors are made up."],
    ],
    next: ["/test/ads-and-social", "/test/websites", "/people"],
  },
];
