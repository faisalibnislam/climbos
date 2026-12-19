// Draws the picture shown when climbos.app is linked: node --import tsx sample/og.ts http://localhost:3107
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";

const engine = await webkit.launch(), page = await engine.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(process.argv[2]!); await page.waitForTimeout(2500);
await page.screenshot({ path: fileURLToPath(new URL("../../web/public/site/og.png", import.meta.url)) });
await engine.close();
