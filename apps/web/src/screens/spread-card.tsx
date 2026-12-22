// The spread of the people a test will use, shown before it starts. Ages, countries, devices and skill; never gender or income.
import { groupSpread, type Devices, type SpreadPart, type Persona } from "@climbos/engine";
import { plural } from "@/lib/format";

function Bars({ title, parts, total }: { title: string; parts: SpreadPart[]; total: number }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-meta font-medium text-fg-2">{title}</h4>
      <ul className="flex flex-col gap-1">
        {parts.map((p) => (
          <li key={p.name} className="flex items-center gap-2.5">
            <span className="w-32 shrink-0 truncate">{p.name}</span>
            <span className="h-1.5 min-w-0 flex-1 rounded-full bg-line"><span className="block h-full rounded-full bg-leaf" style={{ width: `${Math.round((100 * p.count) / total)}%` }} /></span>
            <span className="w-6 shrink-0 text-right font-sans tabular-nums text-fg-2">{p.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SpreadCard({ people, devices, fixed, audiences, words }: { people: Persona[]; devices: Devices; /** What is tested decides the device, so everyone being on it is no warning. */ fixed?: boolean; audiences?: number; words?: { one: string; many?: string } }) {
  const g = groupSpread(people, devices, fixed);
  if (!g.total) return null;
  return (
    <section aria-label="Group spread" className="flex flex-col gap-3 py-3">
      <p className="text-meta text-fg-2">{audiences && audiences > 1 ? `Across ${audiences} audiences · ` : ""}{plural(g.total, words?.one ?? "person", words?.many ?? (words ? `${words.one}s` : "people"))}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Bars title="Ages" parts={g.ages} total={g.total} />
        <Bars title="Countries" parts={g.countries} total={g.total} />
        <Bars title="Devices" parts={g.devices} total={g.total} />
        <Bars title="Skill" parts={g.skill} total={g.total} />
      </div>
      {g.lopsided.length > 0 && <ul className="flex flex-col gap-0.5 rounded-control bg-amber-soft px-3 py-2 text-meta text-amber">{g.lopsided.map((l) => <li key={l}>{l}</li>)}</ul>}
    </section>
  );
}
