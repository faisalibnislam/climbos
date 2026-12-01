// next/dynamic in the desktop bundle: React.lazy with the same options shape.
import { lazy, Suspense, type Attributes, type ComponentType, type ReactNode } from "react";

type Loader<P> = () => Promise<ComponentType<P> | { default: ComponentType<P> }>;

export default function dynamic<P extends object>(load: Loader<P>, opts?: { loading?: () => ReactNode; ssr?: boolean }) {
  const Lazy = lazy(async () => {
    const m = await load();
    return { default: "default" in (m as object) ? (m as { default: ComponentType<P> }).default : (m as ComponentType<P>) };
  });
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={opts?.loading ? opts.loading() : null}>
        <Lazy {...(props as P & Attributes)} />
      </Suspense>
    );
  };
}
