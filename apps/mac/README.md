# climbOS for Mac

The local Mac app that replaces the web app (docs/Plan.md section 10). Internal use only.

- **Shell:** Tauri 2 (`src-tauri/`). Starts the engine, passes messages between the UI and the engine over the engine's stdin and stdout (no local port), and on quit stops the engine's whole process group.
- **Engine:** one Node process (`src/engine/`, bundled with esbuild to `dist-engine/main.mjs`). Owns the SQLite workspace database (`node:sqlite`), the sync state behind the sync indicator, and helper processes (each in its own process group; leftovers from a crash are stopped on next launch).
- **UI:** React + Vite + Tailwind (`src/ui/`), using the web app's design tokens for now.

Data lives in `~/Library/Application Support/app.climbos.climbOS/` (override with `CLIMBOS_DATA_DIR`).

```bash
pnpm --filter @climbos/mac dev        # run the app (rebuilds the engine, serves the UI on 1420)
pnpm --filter @climbos/mac build      # release build (signing, Sparkle and a bundled Node still to do)
npx vitest run apps/mac               # engine and UI tests
```

Not done yet: bundling Node inside the app (release builds use Homebrew Node or `CLIMBOS_NODE`), Sparkle updates, Developer ID signing and notarization, the sync service on Cloudflare, and every ported area.
