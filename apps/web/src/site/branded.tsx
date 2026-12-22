/** A report as an agency's client sees it, with made-up branding. */
export function Branded() {
  return (
    <figure className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-lg" aria-label="An example of a report with another company’s branding">
      <div className="border-b border-line-2 bg-surface-2 px-5 py-3 text-ui text-fg-2">https://reports.northlight.example/k7Qd2…</div>
      <div className="p-7 sm:p-10">
        <div className="flex items-center gap-3"><svg width="30" height="30" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="13" fill="#243c8f" /><path d="M13 4l2.4 6.6L22 13l-6.6 2.4L13 22l-2.4-6.6L4 13l6.6-2.4z" fill="#fff" /></svg><span className="text-[17px] font-semibold">Northlight Studio</span></div>
        <p className="mt-9 text-[28px] font-semibold leading-9 tracking-[-0.02em]">Larkmoor Tea</p><p className="mt-1 text-[15px] text-fg-2">6 simulated visitors</p>
        <div className="mt-7 space-y-4">{([["Clarity", 92], ["Navigation", 83], ["Trust", 42]] as const).map(([name, v]) => <div key={name} className="flex items-center gap-4 text-[15px]"><span className="w-24">{name}</span><span className="h-2 flex-1 rounded-full bg-press"><span className="block h-full rounded-full bg-[#243c8f]" style={{ width: `${v}%` }} /></span><span className="w-7 text-right tabular-nums">{v}</span></div>)}</div>
        <p className="mt-9 border-t border-line pt-5 text-ui text-fg-2">Northlight Studio, northlight.example</p>
      </div>
    </figure>
  );
}
