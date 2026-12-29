// A shared link as a program gets it.
import "server-only";
import { site } from "./cloud";

type Shared = { share: string | null; host: string | null; access?: { password: boolean; last: { day: string; zone: string; over: boolean } | null; download: boolean } };
/** It says that there is a password, never what it is: climbOS doesn't know it either. */
export const linkSaid = (s: Shared) => ({ url: s.host ? `https://${s.host}/${s.share}` : `${site()}/r/${s.share}`, password: s.access?.password ?? false, last_day: s.access?.last ? { date: s.access.last.day, time_zone: s.access.last.zone } : null, downloads: s.access?.download ?? false });
