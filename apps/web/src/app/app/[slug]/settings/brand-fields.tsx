"use client";

import { useRef, useState } from "react";
import { Button, Card } from "@/components/ui";
import { IconPlus, IconX } from "@/components/icons";
import { BRAND_BUCKET, LOGO_TYPES, logoUrl, MAX_BRAND_COLORS, MAX_LOGO_BYTES } from "@/lib/business-profile";
import { uploadPath } from "@/lib/content-media";
import { createClient } from "@/lib/supabase/client";

/** Logo and brand colours on the business profile. The logo uploads straight away; Save profile keeps it. */
export function BrandFields({
  workspaceId,
  logo,
  colors: initialColors,
  disabled,
}: {
  workspaceId: string;
  logo: { path: string; url: string } | null;
  colors: string[];
  disabled: boolean;
}) {
  const [path, setPath] = useState(logo?.path ?? "");
  const [preview, setPreview] = useState(logo?.url ?? "");
  const [colors, setColors] = useState<string[]>(initialColors);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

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
    setPath(next);
    setPreview(logoUrl(next) ?? URL.createObjectURL(f));
  };

  return (
    <Card className="grid gap-5 p-5 sm:grid-cols-2">
      <div className="flex flex-col gap-0.5 sm:col-span-2">
        <h2 className="text-[13px] font-medium">Your brand</h2>
        <p className="text-xs text-fg-3">Used on your landing pages and emails so they look like you.</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium" id="logo-label">Logo</span>
        <input type="hidden" name="logo_path" value={path} />
        <div className="flex items-center gap-3">
          <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-surface-2 text-xs text-fg-3">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="Your logo" className="size-full object-contain" />
            ) : (
              "None"
            )}
          </div>
          <div className="flex flex-wrap gap-2">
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
                onClick={() => {
                  setPath("");
                  setPreview("");
                }}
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
        <legend className="mb-1.5 text-[13px] font-medium">Brand colours</legend>
        <div className="flex flex-wrap items-center gap-2">
          {colors.map((c, i) => (
            <span key={i} className="group flex items-center gap-1 rounded-md border border-line-2 bg-surface py-1 pl-1 pr-1.5 hover:border-line-3">
              <input
                type="color"
                name="brand_colors"
                value={c}
                disabled={disabled}
                aria-label={`Brand colour ${i + 1}`}
                onChange={(e) => setColors((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
                className="size-6 cursor-pointer rounded border-0 bg-transparent p-0"
              />
              <span className="font-mono text-xs text-fg-2">{c.toUpperCase()}</span>
              {!disabled ? (
                <button
                  type="button"
                  aria-label={`Remove colour ${c.toUpperCase()}`}
                  onClick={() => setColors((all) => all.filter((_, j) => j !== i))}
                  className="grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
                >
                  <IconX width={12} height={12} />
                </button>
              ) : null}
            </span>
          ))}
          {!disabled && colors.length < MAX_BRAND_COLORS ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => setColors((all) => [...all, all.length ? "#4d6043" : "#c3ef88"])}>
              <IconPlus /> Add colour
            </Button>
          ) : null}
        </div>
        <span className="text-xs text-fg-3">Up to {MAX_BRAND_COLORS}. Start with your main colour.</span>
      </fieldset>
    </Card>
  );
}
