import type { Metadata } from "next";
import { ButtonLink, Logo } from "@/components/ui";
import { IconArrowRight, IconSearch } from "@/components/icons";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center bg-shell px-4 py-16">
      <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-xl border border-line bg-surface p-8 text-center shadow-sm">
        <Logo />
        <div className="mt-2 grid size-10 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3">
          <IconSearch />
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="text-xl">We couldn&apos;t find that page</h1>
          <p className="text-[13px] text-fg-2">The link may be old, or the page may have moved. Here are two ways back.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <ButtonLink href="/app">
            Open climbOS <IconArrowRight />
          </ButtonLink>
          <ButtonLink href="/" variant="secondary">Home page</ButtonLink>
        </div>
      </div>
    </main>
  );
}
