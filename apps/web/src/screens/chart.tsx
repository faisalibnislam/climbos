"use client";
// The engine's charts inside the app. Apart from the report, since New test shows one as well.
import { colorsOn, figureCss } from "@climbos/engine";
import { underPage } from "@/lib/headings";

const look = `${colorsOn(".rf")}${figureCss}`;
/** Charts the engine draws as text. Everything from the test is escaped there. */
export const Chart = ({ html }: { html: string }) => <><style>{look}</style><div dangerouslySetInnerHTML={{ __html: underPage(html) }} /></>;
