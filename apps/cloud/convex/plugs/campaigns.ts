// What campaigns adds to the parts everything shares: public addresses, timed jobs and what goes when a team is deleted.
import type { Plug } from "./shared";

export const campaignsPlug: Plug = { doors: () => {}, clocks: () => {}, erase: [] };
