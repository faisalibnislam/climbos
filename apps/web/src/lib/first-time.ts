// When a repeated test first starts, in the person's own time.
export const hourName = (h: number) => new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(new Date(2027, 0, 1, h));
/** The next time it is that hour on that day, where the person is. */
export function firstTime(repeat: "once" | "week" | "month" | "update", day: number, hour: number, now = new Date()) {
  const at = (add: number) => {
    if (repeat === "week") return new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((day - now.getDay() + 7) % 7) + add * 7, hour);
    const last = new Date(now.getFullYear(), now.getMonth() + add + 1, 0).getDate();
    return new Date(now.getFullYear(), now.getMonth() + add, Math.min(day, last), hour);
  };
  return (at(0) > now ? at(0) : at(1)).getTime();
}
