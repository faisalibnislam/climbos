// Takes the home page's pictures of the app from a local climbOS that holds the example report.
//   SESSION=<token> node --import tsx sample/pictures.ts http://localhost:3107/app/tests/<id>
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import sharp from "sharp";

const address = process.argv[2]!, out = fileURLToPath(new URL("../../web/public/site/", import.meta.url));
const engine = await webkit.launch(), context = await engine.newContext({ viewport: { width: 1240, height: 860 }, deviceScaleFactor: 2, colorScheme: "light" });
await context.addCookies([{ name: process.env.COOKIE ?? "climbos", value: process.env.SESSION!, url: new URL(address).origin }]);
const page = await context.newPage();
await page.goto(address); await page.getByText("What happened").waitFor();
const take = async (name: string) => { await page.waitForTimeout(700); const png = await page.screenshot({ clip: { x: 241, y: 9, width: 985, height: 842 } }); await sharp(png).webp({ quality: 84 }).toFile(`${out}${name}.webp`); };
await take("report");
for (const tab of ["Findings"]) { await page.getByText(tab, { exact: true }).first().click(); await take(tab.toLowerCase()); }
await engine.close();
