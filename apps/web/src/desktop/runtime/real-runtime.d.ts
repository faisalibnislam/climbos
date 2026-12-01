// The real React JSX runtimes, aliased in vite.desktop.config.ts so the desktop wrappers can call them.
declare module "climbos-real-jsx-runtime" {
  export * from "react/jsx-runtime";
}
declare module "climbos-real-jsx-dev-runtime" {
  export * from "react/jsx-dev-runtime";
}
