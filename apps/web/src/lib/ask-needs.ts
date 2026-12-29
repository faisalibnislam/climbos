// What a person has to give for each type of audit, in words a form or an AI chat can pass on. Used by the options that other websites read.
import type { SubjectType } from "@climbos/engine";

export const NEEDS: Partial<Record<SubjectType, string>> = {
  website: "The website's address in url. Nothing else.",
  page: "subject.title (what it is) and subject.text (the text), or subject.link to a PDF, picture or text file.",
  newsletter: "subject.title (the subject line), subject.fields.fromAddress, and subject.text (the email) or subject.link to its web version.",
  coldEmail: "subject.title (the subject line), subject.fields.fromAddress and subject.text (the email).",
  productEmail: "subject.title (the subject line), subject.fields.fromAddress, subject.fields.moment (welcome, reset, receipt, trial, shipped or other) and subject.text (the email).",
  pressRelease: "subject.title (the subject line), subject.fields.fromAddress and subject.text (the release).",
  searchAd: "subject.title (what people search for) and subject.fields: headlines (3 to 15, one per line), descriptions (2 to 4, one per line) and finalUrl.",
  socialPost: "subject.title (what to call it), subject.text (the post) and subject.fields.feed (photo, work, short or video).",
  profile: "subject.title (the name it shows), subject.text (its description) and subject.fields.style (photo, work or short).",
  prototype: "subject.title (what to call it) and subject.link, a share link anyone can open.",
  proposal: "subject.title (what to call it) and subject.text (the proposal).",
  onePager: "subject.title (what to call it) and subject.text (the document).",
  jobPost: "subject.title (the job's title), subject.fields.company and subject.text (the post).",
  aiAnswer: "subject.title (the brand's name) and subject.fields.category (what buyers ask about, as they would say it).",
  brandVoice: "subject.fields.company and subject.text with two pieces or more, each after a line such as === Home page ===.",
};
/** The same for a website that can send files: what a file does for a type that also goes without one, and the types that need one. Only offered to who says that it can. */
export const FILE_NEEDS: Partial<Record<SubjectType, string>> = {
  page: "Or, in place of the text, subject.files with a PDF or up to 10 pictures.",
  newsletter: "Or subject.files with the email as one .eml or .html file. An .eml has its own subject line and sender.",
  coldEmail: "Or subject.files with the email as one .eml or .html file. An .eml has its own subject line and sender.",
  productEmail: "Or, in place of the text, subject.files with the email as one .eml or .html file. An .eml has its own subject line and sender.",
  pressRelease: "Or subject.files with the release as one .eml or .html file. An .eml has its own subject line and sender.",
  socialPost: "It can have up to 10 pictures in subject.files.",
  profile: "It can have up to 10 pictures in subject.files.",
  prototype: "Or, in place of the link, subject.files with its screens, as pictures or one PDF.",
  proposal: "Or, in place of the text, subject.files with one PDF or Word file.",
  onePager: "Or, in place of the text, subject.files with one PDF, Word file or picture.",
  deck: "subject.title (what to call it) and subject.files with one PDF or PowerPoint file.",
  sequence: "subject.files with 3 to 7 emails as .eml or .html files, in the order they are sent, and subject.fields.fromAddress. For .html files also subject.fields.subjects, one subject line for each email.",
  socialAd: "subject.title (what to call it), subject.files with 1 to 10 pictures, subject.text (the ad) and subject.fields: feed (photo, work, short or video), name (who it is from) and finalUrl.",
  banner: "subject.title (what to call it), subject.files with 1 to 6 pictures and subject.fields.finalUrl.",
  appListing: "subject.title (the app's name), subject.text (its description) and subject.files with the icon first, then 1 to 8 screenshots.",
};
/** Every type an audit can be asked for, those that need a file last. */
export const ASKABLE = [...new Set([...Object.keys(NEEDS), ...Object.keys(FILE_NEEDS)])] as SubjectType[];
