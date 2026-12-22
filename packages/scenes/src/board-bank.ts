import { BOARD_OTHERS, type JobAd, type OtherJob } from "@climbos/engine";

/** The other posts written for a test, without those that break a rule. Null when too few are left. None are read yet. */
export const fitBoard = (_raw: unknown, _job: JobAd, _own: { company: string; host: string }): OtherJob[] | null => null;
/** Built-in posts from made-up companies, for any search. None yet. */
export const bankBoard = (_job: JobAd, _seed: string, _n = BOARD_OTHERS): OtherJob[] => [];
