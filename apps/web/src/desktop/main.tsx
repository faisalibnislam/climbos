// The climbOS desktop bundle (stage 4): the web app's pages, routed in the window.
import "./shims/process";
import { createBrowserHistory, createRouter, isNotFound, isRedirect, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { attachRouter, navigationStarted } from "./data/cache";
import { buildTree, createRouteTree, type DesktopLayoutModule, type DesktopPageModule } from "./routes";
import "./styles.css";
import { installErrorReports } from "./runtime/report";
import { bindStartupView, pageSettled, startupLine } from "./startup";

// Vite's dev server is a development window: the web view's own menu and ⌘R stay (shell/app-feel.ts). climbOS Dev
// builds get the same mark from the shell.
if (import.meta.env.DEV) document.documentElement.setAttribute("data-climbos-dev", "");

// Errors go to the engine's log too (nobody sees this window's console).
installErrorReports();

// The startup view (index.html) showed "Loading climbOS" while this code loaded; now the data and the first page.
const startup = bindStartupView(document.getElementById("startup"));
startup.step("data");

const tree = buildTree({
  pages: import.meta.glob<DesktopPageModule>("../app/**/page.desktop.tsx"),
  layouts: import.meta.glob<DesktopLayoutModule>("../app/**/layout.desktop.tsx", { eager: true }),
  errors: import.meta.glob("../app/{app,admin}/**/error.tsx", { eager: true }),
  notFounds: import.meta.glob("../app/{app,admin}/**/not-found.tsx", { eager: true }),
});

export const router = createRouter({
  routeTree: createRouteTree(tree),
  history: createBrowserHistory(),
  // The progress rule: a wait over 0.5 s shows the page's skeleton and progress bar, for at least 0.5 s.
  defaultPendingMs: 500,
  defaultPendingMinMs: 500,
  // Hovering a link loads that page's code.
  defaultPreload: "intent",
  scrollRestoration: true,
  notFoundMode: "fuzzy",
});

attachRouter(router);
router.subscribe("onBeforeNavigate", () => navigationStarted());
followStartup();

// A page that calls redirect() or notFound() while rendering throws the router's signal; its error
// boundary navigates or shows not-found. React would also log it as an error ("Response"): not here.
const routerSignal = (e: unknown) => isRedirect(e) || isNotFound(e);
createRoot(document.getElementById("root")!, {
  onCaughtError: (error, info) => {
    if (!routerSignal(error)) console.error(error, info.componentStack);
  },
  onUncaughtError: (error, info) => {
    if (!routerSignal(error)) console.error(error, info.componentStack);
  },
}).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

/**
 * Keeps the startup view on the right step until the first page is on screen: "Opening your data" until the first
 * route resolves, then "Opening this page" while the page's skeletons show (at most 6 s more, after which the
 * page's own progress takes over). While the engine is still starting (GET /__climbos/startup), its step shows
 * instead, in words. The step times go to the engine's log.
 */
function followStartup() {
  let step: "data" | "page" = "data";
  let resolved = false;
  let finished = false;
  let engineStep: string | null = null;
  const app = document.getElementById("root");
  const finish = () => {
    if (finished) return;
    finished = true;
    observer.disconnect();
    offResolved();
    const times = startup.finish();
    if (!times) return;
    const body = JSON.stringify({ level: "info", message: startupLine(times), path: location.pathname });
    void fetch("/__climbos/client-log", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  };
  const check = () => {
    if (resolved && pageSettled(document)) finish();
  };
  const observer = new MutationObserver(check);
  if (app) observer.observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
  const offResolved = router.subscribe("onResolved", () => {
    if (resolved) return;
    resolved = true;
    step = "page";
    if (!engineStep) startup.step("page");
    check();
    setTimeout(finish, 6_000);
  });
  // Without the startup view (no index.html markup, as in tests) there is nothing to follow.
  if (!document.getElementById("startup")) return finish();
  const poll = async () => {
    if (finished) return;
    try {
      const r = await fetch("/__climbos/startup", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return; // An engine without the endpoint, or not signed in yet: the window's own steps only.
      const { running } = (await r.json()) as { running?: { name: string; ms: number }[] };
      const now = running?.[0] ?? null;
      if (finished) return;
      if (now?.name !== engineStep) {
        engineStep = now?.name ?? null;
        startup.step(step, now);
      }
      setTimeout(() => void poll(), 400);
    } catch {
      // The engine didn't answer: keep the window's own steps.
    }
  };
  void poll();
}
