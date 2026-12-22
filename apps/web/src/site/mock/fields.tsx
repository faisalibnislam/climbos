// The flat colours and shapes behind each screen, on a sheet of 600 by 640 that stretches to fit.
import type { ReactNode } from "react";
import type { SceneId } from "./screens";

export const FIELDS: Record<SceneId, { field: string; shape: ReactNode }> = {
  "inbox": { field: "bg-marigold", shape: <g fill="var(--ink)">{[0, 1, 2, 3, 4, 5].map((n) => <circle key={n} cx={50 + n * 100} cy="50" r="50" />)}</g> },
  "social-post": { field: "bg-lilac", shape: <><polygon points="0,0 260,0 0,420" fill="var(--ink)" /><polygon points="600,640 340,640 600,220" fill="var(--marigold)" /></> },
  "search-ad": { field: "bg-lime", shape: <g fill="var(--ink)">{[0, 1, 2, 3].map((n) => <polygon key={n} points={`${330 + n * 80},260 ${470 + n * 80},0 ${515 + n * 80},0 ${375 + n * 80},260`} />)}</g> },
  "deck": { field: "bg-marigold", shape: <><path d="M0 640V340a300 300 0 0 1 300 300z" fill="var(--ink)" /><path d="M600 0v300A300 300 0 0 1 300 0z" fill="var(--lilac)" /></> },
  "app-listing": { field: "bg-lilac", shape: <g fill="var(--ink)">{[0, 1, 2, 3].flatMap((a) => [0, 1].map((b) => <rect key={`${a}${b}`} x={(a * 2 + b) * 75} y={b * 75} width="75" height="75" />))}</g> },
  "ai-answer": { field: "bg-lime", shape: <><circle cx="600" cy="0" r="230" fill="var(--ink)" /><circle cx="600" cy="0" r="130" fill="var(--marigold)" /></> },
  "website": { field: "bg-lime", shape: <><polygon points="0,120 330,0 200,640 0,640" fill="var(--ink)" /><g fill="var(--marigold)">{[0, 1, 2, 3, 4, 5].map((n) => <ellipse key={n} cx="566" cy={54 + n * 108} rx="34" ry="54" />)}</g></> },
  "email": { field: "bg-lilac", shape: <><path d="M0 0h600L300 330z" fill="var(--ink)" /><path d="M0 640V420l220 220z" fill="var(--marigold)" /></> },
};
