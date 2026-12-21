import { Tag, Tip } from "@/ui/kit";

/** Beside a person who acted out of character. The reason shows on hover and is read out by screen readers. */
export function CharacterTag({ why }: { why: string }) {
  return <Tip text={why}><span className="inline-flex shrink-0"><Tag text="Out of character" /><span className="sr-only">: {why}</span></span></Tip>;
}
