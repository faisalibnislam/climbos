// The free checks of listings, videos, pieces, support replies, sequences, product emails and translated pages. Empty until Task 3.
import type { Check, Subject } from "./types.ts";

type Mail = { subject: string; text: string; links: string[] };
export const listingChecks: (subject: Subject, sizes: ([number, number] | null)[]) => Check[] = () => [];
export const videoChecks: (subject: Subject, o: { thumb: [number, number] | null; seconds: number | null }) => Check[] = () => [];
export const voiceChecks: (subject: Subject) => Check[] = () => [];
export const supportChecks: (subject: Subject) => Check[] = () => [];
export const seriesChecks: (emails: Mail[], gaps: number[]) => Check[] = () => [];
export const productChecks: (email: Mail, moment: string) => Check[] = () => [];
export const translatedChecks: (t: { language: string; from?: string }, pages: { url: string; text: string; lang: string | null }[]) => Check[] = () => [];
