"use client";
// Text with the person's fields in it: in the blocks of an email, and in the subject. A field is one piece that can't be half deleted.
import { EditorContent, Node as Piece, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { goodLink, type Line } from "@climbos/cloud/letter";
import { Combobox, type Option } from "@/ui/combobox";
import { Button, cx, Field, frame, Icon, Popover, Tip, type IconName } from "@/ui/kit";
import type { TeamId } from "../app";
import { useFields } from "../crm/data";
import { fromJson, KEY, tag, toJson, wordsFromJson, wordsToJson, type Json } from "./blocks";

type Known = { options: Option[] | undefined; title: (key: string) => string };
const Fields = createContext<Known>({ options: [], title: (k) => k }), USUAL: Record<string, string> = { firstName: "First name", lastName: "Last name", emails: "Emails", jobTitle: "Job title", "company.name": "Company: Name" };
/** Which fields can be put into text. Around everything that edits words. */
export function FieldWords({ team, children }: { team: TeamId; children: ReactNode }) {
  const p = useFields(team, "person"), c = useFields(team, "company"), value = useMemo<Known>(() => {
    const ok = p.fields.filter((f) => !["record", "member"].includes(f.type)), firm = c.fields.filter((f) => !["record", "member"].includes(f.type)), options = [...ok.map((f) => ({ id: f.key, title: f.label })), ...firm.map((f) => ({ id: `company.${f.key}`, title: `Company: ${f.label}` }))];
    return { options: p.loaded || p.error ? options : undefined, title: (k) => options.find((o) => o.id === k)?.title ?? USUAL[k] ?? k };
  }, [p.fields, p.loaded, p.error, c.fields]);
  return <Fields value={value}>{children}</Fields>;
}

function Chip({ node, selected }: NodeViewProps) {
  const { title } = useContext(Fields), key = String(node.attrs.key), or = String(node.attrs.or);
  return <NodeViewWrapper as="span" title={or ? `“${or}” when it’s empty` : "Nothing when it’s empty"} className={cx("cursor-pointer whitespace-nowrap rounded-tiny bg-lime-soft px-1 text-sage", selected && "ring-2 ring-sage")}>{`{${title(key)}}`}</NodeViewWrapper>;
}
const FieldPiece = Piece.create({
  name: "field", group: "inline", inline: true, atom: true, selectable: true,
  addAttributes: () => ({ key: { default: "" }, or: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-field]", getAttrs: (el) => { const key = el.getAttribute("data-field") ?? ""; return KEY.test(key) ? { key, or: el.getAttribute("data-or") ?? "" } : false; } }],
  renderHTML: ({ node }) => ["span", { "data-field": node.attrs.key, "data-or": node.attrs.or }, `{${node.attrs.key}}`],
  renderText: ({ node }) => tag(String(node.attrs.key), String(node.attrs.or)),
  addNodeView: () => ReactNodeViewRenderer(Chip),
});
const off = { blockquote: false, code: false, codeBlock: false, heading: false, horizontalRule: false, strike: false, underline: false, undoRedo: false, trailingNode: false } as const;
const RICH = [StarterKit.configure({ ...off, link: { openOnClick: false, defaultProtocol: "https" } }), FieldPiece];
const ONE = [Piece.create({ name: "doc", topNode: true, content: "paragraph" }), StarterKit.configure({ ...off, document: false, bold: false, italic: false, link: false, hardBreak: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, dropcursor: false, gapcursor: false }), FieldPiece];

function useWords<T>({ label, value, read, write, onChange, rich, onLeave, off: shut }: { label: string; value: T; read: (j: Json) => T; write: (v: T) => Json; onChange: (v: T) => void; rich: boolean; onLeave?: () => void; off?: boolean }) {
  const now = useRef({ onChange, onLeave }), last = useRef(JSON.stringify(value));
  useEffect(() => { now.current = { onChange, onLeave }; });
  const editor = useEditor({
    immediatelyRender: false, editable: !shut, extensions: rich ? RICH : ONE, content: write(value),
    editorProps: {
      attributes: { role: "textbox", "aria-label": label, "aria-multiline": String(rich), class: "outline-none" },
      handleKeyDown: (_, e) => { if (e.key === "Escape" && now.current.onLeave) { now.current.onLeave(); return true; } return !rich && e.key === "Enter"; },
      ...(rich ? {} : { handlePaste: (view, e) => { const t = e.clipboardData?.getData("text/plain").replace(/\s+/g, " ") ?? ""; if (t) view.dispatch(view.state.tr.insertText(t)); return true; } }),
    },
    onUpdate: ({ editor: e }) => { const v = read(e.getJSON() as Json); last.current = JSON.stringify(v); now.current.onChange(v); },
  });
  const key = JSON.stringify(value);
  // Only what changed elsewhere, such as a step back, is put in. Otherwise the caret would jump.
  useEffect(() => { if (editor && key !== last.current) { last.current = key; editor.commands.setContent(write(JSON.parse(key) as T), { emitUpdate: false }); } }, [editor, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { editor?.setEditable(!shut, false); }, [editor, shut]);
  return editor;
}

const Tool = ({ icon, title, on, onClick }: { icon: IconName; title: string; on?: boolean; onClick: () => void }) => <Tip text={title}><button type="button" aria-label={title} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className={cx("grid size-7 place-items-center rounded-chip max-sm:size-9", on ? "bg-press text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name={icon} size={13} /></button></Tip>;
function Bar({ editor, rich }: { editor: Editor; rich: boolean }) {
  const { options } = useContext(Fields), [link, setLink] = useState<string | null>(null), [bad, setBad] = useState(false);
  const s = useEditorState({ editor, selector: ({ editor: e }) => { const at = (e.state.selection as unknown as { node?: { type: { name: string }; attrs: Record<string, unknown> } }).node; return { bold: e.isActive("bold"), italic: e.isActive("italic"), bullet: e.isActive("bulletList"), number: e.isActive("orderedList"), link: e.isActive("link") ? String(e.getAttributes("link").href ?? "") : null, field: at?.type.name === "field" ? { key: String(at.attrs.key), or: String(at.attrs.or) } : null }; } });
  const use = () => {
    const href = goodLink(link ?? ""); if (!href) { setBad(true); return; }
    const c = editor.chain().focus(), { empty } = editor.state.selection;
    if (empty && s.link === null) c.insertContent({ type: "text", text: (link ?? "").trim(), marks: [{ type: "link", attrs: { href } }] }).run(); else c.extendMarkRange("link").setLink({ href }).run();
    setLink(null);
  };
  return (
    <div className="flex flex-wrap items-center gap-0.5">
      {rich && <><Tool icon="bold" title="Bold" on={s.bold} onClick={() => editor.chain().focus().toggleBold().run()} /><Tool icon="italic" title="Italic" on={s.italic} onClick={() => editor.chain().focus().toggleItalic().run()} />
        <Popover label="Link" width={288} open={link !== null} onOpenChange={(o) => { setBad(false); setLink(o ? (s.link ?? "") : null); }} trigger={<button type="button" aria-label="Link" title="Link" aria-pressed={s.link !== null} className={cx("grid size-7 place-items-center rounded-chip max-sm:size-9", s.link !== null ? "bg-press" : "text-fg-2 hover:bg-hover hover:text-fg")}><Icon name="link" size={13} /></button>}>
          <div className="flex flex-col gap-2"><Field label="Goes to" placeholder="https://" focus value={link ?? ""} onChange={(v) => { setLink(v); setBad(false); }} error={bad ? "That doesn’t look like a web address." : undefined} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); use(); } }} /><div className="flex justify-end gap-2">{s.link !== null && <Button size="small" onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); setLink(null); }}>Remove the link</Button>}<Button size="small" kind="primary" disabled={!link?.trim()} onClick={use}>Use this link</Button></div></div>
        </Popover>
        <Tool icon="list-ul" title="Bullets" on={s.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()} /><Tool icon="list-ol" title="Numbers" on={s.number} onClick={() => editor.chain().focus().toggleOrderedList().run()} /></>}
      <Combobox label="Insert a field" placeholder="Insert a field" value={null} options={options} onChange={(key) => { if (key) editor.chain().focus().insertContent({ type: "field", attrs: { key, or: key === "firstName" ? "there" : "" } }).run(); }} className="w-36" />
      {s.field && <label className="flex items-center gap-1.5 pl-1 text-meta text-fg-2">If it’s empty, use<Field key={s.field.key} label="If it’s empty, use" maxLength={100} placeholder="Nothing" value={s.field.or} onChange={(or) => { editor.commands.updateAttributes("field", { or: or.replace(/[{}|]/g, "") }); }} className="!w-28" /></label>}
    </div>
  );
}

