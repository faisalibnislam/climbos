// The desk tools: small tools that each answer one thing and share one table, one runner and one page. Without anything else of the engine, since the backend and every page read it.
// None of them reads a visitor test, and no visitor test reads them.

export type WorkTool = "voice" | "copy" | "search";
/** What Spending calls their requests. "search" was taken there by searches of the team's own reports. */
export type WorkAct = "voice" | "copy" | "searchCheck";
export type DeskTool = { id: WorkTool; title: string; /** Where its pages are. */ home: string; act: WorkAct; /** Off, no page, program or list shows the tool. Turned on once its desk, its pages and its tests are there. */ ready: boolean };
export const DESK: readonly DeskTool[] = [
  { id: "voice", title: "Customer voice", home: "/app/voice", act: "voice", ready: true },
  { id: "copy", title: "Copy desk", home: "/app/copy", act: "copy", ready: false },
  { id: "search", title: "Search check", home: "/app/search-check", act: "searchCheck", ready: false },
];
export const deskOf = (id: WorkTool): DeskTool => DESK.find((d) => d.id === id)!;
/** The desk tool of this name that is there to be used, or undefined. */
export const readyDesk = (id: unknown): DeskTool | undefined => DESK.find((d) => d.id === id && d.ready);
