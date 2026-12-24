// What the test runner runs inside a page. Only the runner needs it, so no page of climbOS's own should load it.
import list from "../shared/scripts.json" with { type: "json" };
export const scripts = list;
