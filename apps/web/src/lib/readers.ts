// Who reads each type of test until the person chooses others, and why.
import type { SubjectType } from "@climbos/engine";

const EVERYONE = "built-in";
const HIRE = { set: "hiring", why: "Because they decide who is asked to talk." }, CLOSE = (what: string) => ({ set: EVERYONE, why: `Because they stand in for the people close to you who ${what}.` });
const FIT: Partial<Record<SubjectType, { set: string; why: string }>> = {
  coldEmail: { set: "us-small-business", why: "Because they get emails with offers like this one." },
  sequence: { set: "us-professionals", why: "Because a series of emails mostly goes to people at work." },
  deck: { set: "us-professionals", why: "Because they are the ones who sit through slides and decide." },
  proposal: { set: "us-small-business", why: "Because they decide what their business buys." },
  onePager: { set: "us-professionals", why: "Because it is mostly handed to people at work." },
  pressRelease: { set: "journalists", why: "Because they decide whether it becomes a story." },
  jobPost: { set: "job-seekers", why: "Because they are looking for a job right now." },
  application: HIRE, cv: HIRE, portfolio: HIRE, message: CLOSE("get it"), speech: CLOSE("hear it"), invitation: CLOSE("are invited"),
  fundraiser: { set: EVERYONE, why: "Because all kinds of people are asked to give." },
};
const REST: Partial<Record<SubjectType, string>> = {
  website: "Because most websites are visited by all kinds of people.", searchAd: "Because all kinds of people search.", aiAnswer: "Because all kinds of people ask an AI assistant.",
  support: "Because all kinds of customers ask for help.", appListing: "Because all kinds of people look for apps.",
};
/** The usual group for a type, and one line on why. */
export const usualReaders = (type: SubjectType): { set: string; why: string } => FIT[type] ?? { set: EVERYONE, why: REST[type] ?? "Because most things like this are seen by all kinds of people." };
