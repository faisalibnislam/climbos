// What automations adds to the parts everything shares: public addresses, timed jobs and what goes when a team is deleted.
import type { Plug } from "./shared";

export const automationsPlug: Plug = { doors: () => {}, clocks: () => {}, erase: [] };
