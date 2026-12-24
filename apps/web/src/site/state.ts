import "server-only";
import { unstable_cache } from "next/cache";
import { cloud } from "@/server/cloud";

/** Whether people can sign up themselves and buy credit, and whether developers may use the API, as Admin has it. The site looks again after five minutes. If the backend can't be reached it offers neither. */
export const openings = unstable_cache(async () => cloud("auth.openings", {}).catch(() => ({ signUp: false, buying: false, api: false })), ["site-openings-2"], { revalidate: 300 });
