import { DECK, type Device, type Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { sheetsScene } from "./sheet.ts";

// A drawn slide fits the window whole, as it does in a deck viewer. One taller than it is wide is read by scrolling.
// The words-only card is a slide's shape at least, and grows with its words so none is cut off.
const CSS = `body:has(.sheet){background:#eceef1}
main:not(.done,.list){padding:0}
.flat{max-height:calc(100vh - 49px);width:auto}
.sheet:not(:has(>.drawn)){max-width:960px;min-height:min(540px,50vw);margin:20px auto;padding:36px 44px;border:1px solid #dcdfe4;border-radius:8px;background:#fff;overflow:clip}
.sheet:not(:has(>.drawn)) img{max-height:60vh}
.sheet:has(>.drawn)>.note{margin:12px}
`;
const PHONE = ".sheet:not(:has(>.drawn)){margin:12px;padding:20px 18px}\n";

/** A deck, one slide to a page, with a slide list and an end. */
export const slidesScene = (subject: Subject, files: SceneFile[], device: Device, say?: (text: string) => string): Scene => sheetsScene(subject, files, {
  noun: "slide", thing: "deck", at: (n) => (n === 1 ? DECK.first : `${DECK.slide}${n}`), list: DECK.all, listName: "All slides", previous: "Previous", next: "Next",
  end: { path: DECK.end, says: "End of the deck", back: "Back to the first slide" }, phone: device === "phone", beside: false, css: device === "phone" ? CSS + PHONE : CSS,
}, undefined, say);
