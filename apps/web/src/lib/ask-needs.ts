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
  application: "subject.title (the subject line), subject.fields.fromAddress and subject.text (the email). subject.fields.role says which job it is for.",
  cv: "subject.title (what to call it) and subject.text (the CV). subject.fields.role is the job and subject.fields.ad the job ad.",
  portfolio: "subject.link, the portfolio's address.",
  message: "subject.text (the message). By email also subject.fields.form email, subject.title (the subject line) and subject.fields.fromAddress.",
  speech: "subject.text (the speech). subject.fields.line is the occasion.",
  fundraiser: "subject.link (its address) or subject.text (its words).",
  invitation: "subject.title (the subject line), subject.fields.fromAddress and subject.text (the email), or subject.fields.form card and subject.text.",
  aiAnswer: "subject.title (the brand's name) and subject.fields.category (what buyers ask about, as they would say it).",
  brandVoice: "subject.fields.company and subject.text with two pieces or more, each after a line such as === Home page ===.",
};
