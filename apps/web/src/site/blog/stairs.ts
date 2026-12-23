/** Terraces from left to right at these corners, going up or down, with rounded edges. */
export function stairs(points: [number, number][], w: number, h: number) {
  let d = `M-4 ${h}V${points[0]![1]}`;
  for (let i = 1; i < points.length; i++) { const [x, y] = points[i]!, a = points[i - 1]![1], up = y < a ? 1 : -1, r = Math.min(16, Math.abs(y - a) / 2); d += r < 1 ? `H${x}` : `H${x - r}Q${x} ${a} ${x} ${a - up * r}V${y + up * r}Q${x} ${y} ${x + r} ${y}`; }
  return `${d}H${w + 4}V${h}Z`;
}
