// What moves in each logo animation, and when. The player reads its timing from here, and so does the chart under it.
export type Kind = "signature" | "short";
export type Move = { /** The data-part it moves. */ part: string; at: number; for: number; row: 0 | 1 | 2 };
/** The product's own curve for things that arrive (--ease-out-quint). */
export const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const three = [0, 1, 2] as const;

export const SCORE: Record<Kind, { rows: string[]; moves: Move[] }> = {
  signature: {
    rows: ["Steps rise", "Treads land", "Letters climb"],
    moves: [
      { part: "tile", at: 0, for: 180, row: 0 },
      ...three.flatMap((n): Move[] => [{ part: `lime-${n}`, at: 100 + n * 230, for: 540, row: 0 }, { part: `leaf-${n}`, at: 220 + n * 230, for: 540, row: 0 }]),
      ...three.map((n): Move => ({ part: `tread-${n}`, at: 480 + n * 230, for: 420, row: 1 })),
      ...[0, 1, 2, 3, 4, 5, 6].map((n): Move => ({ part: `letter-${n}`, at: 780 + n * 75, for: 620, row: 2 })),
    ],
  },
  short: {
    rows: ["Steps rise", "Treads land"],
    moves: [
      ...three.flatMap((n): Move[] => [{ part: `lime-${n}`, at: n * 65, for: 340, row: 0 }, { part: `leaf-${n}`, at: 55 + n * 65, for: 340, row: 0 }]),
      ...three.map((n): Move => ({ part: `tread-${n}`, at: 190 + n * 65, for: 280, row: 1 })),
    ],
  },
};
export const lengthOf = (kind: Kind) => Math.max(...SCORE[kind].moves.map((m) => m.at + m.for));
/** 1850 as "1.85 s", 600 as "0.6 s". */
export const seconds = (ms: number) => `${Math.round(ms / 10) / 100} s`;
