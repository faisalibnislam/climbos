// Home, search and the parts that join everything. What the web server may call.
import { internal as i } from "../convex/_generated/api";

export const home = {
  "home.get": ["query", i.home.get], "home.refresh": ["action", i.home.refresh], "home.hideSetup": ["mutation", i.home.hideSetup], "home.jobs": ["query", i.home.jobs], "home.search": ["query", i.home.search], "approvals.list": ["query", i.approvals.list],
} as const;
