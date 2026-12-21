// Whether the browser on this machine can read video. Run it on the runner's own machine after a deploy, as the README says.
// It says "video: 2 frames" and exits 0, or "video: FAILED" with the reason and exits 1.
import { tinyFrames, UNREAD_VIDEO } from "./video.ts";

try {
  console.log(`video: ${await tinyFrames()} frames`);
} catch (e) {
  const why = e instanceof Error && e.message !== UNREAD_VIDEO ? e.message : "The line above says why.";
  console.log(`video: FAILED. ${why} Until this passes, every test of a video stops on this machine.`);
  process.exitCode = 1;
}
