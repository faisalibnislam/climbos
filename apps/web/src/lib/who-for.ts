// Who a test's people stand for, in the words that fit what is tested: customers buy, and nobody buys a wedding speech.
import type { SubjectType } from "@climbos/engine";

type Asked = { /** The question over the box. */ question: string; example: string; /** The same in the middle of a sentence. */ said: string };
const CUSTOMERS: Asked = { question: "Who are your customers?", example: "Such as parents in Texas who order for school teams", said: "who your customers are" };
const HIRING: Asked = { question: "Who decides about the job?", example: "Such as owners of small bakeries, or recruiters at hotels", said: "who decides about the job" };
const AUDIENCE: Asked = { question: "Who is it made for?", example: "Such as adults who like slow crime stories", said: "who it is made for" };
const READING: Asked = { question: "Who will read it?", example: "Such as investors who back small food brands", said: "who will read it" };
const OF: Partial<Record<SubjectType, Asked>> = {
  application: HIRING, cv: HIRING, portfolio: HIRING,
  jobPost: { question: "Who should apply?", example: "Such as bakers who like to start early", said: "who should apply" },
  message: { question: "Who is the message for?", example: "Such as grandparents who seldom write on a phone", said: "who the message is for" },
  invitation: { question: "Who is invited?", example: "Such as old school friends and their families", said: "who is invited" },
  speech: { question: "Who will hear it?", example: "Such as wedding guests of every age", said: "who will hear it" },
  fundraiser: { question: "Who do you ask for help?", example: "Such as neighbors and parents from our school", said: "whom you ask for help" },
  pressRelease: { question: "Which journalists is it for?", example: "Such as reporters who write about food in Ireland", said: "which journalists it is for" },
  deck: READING, proposal: READING, onePager: READING,
  ...Object.fromEntries((["story", "script", "videoScript", "article", "video", "youtube", "song", "spoken"] as const).map((t) => [t, AUDIENCE])),
};
export const whoFor = (type: SubjectType): Asked => OF[type] ?? CUSTOMERS;
