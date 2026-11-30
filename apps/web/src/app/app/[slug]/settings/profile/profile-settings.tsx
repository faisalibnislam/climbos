"use client";

import { useId, useRef, useState } from "react";
import { removeMyAvatar, restoreGooglePhoto, saveMyName, saveMyTheme, saveMyTimeZone, setMyAvatar } from "@/app/user-settings-actions";
import { AutoFieldFrame, AutoText, SaveStatus, useAutosave } from "@/components/autosave";
import { Avatar } from "@/components/avatar";
import { Segmented } from "@/components/settings-controls";
import { TimeZonePicker } from "@/components/time-zone-picker";
import { Button, Card } from "@/components/ui";
import type { AutosaveState, SaveResult } from "@/lib/autosave";
import type { TimeZoneOption } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/client";
import { AVATAR_BUCKET, AVATAR_TYPES, avatarPath, MAX_AVATAR_BYTES, THEMES, type Theme } from "@/lib/user-settings";
import type { MyProfile } from "@/lib/me";

export function applyTheme(theme: Theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function ProfileSettings({ me, theme, timeZone, timeZones }: { me: MyProfile; theme: Theme; timeZone: string; timeZones: TimeZoneOption[] }) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card className="flex flex-col gap-5 p-5">
        <PhotoField me={me} />
        <AutoText
          label="Name"
          initial={me.full_name ?? ""}
          save={saveMyName}
          maxLength={80}
          autoComplete="name"
          hint="Shown to your teammates. Leave empty to use your Google name."
          validate={(v) => (v.trim().length > 80 ? "Keep your name under 80 characters." : null)}
        />
      </Card>
      <Card className="flex flex-col gap-5 p-5">
        <ThemeField initial={theme} />
        <TimeZoneField initial={timeZone} options={timeZones} />
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Language</span>
          <p className="text-[13px] text-fg-2">English</p>
          <span className="text-xs text-fg-3">More languages are coming.</span>
        </div>
      </Card>
    </div>
  );
}

function PhotoField({ me }: { me: MyProfile }) {
  const [person, setPerson] = useState(me);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<AutosaveState>({ status: "idle" });
  const retryRef = useRef<(() => void) | null>(null);
  const file = useRef<HTMLInputElement>(null);

  // Uploads and removals save at once; the status says how it went, with Retry on failure.
  const act = async (fn: () => Promise<SaveResult>, next: MyProfile) => {
    setBusy(true);
    setState({ status: "saving" });
    let r: SaveResult;
    try {
      r = await fn();
    } catch {
      r = { error: "Couldn't save" };
    }
    setBusy(false);
    if ("error" in r && r.error) {
      retryRef.current = () => void act(fn, next);
      setState({ status: "error", message: r.error });
      return;
    }
    setPerson(next);
    setState({ status: "saved" });
  };

  const [error, setError] = useState<string | null>(null);
  const upload = async (f: File | undefined) => {
    if (file.current) file.current.value = "";
    if (!f) return;
    setError(null);
    if (!(AVATAR_TYPES as readonly string[]).includes(f.type)) return setError("Upload a PNG, JPEG or WebP image.");
    if (f.size > MAX_AVATAR_BYTES) return setError("That photo is over 1 MB. Try a smaller one.");
    const path = avatarPath(me.id, f.type, crypto.randomUUID());
    if (!path) return setError("Upload a PNG, JPEG or WebP image.");
    setBusy(true);
    const { error: upError } = await createClient().storage.from(AVATAR_BUCKET).upload(path, f, { contentType: f.type, upsert: false, cacheControl: "31536000" });
    setBusy(false);
    if (upError) return setError("Your photo didn't upload. Try again.");
    await act(() => setMyAvatar(path), { ...person, avatar_path: path });
  };

  const hasPhoto = Boolean(person.avatar_path || person.avatar_url);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium" id="photo-label">
          Photo
        </span>
        <SaveStatus state={state} onRetry={() => retryRef.current?.()} />
      </div>
      <div className="flex items-center gap-4">
        <Avatar person={person} size={56} />
        <div className="flex flex-wrap gap-2">
          {/* TODO(ui-controls): swap to <FileDrop>. The native input stays hidden; the button opens it. */}
          <input
            ref={file}
            type="file"
            accept={AVATAR_TYPES.join(",")}
            aria-labelledby="photo-label"
            className="sr-only"
            tabIndex={-1}
            disabled={busy}
            onChange={(e) => void upload(e.target.files?.[0])}
          />
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => file.current?.click()}>
            {busy ? "Saving…" : hasPhoto ? "Change photo" : "Upload photo"}
          </Button>
          {hasPhoto ? (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void act(removeMyAvatar, { ...person, avatar_path: null, avatar_url: null })}>
              Remove
            </Button>
          ) : null}
          {person.avatar_path || !person.avatar_url ? (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void act(restoreGooglePhoto, { ...person, avatar_path: null, avatar_url: me.avatar_url })}>
              Use Google photo
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <span role="alert" className="text-xs text-red">
          {error}
        </span>
      ) : (
        <span className="text-xs text-fg-3">PNG, JPEG or WebP, up to 1 MB. A square photo works best.</span>
      )}
    </div>
  );
}

function ThemeField({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState(initial);
  const auto = useAutosave<Theme>({ initial, save: saveMyTheme });
  return (
    <AutoFieldFrame label="Theme" hint="System follows your device's light or dark setting." state={auto.state} onRetry={() => void auto.retry()}>
      <Segmented
        label="Theme"
        value={theme}
        options={THEMES}
        onChange={(t) => {
          setTheme(t);
          applyTheme(t);
          void auto.commit(t);
        }}
      />
    </AutoFieldFrame>
  );
}

function TimeZoneField({ initial, options }: { initial: string; options: TimeZoneOption[] }) {
  const id = useId();
  const [key, setKey] = useState(0);
  const [saved, setSaved] = useState(initial);
  const auto = useAutosave({ initial, save: saveMyTimeZone });
  const pick = async (v: string) => {
    await auto.commit(v);
    setSaved(v);
  };
  return (
    <AutoFieldFrame
      label="Time zone"
      htmlFor={id}
      hint={
        saved ? (
          <>
            Dates and times show in this time zone.{" "}
            <button
              type="button"
              className="text-sage underline underline-offset-2 hover:no-underline"
              onClick={() => {
                void pick("");
                setKey((k) => k + 1);
              }}
            >
              Use this browser&apos;s instead
            </button>
          </>
        ) : (
          "Following this browser's time zone. Pick one to use it everywhere."
        )
      }
      state={auto.state}
      onRetry={() => void auto.retry()}
    >
      <TimeZonePicker key={key} id={id} name="time_zone" options={options} defaultValue={saved} onChange={(v) => void pick(v)} />
    </AutoFieldFrame>
  );
}
