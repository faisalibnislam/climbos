import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.daily("drop stale sign-ins", { hourUTC: 4, minuteUTC: 0 }, internal.people.cleanup);
export default crons;
