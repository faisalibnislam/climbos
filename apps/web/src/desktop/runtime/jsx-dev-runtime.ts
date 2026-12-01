// react/jsx-dev-runtime for the desktop bundle's development server (see ./jsx-runtime.ts).
import { Fragment, jsxDEV as realJsxDEV } from "climbos-real-jsx-dev-runtime";
import { asyncServer } from "./async-server";

export { Fragment };

export function jsxDEV(type: unknown, props: unknown, key: unknown, isStatic: boolean, source?: unknown, self?: unknown) {
  return realJsxDEV(asyncServer(type) as never, props as never, key as never, isStatic, source as never, self as never);
}
