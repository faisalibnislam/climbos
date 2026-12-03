// `tauri dev` runs this first: it serves the launch screen (src/ui) with Vite on port 1420. The interface is the
// desktop bundle in dist-web (pnpm web:build), served by the app on climbos://. UI changes reload on their own.
import { createServer } from "vite";

const ui = await createServer();
await ui.listen();
ui.printUrls();
