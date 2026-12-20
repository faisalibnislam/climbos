"use client";
import { ButtonLink, Empty, PageHeader } from "@/ui/kit";

export function Home() {
  return <><PageHeader title="Home" /><Empty icon="house" title="Nothing needs you right now" text="What needs a yes, what is due today and what is new shows up here."><ButtonLink kind="primary" href="/app/tests/new">New test</ButtonLink></Empty></>;
}
