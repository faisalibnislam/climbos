"use client";

import { useRef, useState } from "react";
import { saveBusinessField } from "@/app/actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Button, Card } from "@/components/ui";
import { IconPlus, IconX } from "@/components/icons";
import { BRAND_BUCKET, LOGO_TYPES, logoUrl, MAX_BRAND_COLORS, MAX_LOGO_BYTES } from "@/lib/business-profile";
import { uploadPath } from "@/lib/content-media";
import { createClient } from "@/lib/supabase/client";

/** Logo and brand colours on the business profile. Both save as soon as they change. */
export function BrandFields({
  slug,
  workspaceId,
  logo,
  colors: initialColors,
  disabled,
}: {
  slug: string;
  workspaceId: string;
  logo: { path: string; url: string } | null;
  colors: string[];
  disabled: boolean;
}) {
  const [preview, setPreview] = useState(logo?.url ?? "");
  const [colors, setColors] = useState<string[]>(initialColors);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const logoSave = useAutosave({ initial: logo?.path ?? "", save: (v: string) => saveBusinessField(slug, "logo_path", v) });
  const colorSave = useAutosave<string[]>({ initial: initialColors, save: (v) => saveBusinessField(slug, "brand_colors", v) });
  const setLogo = (next: string, url: string) => {
    setPreview(url);
    void logoSave.commit(next);
  };
  // Dragging in the colour picker waits for a pause; adding or removing saves now.
  const editColors = (next: string[], now: boolean) => {
    setColors(next);
    if (now) void colorSave.commit(next);
    else colorSave.change(next);
  };

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!(LOGO_TYPES as readonly string[]).includes(f.type)) return setError("Upload a PNG, JPEG or WebP image.");
    if (f.size > MAX_LOGO_BYTES) return setError("That image is over 2 MB. Try a smaller one.");
    setBusy(true);
    const next = uploadPath(workspaceId, f.type, crypto.randomUUID());
    const { error: upError } = await createClient().storage.from(BRAND_BUCKET).upload(next, f, { contentType: f.type, upsert: false });
    setBusy(false);
    if (file.current) file.current.value = "";
    if (upError) return setError("Your logo didn't upload. Please try again.");
    setLogo(next, logoUrl(next) ?? URL.createObjectURL(f));
  };

  return (
    <Card className="grid gap-5 p-5 sm:grid-cols-2">
      <div className="flex flex-col gap-0.5 sm:col-span-2">
        <h2 className="text-[13px] font-medium">Your brand</h2>
        <p className="text-xs text-fg-3">Used on your landing pages and emails so they look like you.</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] font-medium" id="logo-label">Logo</span>
          <SaveStatus state={logoSave.state} onRetry={() => void logoSave.retry()} />
        </div>
        <div className="flex items-center gap-3">
          <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-[8px] border border-line bg-surface-2 p-1 text-xs text-fg-3">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="Your logo" className="size-full object-contain" />
            ) : (
              "None"
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {/* TODO(ui-controls): swap to <FileDrop>. The native input stays hidden; the button opens it. */}
            <input
              ref={file}
              type="file"
              accept={LOGO_TYPES.join(",")}
              aria-labelledby="logo-label"
              className="sr-only"
              disabled={disabled || busy}
              onChange={(e) => void upload(e.target.files?.[0])}
            />
            <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => file.current?.click()}>
              {busy ? "Uploading…" : preview ? "Change logo" : "Upload logo"}
            </Button>
            {preview && !disabled ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setLogo("", "")}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
        <span className="text-xs text-fg-3">PNG, JPEG or WebP, up to 2 MB. A square or wide logo works best.</span>
        {error ? <span role="alert" className="text-xs text-red">{error}</span> : null}
      </div>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 flex w-full items-baseline justify-between gap-2 text-[13px] font-medium">
          Brand colours <SaveStatus state={colorSave.state} onRetry={() => void colorSave.retry()} />
        </legend>
        <div className="flex flex-wrap items-center gap-2">
          {colors.map((c, i) => (
            <span key={i} className="group flex items-center gap-1 rounded-[6px] border border-line-2 bg-surface py-1 pl-1 pr-1.5 hover:border-line-3">
              {/* TODO(ui-controls): swap to a climbOS colour picker. */}
              <input
                type="color"
                value={c}
                disabled={disabled}
                aria-label={`Brand colour ${i + 1}`}
                onChange={(e) => editColors(colors.map((x, j) => (j === i ? e.target.value : x)), false)}
                className="size-6 cursor-pointer rounded border-0 bg-transparent p-0"
              />
              <span className="font-mono text-xs text-fg-2">{c.toUpperCase()}</span>
              {!disabled ? (
                <button
                  type="button"
                  aria-label={`Remove colour ${c.toUpperCase()}`}
                  onClick={() => editColors(colors.filter((_, j) => j !== i), true)}
                  className="grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <IconX width={12} height={12} />
                </button>
              ) : null}
            </span>
          ))}
          {!disabled && colors.length < MAX_BRAND_COLORS ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => editColors([...colors, colors.length ? "#4d6043" : "#c3ef88"], true)}>
              <IconPlus /> Add colour
            </Button>
          ) : null}
        </div>
        <span className="text-xs text-fg-3">Up to {MAX_BRAND_COLORS}. Start with your main colour.</span>
      </fieldset>
    </Card>
  );
}