type Common = { label: string; /** The tools show while it's the chosen block. */ active?: boolean; /** Escape was pressed. */ onLeave?: () => void; off?: boolean; style?: CSSProperties; className?: string };
const Over = ({ children }: { children: ReactNode }) => <div onKeyDown={(e) => e.stopPropagation()} className="absolute bottom-full left-0 z-20 mb-2 w-max max-w-full rounded-control bg-surface p-1 text-left text-ui font-normal text-fg shadow-md" style={{ fontFamily: "var(--font-sans)" }}>{children}</div>;
/** The text of a block: paragraphs and lists. */
export function RichWords({ lines, onChange, active, style, className, ...p }: Common & { lines: Line[]; onChange: (l: Line[]) => void }) {
  const editor = useWords({ ...p, value: lines, read: fromJson, write: toJson, onChange, rich: true });
  return <>{active && editor && !p.off && <Over><Bar editor={editor} rich /></Over>}<EditorContent editor={editor} style={style} className={cx("[&_a]:underline [&_li]:mb-1 [&_li_p]:!m-0 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-3 [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-6", className)} /></>;
}
/** One line of words with fields. `boxed` draws it as a form field with its tools under it. */
export function LineWords({ value, onChange, active, boxed, placeholder, style, className, box, ...p }: Common & { /** Around the words, such as the button they are on. */ box?: CSSProperties; value: string; onChange: (t: string) => void; boxed?: boolean; placeholder?: string }) {
  const editor = useWords({ ...p, value, read: wordsFromJson, write: wordsToJson, onChange, rich: false });
  const inside = <div className="relative">{!value && placeholder && <span aria-hidden className={cx("pointer-events-none absolute inset-0 truncate", boxed ? "text-fg-3" : "opacity-40")}>{placeholder}</span>}<EditorContent editor={editor} style={style} /></div>;
  if (boxed) return <div className="flex w-full flex-col gap-1.5"><div className={cx(frame, "min-h-8 cursor-text py-1.5 focus-within:border-sage focus-within:ring-3 focus-within:ring-sage/20", className)} onClick={() => { if (!editor?.isFocused) editor?.commands.focus("end"); }}>{inside}</div>{editor && !p.off && <Bar editor={editor} rich={false} />}</div>;
  return <>{active && editor && !p.off && <Over><Bar editor={editor} rich={false} /></Over>}<div className={className} style={box}>{inside}</div></>;
}
