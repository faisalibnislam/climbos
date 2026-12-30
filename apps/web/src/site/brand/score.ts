// What moves in each logo animation, and when. The player reads its timing from here, and so does the chart under it.
export type Kind = "signature" | "short";
export type Move = { /** The data-part it moves. */ part: string; at: number; for: number; row: 0 | 1 | 2 };
/** Soft at both ends, so the eye can follow each part from where it starts. The product's own curves are made for menus and would rush it. */
export const EASE = "cubic-bezier(0.45, 0, 0.2, 1)";
const three = [0, 1, 2] as const;

export const SCORE: Record<Kind, { rows: string[]; moves: Move[] }> = {
  signature: {
    rows: ["Steps rise", "Treads land", "Letters climb"],
    moves: [
      { part: "tile", at: 0, for: 400, row: 0 },
      ...three.flatMap((n): Move[] => [{ part: `lime-${n}`, at: 300 + n * 750, for: 900, row: 0 }, { part: `leaf-${n}`, at: 500 + n * 750, for: 900, row: 0 }]),
      ...three.map((n): Move => ({ part: `tread-${n}`, at: 1150 + n * 750, for: 600, row: 1 })),
      ...[0, 1, 2, 3, 4, 5, 6].map((n): Move => ({ part: `letter-${n}`, at: 2480 + n * 220, for: 900, row: 2 })),
    ],
  },
  short: {
    rows: ["Steps rise", "Treads land"],
    moves: [
      ...three.flatMap((n): Move[] => [{ part: `lime-${n}`, at: n * 420, for: 620, row: 0 }, { part: `leaf-${n}`, at: 130 + n * 420, for: 620, row: 0 }]),
      ...three.map((n): Move => ({ part: `tread-${n}`, at: 500 + n * 420, for: 460, row: 1 })),
    ],
  },
};
export const lengthOf = (kind: Kind) => Math.max(...SCORE[kind].moves.map((m) => m.at + m.for));
/** 1850 as "1.85 s", 600 as "0.6 s". */
export const seconds = (ms: number) => `${Math.round(ms / 10) / 100} s`;
