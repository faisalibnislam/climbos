import type { Metadata } from "next";
import { Suspense } from "react";
import { Logo } from "@/components/ui";
import { GoogleButton } from "./google-button";
import { SignedInRedirect } from "./signed-in-redirect";

export const metadata: Metadata = { title: "Sign in" };

export default function SignIn({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  return (
    <main className="flex flex-1 items-center justify-center bg-shell px-4 py-16">
      <Suspense fallback={null}>
        <SignedInRedirect searchParams={searchParams} />
      </Suspense>
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-xl border border-line bg-surface p-6 shadow-sm">
        <Logo />
        <div className="flex flex-col gap-1">
          <h1 className="text-xl">Sign in to climbOS</h1>
          <p className="text-sm text-fg-2">Use your Google account. We only ask for your name and email address.</p>
        </div>
        <Suspense fallback={<div className="h-8 rounded-md bg-hover" />}>
          <GoogleButton searchParams={searchParams} />
        </Suspense>
        <p className="text-xs text-fg-2">
          By continuing you agree to the <a className="underline" href="/terms">terms</a> and{" "}
          <a className="underline" href="/privacy">privacy policy</a>.
        </p>
        <p className="border-t border-line pt-4 text-[13px] text-fg-2">
          New to climbOS? It&apos;s invite-only for now.{" "}
          <a className="font-medium text-fg underline" href="/demo">Request a demo</a>
        </p>
      </div>
    </main>
  );
}
