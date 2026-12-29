// What each type of test is called in the app, its icon and one line about it. Free of React, so the server uses the same words.
import type { SubjectType } from "@climbos/engine";
import type { IconName } from "@/ui/icons";
import { DOC_SHOWS, DOC_TITLES } from "./doc-words";

type Look = { title: string; note: string; icon: IconName; /** The note under its name in the picker, short enough for one line. */ short?: string; /** What its scene can show, for refusals. */ shows?: string };
const LOOKS: Partial<Record<SubjectType, Look>> = {
  website: { title: "Website", note: "Visitors explore your website", short: "Visitors explore it", icon: "globe" },
  page: { title: "Page", note: "Readers read pasted text, a PDF or a picture", short: "Text, PDF or picture", icon: "file-lines", shows: "PDFs, pictures and pasted text" },
  newsletter: { title: "Newsletter", note: "Readers find it in their inbox", short: "Found in an inbox", icon: "newspaper", shows: ".eml or .html files, or pasted text" },
  coldEmail: { title: "Cold email", note: "The people you target find it in a busy work inbox", short: "In a work inbox", icon: "paper-plane", shows: ".eml or .html files, or pasted text" },
  searchAd: { title: "Search ad", note: "Searchers meet it on a results page among other ads", short: "On a results page", icon: "rectangle-ad" },
  socialAd: { title: "Social ad", note: "Viewers meet it in a feed between other posts", short: "In a feed", icon: "bullhorn", shows: "pictures, or one MP4 or MOV video" },
  socialPost: { title: "Social post", note: "Viewers scroll past it, stop, like, comment or share", short: "Met while scrolling", icon: "hashtag", shows: "pictures, or one MP4 or MOV video" },
  banner: { title: "Banners", note: "Readers meet them in the ad places of an article", short: "Beside an article", icon: "image", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  profile: { title: "Profile", note: "Visitors decide whether to follow", short: "Would they follow?", icon: "circle-user", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  prototype: { title: "Prototype", note: "Visitors click through a design before it is built", short: "A design to click", icon: "pen-ruler", shows: "pictures or a PDF of the screens" },
  deck: { title: DOC_TITLES.deck, note: "Readers flip through your slides", short: "Flipped through", icon: "presentation-screen", shows: DOC_SHOWS.deck },
  proposal: { title: DOC_TITLES.proposal, note: "People with a say in the decision read it", short: "Read for a decision", icon: "file-signature", shows: DOC_SHOWS.proposal },
  onePager: { title: DOC_TITLES.onePager, note: "Readers skim it for half a minute", short: "Skimmed quickly", icon: "file", shows: DOC_SHOWS.onePager },
  pressRelease: { title: "Press release", note: "Journalists find it in their inbox", short: "Sent to journalists", icon: "tower-broadcast", shows: ".eml or .html files, or pasted text" },
  jobPost: { title: "Job post", note: "Job seekers meet it among other posts", short: "On a job site", icon: "briefcase" },
  sequence: { title: "Email sequence", note: "Readers get the emails over several days", short: "Over several days", icon: "envelopes-bulk", shows: ".eml or .html files" },
  productEmail: { title: "Product email", note: "It arrives at the moment it would", short: "Welcome or receipt", icon: "envelope-circle-check", shows: ".eml or .html files, or pasted text" },
  appListing: { title: "App listing", note: "Shoppers meet it among other apps", short: "Among other apps", icon: "mobile-screen", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  youtube: { title: "Video title and thumbnail", note: "Viewers pick from a screen of videos", short: "On a video screen", icon: "circle-play", shows: "one picture and one MP4 or MOV video" },
  aiAnswer: { title: "AI answer", note: "What an AI assistant says when buyers ask", short: "When buyers ask it", icon: "message-bot" },
  brandVoice: { title: "Brand voice", note: "Customers read several pieces for a change of voice", short: "Pieces side by side", icon: "feather" },
  story: { title: "Story", note: "Readers go chapter by chapter for as long as they want to", short: "Novel, short story", icon: "book-open" },
  script: { title: "Script", note: "Viewers get it scene by scene and stop where it would have lost them", short: "Film, TV or stage", icon: "clapperboard" },
  videoScript: { title: "Video script", note: "Viewers hear it part by part, starting with the opening", short: "Video, podcast, ad", icon: "microphone-lines" },
  article: { title: "Article", note: "Readers meet the headline, then read on or leave", short: "Article, essay, post", icon: "memo" },
  video: { title: "Video", note: "Viewers pick it, or it starts by itself, and leave when they would", short: "YouTube, shorts", icon: "film" },
  song: { title: "Song", note: "Listeners meet it in a playlist, and skip it when they would", short: "Songs, beats", icon: "music" },
  spoken: { title: "Podcast or audiobook", note: "Listeners put on an episode or a chapter, and switch it off when they would", short: "Episode or chapter", icon: "headphones" },
  audioAd: { title: "Audio ad", note: "It plays between two songs, and listeners say whose ad it was", short: "Jingles, voices", icon: "radio" },
  look: { title: "Quick look", note: "Viewers get a logo, a name, a slogan, a poster or a first screen for a moment, and say what is left of it", short: "Logo, name, poster", icon: "eye" },
  idea: { title: "Idea or pricing", note: "People tell about their own life, then hear the idea, and name what they would pay", short: "Ideas, plans", icon: "lightbulb" },
  shelf: { title: "Shelf", note: "Shoppers meet a package, a listing or a local business among rivals, and choose one or none", short: "Among its rivals", icon: "basket-shopping" },
  application: { title: "Job application", note: "People who hire find it in a busy work inbox", short: "In a recruiter’s inbox", icon: "inbox", shows: ".eml or .html files, or pasted text" },
  cv: { title: DOC_TITLES.cv, note: "People who hire read it in a pile of applications", short: "In a pile of others", icon: "user", shows: DOC_SHOWS.cv },
  portfolio: { title: "Portfolio", note: "People who hire visit it on the web", short: "Visited by recruiters", icon: "laptop" },
  message: { title: "Important message", note: "People get it on their phone or by email, and say what they understood", short: "On a phone or by email", icon: "message", shows: ".eml or .html files, or pasted text" },
  speech: { title: "Speech", note: "Listeners hear it once, in order", short: "Heard once, in order", icon: "quote-left" },
  fundraiser: { title: "Fundraiser", note: "People decide whether they would give", short: "Would they give?", icon: "circle-dollar", shows: "PDFs, pictures and pasted text" },
  invitation: { title: "Invitation", note: "People get it by email or as a card", short: "An email or a card", icon: "calendar-clock", shows: "one .eml or .html file, a PDF, pictures or pasted text" },
  support: { title: "Support replies", note: "The customer who asked reads the reply", short: "Read by customers", icon: "headset" },
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const typeLook = (type: SubjectType): Look => LOOKS[type] ?? { title: capital(type), note: "", icon: "file-lines" };
