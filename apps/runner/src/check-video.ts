// Whether the browser on this machine can read video. Run it on the runner's own machine after a deploy, as the README says.
// It says "video: 2 frames" and exits 0, or "video: FAILED" with the reason and exits 1.
// It also says whether WebKit here has the two things the guard's last line of defence needs: "guard: navigation yes, sourceElement yes". A no doesn't fail the check.
import { webkit } from "playwright";
import { tinyFrames, UNREAD_VIDEO } from "./video.ts";

try {
  console.log(`video: ${await tinyFrames()} frames`);
} catch (e) {
  const why = e instanceof Error && e.message !== UNREAD_VIDEO ? e.message : "The line above says why.";
  console.log(`video: FAILED. ${why} Until this passes, every test of a video stops on this machine.`);
  process.exitCode = 1;
}

try {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage(), has = await page.evaluate<[boolean, boolean]>("[!!window.navigation, typeof NavigateEvent === 'function' && 'sourceElement' in NavigateEvent.prototype]");
    console.log(`guard: navigation ${has[0] ? "yes" : "no"}, sourceElement ${has[1] ? "yes" : "no"} (WebKit ${browser.version()}, ${process.platform})`);
  } finally { await browser.close(); }
} catch (e) { console.log(`guard: couldn’t be checked. ${e instanceof Error ? e.message : e}`); }
