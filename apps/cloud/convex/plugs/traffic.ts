// What traffic adds to the parts everything shares: public addresses, timed jobs and what goes when a team is deleted.
import type { Plug } from "./shared";

export const trafficPlug: Plug = { doors: () => {}, clocks: () => {}, erase: [] };
