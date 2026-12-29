// What the pages about videos, sound, writing, ideas, competitors, jobs and everyday life say. The facts come from docs/superpowers/specs/2026-12-27-media-writing-ideas-design.md, for the last two from 2026-12-29-tools-types-safety-design.md, and from the engine's own words.
import type { Path } from "../pages";
import { MESSAGE, type SampleId } from "./samples";

export type Made = {
  path: Path; h1: string; lede: string; /** Under the picture: what in it is made up. */ madeUp: string;
  story: { title: string; text: string }[];
  kinds: { title: string; list: [string, string][] };
  /** Parts of the report on the work in the picture, each drawn by the code that draws every report. */
  shown: SampleId[]; report: { title: string; text: string };
  learn: [string, string][];
  limit: { title: string; text: string };
  /** What the table of credits is about, and what makes a test take more. */ takes: string;
  asked: [string, string][]; next: Path[];
};
const SAID = "In your tests, Claude plays these people.";
export const MADE: Made[] = [
  {
    path: "/test/videos", h1: "See where viewers stop watching",
    lede: "Simulated viewers go through your video a few seconds at a time, say what they think, and leave when they would. You see who was still there at each moment.",
    madeUp: `We made up this film for Larkmoor Tea, a shop that doesn’t exist, drew its pictures and wrote what the six viewers say. ${SAID}`,
    story: [
      { title: "It has to be picked first", text: "A YouTube video stands among other videos with only its title and thumbnail. You learn how many would have picked yours, and then everyone watches it. A short or an ad simply starts." },
      { title: "They watch in short parts", text: "The first seconds get parts of their own, because many people leave there. At every part a viewer says how they feel and whether they’d go on. Half of the viewers of a short have their sound off." },
      { title: "They leave, or they stay", text: "The report puts their words beside the second they left. Whoever stays says what the video was about, and whether they’d like it, share it or subscribe." },
    ],
    kinds: { title: "What you can add", list: [
      ["YouTube videos", "Upload the file, or paste the address of a public video. The title and thumbnail are tested too."],
      ["Shorts", "Upright videos that start by themselves in a feed. Viewers swipe on when they’ve had enough."],
      ["Ads, explainers and other films", "Anything of up to 60 minutes that somebody would put in front of people."],
      ["A script, before you film", "Paste it, and viewers take it part by part. You’ll find it under Books, scripts and articles."],
    ] },
    shown: ["film"], report: { title: "What the report says about this one", text: "Three of six viewers saw the end. Five seconds of logo cost two of them, and the story about a grandmother cost another." },
    learn: [
      ["Where they leave", "The part each person left at, what was on the screen, and what they said."],
      ["What pulls them along", "How much they wanted to go on and how they felt, on the same line as the pictures."],
      ["What to change first", "Each problem with a fix, such as a shorter opening or a caption that’s missing."],
      ["Which cut is better", "Up to three versions with the same people. When they’re close, the report says so."],
    ],
    limit: { title: "They don’t see it run", text: "Viewers get still pictures from your video and a written description of what moves and what is heard. That’s enough to notice a slow start or a story that loses its thread. They can’t judge the sound quality, the acting or whether a joke lands. The report doesn’t predict views, watch time or subscribers either." },
    takes: "Longer videos have more parts, so they take more. Describing the video is part of the estimate.",
    asked: [
      ["Which videos can I test?", "Your own, or ones you have permission to test, of up to 60 minutes. Upload the file or paste the address of a public YouTube video. A file gives a better test, because viewers also get pictures from it. climbOS doesn’t download videos from links."],
      ["Where does my video go?", "The original stays on your computer. Your browser makes a small copy and some still pictures, and those are sent. An outside AI service watches the copy once and describes it in words. Our copies are deleted 30 days after the test, or as soon as you press Delete files. The privacy policy names the service."],
      ["Can I trust what they say about the first seconds?", "Treat it as a good first opinion. A simulated viewer notices that nothing happens for five seconds, or that the title promised something else. How long real people stay depends on the feed, the hour and their mood, so check the real numbers after you publish."],
      ["Can I test a video that isn’t mine?", "Only with permission. Before the first upload you confirm that you may test the work."],
    ],
    next: ["/test/writing", "/test/ads-and-social", "/test/listings-and-ai-answers"],
  },
  {
    path: "/test/music-and-audio", h1: "Find the moment they’d press skip",
    lede: "Your song comes on in a playlist, your episode in a list, your ad between two songs. Simulated listeners stay for as long as they want to, and say what made them go.",
    madeUp: `We made up The Umberfields and their song, and wrote what the six listeners say. ${SAID}`,
    story: [
      { title: "It comes on among others", text: "Listeners first see your title and cover beside made-up ones and say which they’d play. Then everyone hears about yours. An audio ad comes without warning, between two songs." },
      { title: "They take it part by part", text: "The opening is cut into short parts and the rest into longer ones. At each part a listener says what they notice and how much they want to go on." },
      { title: "Then they say what stayed", text: "Would they save the song, or follow the show? After an ad, the first question is whose ad it was. The report counts who still knew." },
    ],
    kinds: { title: "What you can add", list: [
      ["Songs and instrumentals", "With or without singing. You say what kind of playlist it’s for."],
      ["Podcast episodes", "Whether the first minute explains what’s coming, and where people switch off."],
      ["Audiobooks", "One chapter at a time, of up to 60 minutes."],
      ["Jingles, voice-overs and audio ads", "Type whose ad it is. Listeners aren’t told until they’ve answered."],
    ] },
    shown: ["song"], report: { title: "What the report says about this one", text: "The singing starts after half a minute, and two of six listeners were gone by then. The pale band is loudness, measured from the recording." },
    learn: [
      ["Where they skip", "The time, what was playing and what the listener said."],
      ["What they like", "The voice coming in, the second chorus, a line that made them listen."],
      ["Whose ad it was", "How many still had the brand, and which other names came up."],
      ["Who it’s for", "Which listeners liked it most and least. Small groups are marked as small."],
    ],
    limit: { title: "They read about the sound. They don’t hear it.", text: "climbOS has your recording described: the words, the instruments, the mood and what changes. It measures loudness and tempo as well. The listeners read all that. So a report can say that the singing starts late. It says nothing about the mix, the mastering or how beautiful a voice is, and it can’t tell you whether a song will be a hit." },
    takes: "Listening to the recording is part of the estimate. A long episode has more parts than a song, so it takes more.",
    asked: [
      ["How can AI judge a song it can’t hear?", "It can’t judge the sound, and the report says so. It can follow the song: when the singing starts, what the words are about, where nothing new happens. If you want to know whether it’s moving, play it to people."],
      ["Is my unreleased track safe?", "The original stays on your computer, and only a small copy is sent. An outside AI service listens to it once and describes it, and our copy is deleted 30 days after the test or when you press Delete files. The report keeps short quotes. The privacy policy names the service."],
      ["How long can a recording be?", "Up to 60 minutes. Test a longer podcast in pieces, and an audiobook by the chapter."],
      ["Can I compare two mixes?", "Two mixes of the same song will look the same to these listeners. Two arrangements won’t. You can compare up to three versions with the same people."],
    ],
    next: ["/test/videos", "/test/ads-and-social", "/people"],
  },
  {
    path: "/test/writing", h1: "Find the page where they put it down",
    lede: "Simulated readers take your novel chapter by chapter, your script scene by scene and your article a few paragraphs at a time. They read on for as long as they want to, and tell you why they stopped.",
    madeUp: `Nobody has written “Nine Winters at Ostrey Light”. We made up the novel, the books beside it and what the six readers say. ${SAID}`,
    story: [
      { title: "They see the cover first", text: "Your title and cover stand among made-up ones, and each reader says which they’d pick up. Then everybody reads yours, whatever they picked." },
      { title: "They never know what’s coming", text: "Readers get one part at a time and go on from their own notes. They don’t know the next chapter, and they don’t hear what the others thought." },
      { title: "They stop, or they finish", text: "Some give up on page one and some reach the last line. The report shows both on one line, with the chapter, the reason and a sentence of yours where it helps." },
    ],
    kinds: { title: "What people can read", list: [
      ["Novels and short stories", "Up to 150,000 words. Very short chapters are read together."],
      ["Children’s stories", "Read by adults who read to a child. climbOS has no child readers."],
      ["Film, TV and stage scripts", "Scene by scene, with the scenes that drag marked."],
      ["Video, podcast and ad scripts", "Whether the opening holds, and which lines sound odd out loud."],
      ["Articles, essays and posts", "Who gets past the headline, who finishes, and what they didn’t believe."],
    ] },
    shown: ["novel"], report: { title: "What the report says about this one", text: "Two readers put the book down in chapter 4, where the story stops to explain a lamp. Two reached the last page." },
    learn: [
      ["Where they put it down", "The chapter or scene, who stopped there and what they were thinking."],
      ["What they’d read again", "The people, places and lines that readers brought up without being asked."],
      ["Who they mixed up", "Names and turns that readers couldn’t place when they came back."],
      ["What’s left over in the text", "Free checks for very long sentences, paragraphs that all begin alike and places you never finished. No AI."],
    ],
    limit: { title: "It isn’t an editor, or a crowd", text: "One AI plays every reader, so they agree with each other more than real readers do. They’re good at noticing that a chapter drags or that a name means nothing to them any more. They can’t tell you whether the book is good, whether a publisher will want it or how many people will buy it." },
    takes: "The estimate follows the length of the text and how far readers usually get. A novel takes far more than an article.",
    asked: [
      ["Who sees my unpublished book?", "The people in your team. The text goes to climbOS and to Anthropic, whose AI plays the readers. We delete it 30 days after the test, or as soon as you press Delete files. The report keeps short quotes."],
      ["Is my text used to train AI?", "No. We don’t train AI on it, and under Anthropic’s commercial terms they don’t either."],
      ["Which files can I add?", "Word, PDF, EPUB, plain text, Markdown, Fountain and Final Draft, or pasted text. climbOS finds the chapters and scenes, and you can correct them. A scanned PDF without text doesn’t work."],
      ["Does it rewrite anything?", "No. It says where readers stopped and suggests what to try. The writing stays yours."],
    ],
    next: ["/test/videos", "/test/documents", "/test/everyday"],
  },
  {
    path: "/test/ideas-and-names", h1: "Ask before you build it, name it or price it",
    lede: "Describe an idea in a few sentences, or upload a logo, a price list or a package. Simulated people answer from their own lives, and you read what speaks for it and against it.",
    madeUp: `All four teas are made up, and so are the six shoppers’ answers. ${SAID}`,
    story: [
      { title: "For an idea: their own life first", text: "People are asked how they deal with the problem today, before they hear that you have an answer. Then they read the idea, say it back in their own words and compare it with what they do now." },
      { title: "For a name or logo: one look", text: "They get it once. Then come three things that have nothing to do with it, and then we ask what they remember. With a name, they also say how they’d pronounce it and what it means in the languages they speak." },
      { title: "For a package: a full shelf", text: "Yours stands between others, made up or uploaded by you. People say what they saw first, what they’d pick up and what they’d take. Taking nothing is a normal answer." },
    ],
    kinds: { title: "What you can ask about", list: [
      ["A business idea", "A few sentences are enough. No website, no slides."],
      ["Prices", "At what price it’s too cheap to trust, good value, getting expensive and too expensive."],
      ["A price list", "As text, a picture or a PDF. Which plan would they take, and what don’t they understand?"],
      ["Names, slogans and logos", "What people take it for, and what’s left of it a little later."],
      ["Posters and first screens", "What somebody gets from a passing look."],
      ["Packages and listings", "On a shop shelf, on a marketplace or in a list of local businesses."],
    ] },
    shown: ["shelf", "prices"], report: { title: "What the report says about these", text: "One of six shoppers saw the Larkmoor tin first, yet two took it home. Below that is a different test, of a monthly tea subscription, with the prices people named." },
    learn: [
      ["What they noticed and took", "Counted for yours and for everything beside it, with the reasons."],
      ["The range of prices", "Where half of the answers lie for each question, and the one in the middle."],
      ["What worries them", "And what is missing before they’d change from what they use now."],
      ["What a name leaves behind", "How many still had it, how they say it, and meanings you’d want to know about."],
    ],
    limit: { title: "Nobody here spends real money", text: "Simulated people don’t predict what real people pay, so read the prices as this group’s opinion. A “look” also isn’t five seconds on a clock: people simply answer without the picture in front of them. Use these tests to drop the weak names and to hear the objections. Before you print, order or build anything, ask real customers." },
    takes: "These are short tests, because people answer a few questions and don’t have to read much.",
    asked: [
      ["Do you check whether a name is still free?", "No. Look it up in trademark registers and as a web address yourself, before you fall in love with it."],
      ["Does the shelf look like a real shop?", "No. We drew our own, and it copies no real shop, marketplace or map. If you don’t upload rivals, the others are made up, and your real picture may stand out more than it would in a shop. The report says so."],
      ["Why is there no grade?", "Because people chose or answered, and nobody got stuck. How many took it says more than a letter would."],
      ["Can I compare two names or two packages?", "Yes, up to three versions with the same people. When the difference is small, the report calls it too close."],
    ],
    next: ["/test/competitors", "/test/documents", "/for/online-shops"],
  },
  {
    path: "/test/competitors", h1: "Let buyers choose between you and the others",
    lede: "You give a goal, a budget and a deadline. Simulated buyers look at your website and up to five competitors, and go with one of them or with none.",
    madeUp: `All four tea shops are made up, and we wrote what the six buyers did and said. ${SAID}`,
    story: [
      { title: "Nobody knows which one is yours", text: "Buyers start from a plain list of names and addresses. It comes in a different order for each of them, so no website gains from standing first." },
      { title: "They shop around", text: "They open the websites they like in a real browser, on a phone or a computer. They can go back to the list, compare, and look at one again. Most don’t open every one." },
      { title: "They choose, and say why", text: "One of the businesses, or none. They name the one that came second too, and what the others did better." },
    ],
    kinds: { title: "What you set up", list: [
      ["The websites", "Yours and one to five others. Give their addresses."],
      ["What they want", "Such as a present for a colleague, or an accountant for a small shop."],
      ["What they can spend, and by when", "Optional. A budget and a deadline change who wins."],
      ["Who the buyers are", "The ready-made people, or your own customers described in a sentence. Ten to start with, 25 at most."],
    ] },
    shown: ["battle"], report: { title: "What the report says about this one", text: "Quillbeck won, three to two. Its delivery price stood on the first page, and Larkmoor’s appeared in the basket." },
    learn: [
      ["Who they chose", "For each website, and for none of them. A website that couldn’t be visited is listed and doesn’t count as losing."],
      ["The reason that decided it", "In the buyers’ words, grouped, with how many had it."],
      ["What each competitor does better", "Only from buyers who had both websites open."],
      ["What to change first", "Taken from why people went elsewhere."],
    ],
    limit: { title: "It isn’t your market share", text: "These buyers have never heard of any of you. They don’t know who has been around for thirty years or who a friend recommended, and ten of them are too few for a percentage. Read the count together with the reasons, and don’t quote it in an ad." },
    takes: "Buyers visit several websites, so a battle takes more than a test of one. This is the estimate for four websites.",
    asked: [
      ["Is it all right to visit competitors’ websites?", "Buyers look at public pages, as any shopper can. climbOS keeps to each website’s robots.txt and sends one buyer at a time. Nobody fills in a form, signs up or orders, on your website or on theirs."],
      ["What if a website doesn’t let visitors in?", "Then it’s left out before the test starts, and the report names it as not visited."],
      ["Do I get a grade?", "No. A grade says how well a website works for people. A battle says whom they chose. To get a grade, test your website by itself."],
      ["Which competitors should I pick?", "The ones your customers mention, or the ones that come up when you search for what you sell. One is enough, and five is the most."],
    ],
    next: ["/test/websites", "/for/agencies", "/test/ideas-and-names"],
  },
  {
    path: "/test/jobs-and-career", h1: "Try your CV on people who hire",
    lede: "Add your CV, the email you’d send with it, or the address of your portfolio. Simulated people who hire look at it the way they would between two meetings, and say whether they’d ask you to talk.",
    madeUp: `Wren Tolland, both employers and the job don’t exist. We made them up and wrote what the six readers say. ${SAID}`,
    story: [
      { title: "They hire for your job", text: "You say which job it is. With a CV you can also paste the ad, and every reader knows it before they start. Some of them recruit for a living, and others run a restaurant, a workshop or a clinic." },
      { title: "They look at it as they do at work", text: "An application lies in a full inbox, and not everybody opens it. A CV is the next one in a pile, and gets well under a minute at first. A portfolio opens in a real browser, on a phone or a computer." },
      { title: "They say what they’d do", text: "Would they ask this person to talk? You read the reason, the part that spoke for you most, and what they looked for and couldn’t find." },
    ],
    kinds: { title: "What you can add", list: [
      ["A job application", "The email itself, as an .eml or .html file or as pasted text. The sender and the subject line are tested too."],
      ["A CV", "A PDF, a Word file or pasted text. The job ad is optional, and the result says more with it."],
      ["A portfolio", "Its web address. People open a piece or two and look for what you did yourself. Nothing they type is sent."],
      ["A job post, if you’re the one hiring", "Job seekers meet it among other jobs. You’ll find it under Documents."],
    ] },
    shown: ["cv"], report: { title: "What the report says about this one", text: "Three of six would talk to Wren now, and two of them named a number as the reason. One was looking for the hygiene certificate from the ad and gave up." },
    learn: [
      ["What they took you for", "Who you are at work, in the readers’ own words, and how much of it they believed."],
      ["Words from the ad that you don’t use", "A free check lists the words an ad in English stresses and your CV doesn’t have. Add only those that are true of you."],
      ["Where they got stuck", "The line or page they were on, what they were looking for, and what to change first."],
      ["Private details", "If the words of your CV give a date of birth, a marital status or a nationality, the report says once that most employers don’t need it. No reader judges it."],
    ],
    limit: { title: "It can’t say who gets the job", text: "Simulated recruiters are good at noticing what is missing or hard to find. They don’t know the company, and they never see who else applied, so nobody tells you that your CV is better or worse than another one. They don’t predict who is invited or hired. Read what they misunderstood, and decide yourself what to change." },
    takes: "An application is read in a few steps. People spend longer on a portfolio, and longest on a CV they go through page by page.",
    asked: [
      ["Do they judge my age or where I come from?", "They’re told to judge the work: what you have done and can do. The report may not judge or guess at your age, gender, origin, faith, family, health or photo either. If the words of your CV give such a detail, it says so once, and you decide whether it stays."],
      ["Who can see my CV?", "The people in your team on climbOS. The file goes to climbOS and to Anthropic, because its AI, Claude, plays the readers. A report is private until someone on your team makes a link, and you can delete a test and its files at any time."],
      ["Does it write my CV for me?", "No. It says what readers missed or didn’t believe, and suggests what to change. The writing stays yours, and so does keeping it true."],
      ["Can I use it to sort people who applied to me?", "No, it isn’t made for that. The readers are simulated and they never compare two people. Test your own CV, or one you have permission to test, such as a friend’s."],
    ],
    next: ["/test/documents", "/test/everyday", "/people"],
  },
  {
    path: "/test/everyday", h1: "Find out how it comes across before you say it",
    lede: "A toast, a difficult message, an invitation, a page that raises money. Simulated readers and listeners get it first, and tell you what they understood and how it made them feel.",
    madeUp: `Nora, Joss and Ida don’t exist. We made up the wedding, wrote the toast and wrote what the six guests think. ${SAID}`,
    story: [
      { title: "They know you", text: "Whoever gets your message or invitation knows you, some well and some only a little. You can say who it’s for, such as your brother, or a team of six, and they read it as one of them." },
      { title: "They get it the way it would come", text: "A message buzzes on a phone or arrives by email. An invitation is an email or a card. A speech is heard once, from the first word to the last. A fundraiser is a page they came across." },
      { title: "They say what it did", text: "What did it say, what does it want of them, and how did that feel? Would they come, or give something? They only say so. Nobody answers, gives money or accepts." },
    ],
    kinds: { title: "What you can try out", list: [
      ["An important message", "An apology, bad news, a request. On a phone, in a private inbox or in one at work."],
      ["A speech", "Paste it or add the file. Listeners can’t go back, so what they missed is gone, as in the room."],
      ["A fundraiser", "Its link, or its text and pictures. Do people see who needs help and what the money is for, and do they believe it?"],
      ["An invitation", "An email, or a card as text, a picture or a PDF. Do they know what it is, when, where and how to answer?"],
    ] },
    shown: ["speech", "message"], report: { title: "What the report says about two of them", text: `Three of six guests listened to the whole toast. Below it is a different test, of a message Edda wants to send to her brother and sister: “${MESSAGE}” She meant it as an offer.` },
    learn: [
      ["What they understood", "The message or the occasion in their own words, so you can hold it against what you meant."],
      ["How it made them feel", "Which words did good, and which ones hurt, annoyed or worried people."],
      ["Where a speech loses them", "The part, who drifted off, and what they were thinking. They stay in their seats, as guests do."],
      ["What isn’t there", "Free checks look for the day, the time, the place and how to answer in an invitation in English. In a fundraiser they look for who it’s for, how much is needed and what it pays for. No AI."],
    ],
    limit: { title: "They don’t know the people you’re writing to", text: "A simulated reader can tell you that a sentence can be read in two ways. It doesn’t know what happened between you and your sister last summer. Listeners read the words of a speech and hear nobody, so your voice and your timing aren’t judged. The answers don’t predict who comes, who claps or how much is given." },
    takes: "Messages, invitations and the text of a fundraiser are short. A speech takes more the longer it is.",
    asked: [
      ["Does anybody get my message?", "No. Readers see it inside a test. Nothing is sent, and nobody can answer, so you can try it as often as you like before you send the real one."],
      ["Can somebody give money during a test?", "No. They say whether they would. If you test a fundraiser by its link, climbOS stops every form and every payment before it leaves the browser."],
      ["Is it private?", "Your words go to climbOS and to Anthropic, because its AI, Claude, plays the readers. The report is for your team until someone makes a link. Leave out names and details that aren’t yours to share. You can delete a test and its files at any time."],
      ["Can I compare two versions?", "Of a speech, yes: up to three with the same people. Test anything else again after you’ve changed it, and compare the two reports."],
    ],
    next: ["/test/jobs-and-career", "/test/writing", "/test/emails"],
  },
];
