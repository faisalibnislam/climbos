// The climbOS desktop bundle (stage 4): the web app's pages, routed in the window.
import "./shims/process";
import { createBrowserHistory, createRouter, isNotFound, isRedirect, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { attachRouter, navigationStarted } from "./data/cache";
import { buildTree, createRouteTree, type DesktopLayoutModule, type DesktopPageModule } from "./routes";
import "./styles.css";
import { installErrorReports } from "./runtime/report";

// Errors go to the engine's log too (nobody sees this window's console).
installErrorReports();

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
