// Whether the browser on this machine can unpack a PowerPoint or Word file. Run it on the runner's own machine after a deploy, as the README says.
// It says "office: 3 parts" and exits 0, or "office: FAILED" with the reason and exits 1.
import { tinyOffice } from "./office.ts";

try {
  console.log(`office: ${await tinyOffice()} parts`);
} catch (e) {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  console.log(`office: FAILED. ${cause instanceof Error ? cause.message : String(cause)} Until this passes, every test of a PowerPoint or Word file stops on this machine.`);
  process.exitCode = 1;
}
