// "Why suggested": one line naming the business profile parts a suggestion
// matches (lib/why-suggested.ts). One line, cut with the full text on hover.

export function WhyLine({ text, className = "" }: { text: string | null | undefined; className?: string }) {
  if (!text) return null;
  const excluded = /isn't suggested\.$/.test(text);
  return (
    <span className={`block min-w-0 truncate text-meta font-normal ${excluded ? "text-amber" : "text-fg-2"} ${className}`} title={text} data-testid="why-suggested">
      <span className="text-fg-3">{excluded ? "Not suggested: " : "Why: "}</span>
      {excluded ? text.replace(/ \(your business profile\), so it isn't suggested\.$/, "") : text}
    </span>
  );
}
