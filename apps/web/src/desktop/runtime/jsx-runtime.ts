// react/jsx-runtime for the desktop bundle: the real runtime, with async
// server components wrapped so they render in the browser (./async-server.ts).
import { Fragment, jsx as realJsx, jsxs as realJsxs } from "climbos-real-jsx-runtime";
import { asyncServer } from "./async-server";

export { Fragment };

export function jsx(type: unknown, props: unknown, key?: unknown) {
  return realJsx(asyncServer(type) as never, props as never, key as never);
}

export function jsxs(type: unknown, props: unknown, key?: unknown) {
  return realJsxs(asyncServer(type) as never, props as never, key as never);
}
