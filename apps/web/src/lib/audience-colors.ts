/** Each audience's colour, in the order it was added. Always shown with its name. */
export const AUDIENCE_COLORS = ["var(--sage)", "var(--blue)", "var(--amber)", "var(--leaf)", "var(--pine)", "var(--red)"];
export const AUDIENCE_HEX = ["#4d6043", "#2f6670", "#a3470b", "#94c256", "#2f3c29", "#a12f4b"];
export const colorOf = (n: number) => AUDIENCE_COLORS[n % AUDIENCE_COLORS.length]!;
