// The desktop bundle's routes, built from the web app's own folders the way
// Next.js builds them (docs/stage4-conversion.md):
//
//   src/app/app/[slug]/settings/team/page.desktop.tsx   →  /app/$slug/settings/team
//   src/app/app/[slug]/settings/layout.desktop.tsx      →  the layout around it
//   src/app/app/[slug]/error.tsx, not-found.tsx         →  its boundaries
//
// A page moves to the desktop app when its folder gets a `page.desktop.tsx`
// (often one line: `export { default } from "./page"`), so builders working
// on different areas never edit a shared list. `(group)` folders are pathless,
// `[x]` is a parameter, `[...x]` a catch-all, `@slot` and `_private` folders
// are skipped (a layout renders its slots itself).
import { createRootRoute, createRoute, isNotFound, isRedirect, Outlet, useRouter, useRouterState, type AnyRoute } from "@tanstack/react-router";
import { Component, useEffect, useLayoutEffect, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { PageSkeleton } from "@/components/ui/page";
import { loadConnectionEnv } from "@/lib/connect-account";
import { nextParams } from "./next/navigation";
import { foldersOf, segmentOf } from "./route-paths";
import { NotConverted } from "./shell/not-converted";
import { RootLayout } from "./shell/root";

/** What a page.desktop.tsx exports. Usually just `default` (re-exported from page.tsx). */
export type DesktopPageModule = {
  /** The page: Next's page component (async server components work) or a client component. It gets Next's props. */
  default: ComponentType<PageProps>;
  /** Next's metadata (re-export it from page.tsx): its title becomes the window title. */
  metadata?: { title?: unknown };
  /** What shows while the page's code loads (over 0.5 s); defaults to PageSkeleton. */
  Pending?: ComponentType;
};

export type DesktopLayoutModule = { default: ComponentType<{ children: ReactNode; params: Promise<Record<string, string | string[]>> }> };

/** Next's page props: params and searchParams as promises (already resolved). */
export type PageProps = {
  params: Promise<Record<string, string | string[]>>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** A promise that carries its value, so async components keyed on their props see the URL's parameters (runtime/async-server.ts). */
export function resolved<T>(value: T): Promise<T> {
  return Object.assign(Promise.resolve(value), { __value: value });
}

export function searchRecord(searchStr: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of new URLSearchParams(searchStr)) {
    const prev = out[k];
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}

type Importer<T> = () => Promise<T>;
type Boundary = ComponentType<{ error: Error & { digest?: string }; reset: () => void }>;

type Node = {
  folder: string;
  children: Map<string, Node>;
  page?: Importer<DesktopPageModule>;
  layout?: DesktopLayoutModule;
  error?: Boundary;
  notFound?: ComponentType;
};

const newNode = (folder: string): Node => ({ folder, children: new Map() });

export function buildTree(input: {
  pages: Record<string, Importer<DesktopPageModule>>;
  layouts: Record<string, DesktopLayoutModule>;
  errors: Record<string, { default: Boundary }>;
  notFounds: Record<string, { default: ComponentType }>;
}): Node {
  const root = newNode("");
  const at = (folders: string[]) => {
    let n = root;
    for (const f of folders) {
      let c = n.children.get(f);
      if (!c) n.children.set(f, (c = newNode(f)));
      n = c;
    }
    return n;
  };
  for (const [file, imp] of Object.entries(input.pages)) at(foldersOf(file, "page.desktop.tsx")).page = imp;
  for (const [file, mod] of Object.entries(input.layouts)) at(foldersOf(file, "layout.desktop.tsx")).layout = mod;
  // Boundaries only where a route runs through (not every folder in the web app).
  const has = (folders: string[]) => {
    let n: Node | undefined = root;
    for (const f of folders) n = n?.children.get(f);
    return n;
  };
  for (const [file, mod] of Object.entries(input.errors)) {
    const n = has(foldersOf(file, "error.tsx"));
    if (n) n.error = mod.default;
  }
  for (const [file, mod] of Object.entries(input.notFounds)) {
    const n = has(foldersOf(file, "not-found.tsx"));
    if (n) n.notFound = mod.default;
  }
  return root;
}

// ---- rendering ----

const loadedPages = new Map<Importer<DesktopPageModule>, DesktopPageModule>();

function titleOf(mod: DesktopPageModule): string | null {
  const t = mod.metadata?.title;
  if (typeof t === "string") return t;
  if (t && typeof t === "object" && "absolute" in t && typeof (t as { absolute: unknown }).absolute === "string") return (t as { absolute: string }).absolute;
  return null;
}

function usePageTitle(title: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · climbOS` : "climbOS";
  }, [title]);
}

/** Next's page props for the current URL. The page renders again when its own search changes (?thread=, filters), as Next.js does. */
function usePageProps(): PageProps {
  const router = useRouter();
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const match = router.state.matches.at(-1);
  const params = nextParams((match?.params ?? {}) as Record<string, string>, (match?.staticData as { splatName?: string } | undefined)?.splatName);
  return { params: resolved(params), searchParams: resolved(searchRecord(searchStr)) };
}

function PageRoute({ importer }: { importer: Importer<DesktopPageModule> }) {
  const mod = loadedPages.get(importer);
  if (!mod) throw importer().then((m) => void loadedPages.set(importer, m));
  const props = usePageProps();
  usePageTitle(titleOf(mod));
  const Page = mod.default;
  return <Page {...props} />;
}

function LayoutRoute({ layout }: { layout?: DesktopLayoutModule }) {
  const router = useRouter();
  if (!layout) return <Outlet />;
  const Layout = layout.default;
  const match = router.state.matches.at(-1);
  return <Layout params={resolved(nextParams((match?.params ?? {}) as Record<string, string>))}><Outlet /></Layout>;
}

/** A redirect thrown while rendering (an async page calling redirect()) becomes a navigation; other errors go to the folder's error.tsx. */
function errorComponent(Boundary: Boundary | undefined) {
  return function RouteError({ error, reset }: { error: unknown; reset: () => void }) {
    const router = useRouter();
    const redirect = isRedirect(error) ? error : null;
    useLayoutEffect(() => {
      if (redirect) void router.navigate({ ...redirect.options, replace: true } as never);
      // A page that called notFound() shows its not-found page; that's not a failure.
      else if (!isNotFound(error)) console.error("[climbOS] This page failed:", error);
    }, [redirect, router, error]);
    if (redirect) return null;
    const B = Boundary ?? DefaultError;
    return <B error={error as Error & { digest?: string }} reset={() => {
      reset();
      void router.invalidate();
    }} />;
  };
}

function DefaultError({ error }: { error: Error }) {
  return (
    <div role="alert" className="p-gutter text-body">
      <p className="text-title">This page didn&apos;t load</p>
      <p className="text-fg-2">{error.message}</p>
    </div>
  );
}

function pendingFor(importer?: Importer<DesktopPageModule>) {
  return function Pending() {
    const P = importer ? loadedPages.get(importer)?.Pending : undefined;
    return P ? <P /> : <PageSkeleton />;
  };
}

function routesFor(node: Node, parent: AnyRoute, inherited: { error?: Boundary; notFound?: ComponentType }): AnyRoute[] {
  const out: AnyRoute[] = [];
  for (const child of node.children.values()) {
    const seg = segmentOf(child.folder);
    if (!seg) continue;
    const bounds = { error: child.error ?? inherited.error, notFound: child.notFound ?? inherited.notFound };
    const common = {
      getParentRoute: () => parent,
      ...(seg.id ? { id: seg.id } : { path: seg.path }),
      ...(seg.splat ? { staticData: { splatName: seg.splat } } : {}),
      errorComponent: errorComponent(bounds.error),
      ...(bounds.notFound ? { notFoundComponent: bounds.notFound } : {}),
    };
    const grandchildren = child.children.size > 0;
    if (!grandchildren && !child.layout) {
      if (!child.page) continue;
      const importer = child.page;
      out.push(
        createRoute({
          ...common,
          loader: async () => void loadedPages.set(importer, await importer()),
          pendingComponent: pendingFor(importer),
          component: () => <PageRoute importer={importer} />,
        } as never),
      );
      continue;
    }
    const route = createRoute({ ...common, component: () => <LayoutRoute layout={child.layout} /> } as never) as AnyRoute;
    const kids = routesFor(child, route, bounds);
    // A page under this folder that hasn't moved yet shows inside this folder's layout (the shell stays).
    if (!seg.id) kids.push(createRoute({ getParentRoute: () => route, path: "$", component: NotConverted } as never) as AnyRoute);
    if (child.page) {
      const importer = child.page;
      kids.unshift(
        createRoute({
          getParentRoute: () => route,
          path: "/",
          errorComponent: errorComponent(bounds.error),
          loader: async () => void loadedPages.set(importer, await importer()),
          pendingComponent: pendingFor(importer),
          component: () => <PageRoute importer={importer} />,
        } as never) as AnyRoute,
      );
    }
    if (!kids.length) continue;
    out.push(route.addChildren(kids) as AnyRoute);
  }
  return out;
}

class RootBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[climbOS]", error, info.componentStack);
  }
  override render() {
    return this.state.error ? <DefaultError error={this.state.error} /> : this.props.children;
  }
}

export function createRouteTree(tree: Node) {
  const rootRoute = createRootRoute({
    component: () => (
      <RootBoundary>
        <RootLayout>
          <Outlet />
        </RootLayout>
      </RootBoundary>
    ),
    // Which provider clients this Mac has (names only, once per window), so pages' "is this connection set up?"
    // checks (presenceEnv in lib/deployment-env.ts) answer as the server's environment does.
    beforeLoad: () => loadConnectionEnv(),
    errorComponent: errorComponent(tree.error),
    notFoundComponent: NotConverted,
  });
  const children = routesFor(tree, rootRoute as AnyRoute, { error: tree.error });
  // Anything not converted yet: Next.js serves it in hybrid builds, else a note says it hasn't moved.
  children.push(createRoute({ getParentRoute: () => rootRoute, path: "$", component: NotConverted }) as AnyRoute);
  return rootRoute.addChildren(children);
}
