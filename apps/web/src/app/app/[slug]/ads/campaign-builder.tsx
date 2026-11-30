"use client";

import { useState } from "react";
import {
  COPY_LIMITS,
  COUNTRIES,
  DAILY_OVERSPEND,
  META_CALL_TO_ACTIONS,
  OBJECTIVE_LABELS,
  PLATFORM_OBJECTIVES,
  buildUtmUrl,
  copyLength,
  defaultUtm,
  formatMoney,
  parseMoney,
  scheduledSpendMinor,
  utmQuery,
  type CopyField,
  type Objective,
} from "@climbos/ads";
import { saveCampaign } from "@/app/ads-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, Checkbox, DatePicker, Field, inputClass, NumberInput, Radio, RadioGroup, Select, textareaClass } from "@/components/ui";
import { checkCampaign, PLATFORM_SHORT, type AccountOption, type CampaignInput } from "@/lib/ads";

type Props = {
  slug: string;
  accounts: AccountOption[];
  monthlyCap: { minor: number; currency: string } | null;
  initial?: CampaignInput;
  /** The saved answers to the special ad category questions, when editing. */
  specialCategories?: Partial<Record<SpecialKey, "yes" | "no">>;
};

const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
const toDay = (iso: string | undefined, fallbackDays: number) =>
  (iso ? new Date(iso) : new Date(Date.now() + fallbackDays * 86_400_000)).toLocaleDateString("en-CA");
const major = (minor: number | undefined) => (minor && minor > 0 ? (minor / 100).toFixed(2) : "");

/** A textarea of one item per line, with a live length count against the platform's limit. */
function LinesField(props: { label: string; hint: string; value: string; onChange: (v: string) => void; platform: "meta" | "google"; field: CopyField; rows?: number }) {
  const limit = COPY_LIMITS[props.platform][props.field];
  const items = lines(props.value);
  return (
    <Field label={props.label} hint={props.hint}>
      <textarea className={textareaClass} rows={props.rows ?? 3} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      {limit && items.length ? (
        <ul className="mt-1 flex flex-col gap-0.5 text-meta">
          {items.map((t, i) => {
            const len = copyLength(props.platform, t);
            const tone = len > limit.max ? "text-red" : limit.recommended && len > limit.recommended ? "text-amber" : "text-fg-2";
            return (
              <li key={i} className={`flex justify-between gap-3 ${tone}`}>
                <span className="truncate">{t}</span>
                <span className="tnum">{len}/{limit.recommended ?? limit.max}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Field>
  );
}

const SPECIAL_CATEGORIES = [
  ["housing", "Is this ad about housing (homes for sale or rent, mortgages, home insurance)?"],
  ["employment", "Is it about jobs (job offers, internships, recruitment)?"],
  ["credit", "Is it about credit or financial products (loans, credit cards, financing)?"],
  ["social_issues", "Is it about social issues, elections or politics?"],
] as const;

type SpecialKey = (typeof SPECIAL_CATEGORIES)[number][0];

export function CampaignBuilder({ slug, accounts, monthlyCap, initial, specialCategories }: Props) {
  // An edit form: everything is kept in state, so it stays as it is after a save.
  const { state, form } = useActionForm<FormState>(saveCampaign, { resetOnSuccess: false });
  const [special, setSpecial] = useState<Partial<Record<SpecialKey, string>>>(() => ({ ...specialCategories }));
  const first = initial?.creatives[0];
  const [accountId, setAccountId] = useState(initial?.adAccountId ?? accounts[0]?.id ?? "");
  const account = accounts.find((a) => a.id === accountId);
  const platform = account?.platform ?? "meta";
  const currency = account?.currency ?? monthlyCap?.currency ?? "GBP";

  const [name, setName] = useState(initial?.name ?? "");
  const [objective, setObjective] = useState<Objective>(initial?.objective ?? "traffic");
  const [countries, setCountries] = useState<string[]>(initial?.audience.countries ?? ["GB"]);
  const [ageMin, setAgeMin] = useState(initial?.audience.ageMin ?? 18);
  const [ageMax, setAgeMax] = useState(initial?.audience.ageMax ?? 65);
  const [keywords, setKeywords] = useState((initial?.audience.keywords ?? []).map((k) => k.text).join("\n"));
  const [match, setMatch] = useState<"broad" | "phrase" | "exact">(initial?.audience.keywords?.[0]?.match ?? "phrase");
  const [headlines, setHeadlines] = useState((first?.headlines ?? []).join("\n"));
  const [descriptions, setDescriptions] = useState((first?.descriptions ?? []).join("\n"));
  const [primary, setPrimary] = useState((first?.primaryTexts ?? []).join("\n"));
  const [path1, setPath1] = useState(first?.paths?.[0] ?? "");
  const [path2, setPath2] = useState(first?.paths?.[1] ?? "");
  const [imageUrl, setImageUrl] = useState(first?.imageUrl ?? "");
  const [cta, setCta] = useState<string>(first?.callToAction ?? "LEARN_MORE");
  const [landing, setLanding] = useState(initial?.landingUrl ?? "");
  const [daily, setDaily] = useState(major(initial?.dailyBudgetMinor));
  const [cap, setCap] = useState(major(initial?.lifetimeCapMinor));
  const [startDay, setStartDay] = useState(toDay(initial?.startAt, 1));
  const [endDay, setEndDay] = useState(toDay(initial?.endAt, 31));

  const creative =
    platform === "google"
      ? { headlines: lines(headlines), descriptions: lines(descriptions), paths: [path1.trim(), path2.trim()] }
      : { headlines: lines(headlines), descriptions: lines(descriptions), primaryTexts: lines(primary), imageUrl: imageUrl.trim() || undefined, callToAction: cta as never };
  const startAt = startDay ? new Date(`${startDay}T00:00`).toISOString() : "";
  const endAt = endDay ? new Date(`${endDay}T23:59`).toISOString() : "";
  const input: CampaignInput = {
    id: initial?.id,
    adAccountId: accountId,
    name: name.trim(),
    objective,
    audience: {
      countries,
      ageMin,
      ageMax,
      keywords: platform === "google" ? lines(keywords).map((text) => ({ text, match })) : [],
    },
    creatives: [creative],
    landingUrl: landing.trim(),
    urlTags: name.trim() ? utmQuery(defaultUtm(platform, name.trim())) : "",
    dailyBudgetMinor: parseMoney(daily, currency) ?? 0,
    lifetimeCapMinor: parseMoney(cap, currency) ?? 0,
    startAt,
    endAt,
  };

  const check = checkCampaign(input, account, monthlyCap);
  let preview = "";
  try {
    preview = input.landingUrl && input.name ? buildUtmUrl(input.landingUrl, defaultUtm(platform, input.name)) : "";
  } catch {
    preview = "";
  }
  const worstDay = input.dailyBudgetMinor ? Math.ceil(input.dailyBudgetMinor * DAILY_OVERSPEND[platform]) : 0;
  const scheduled = input.dailyBudgetMinor && input.startAt && input.endAt ? scheduledSpendMinor(input.dailyBudgetMinor, new Date(input.startAt), new Date(input.endAt)) : 0;

  return (
    <form {...form} className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="payload" value={JSON.stringify(input)} />
      <div className="flex min-w-0 flex-col gap-section">
        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">Campaign</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">
              <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Spring sale" required />
            </Field>
            <Field label="Ad account">
              <Select
                aria-label="Ad account"
                value={accountId}
                onValueChange={setAccountId}
                options={accounts.map((a) => ({ value: a.id, label: `${PLATFORM_SHORT[a.platform]} · ${a.name} (${a.currency})` }))}
              />
            </Field>
            <Field label="Goal">
              <Select
                aria-label="Goal"
                value={objective}
                onValueChange={(v) => setObjective(v as Objective)}
                options={PLATFORM_OBJECTIVES[platform].map((o) => ({ value: o, label: OBJECTIVE_LABELS[o] }))}
              />
            </Field>
            <Field label="Landing page" hint={preview ? `Ads link to ${preview}` : "Where people go when they click. climbOS adds UTM tags."}>
              <input className={inputClass} value={landing} onChange={(e) => setLanding(e.target.value)} placeholder="https://" inputMode="url" />
            </Field>
          </div>
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-section-title">Special ad categories</h2>
          <p className="text-meta text-fg-2">
            Ad platforms have extra rules for these. climbOS can&apos;t run them yet, so answer each one.
          </p>
          {SPECIAL_CATEGORIES.map(([key, question]) => (
            <fieldset key={key} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui">
              <legend className="mb-1 w-full text-ui">{question}</legend>
              <RadioGroup
                name={`special_${key}`}
                value={special[key] ?? ""}
                onValueChange={(v) => setSpecial((a) => ({ ...a, [key]: v }))}
                required
                orientation="horizontal"
                aria-label={question}
              >
                <Radio value="no" label="No" />
                <Radio value="yes" label="Yes" />
              </RadioGroup>
            </fieldset>
          ))}
        </Card>

        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">Audience</h2>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5">
            <legend className="mb-1.5 text-meta font-medium text-fg-2">Countries</legend>
            {Object.entries(COUNTRIES).map(([code, c]) => (
              <label key={code} className="flex items-center gap-1.5 text-ui text-fg">
                <Checkbox
                  checked={countries.includes(code)}
                  onCheckedChange={(checked) => setCountries((cs) => (checked ? [...cs, code] : cs.filter((x) => x !== code)))}
                />
                {c.name}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Youngest">
              <NumberInput aria-label="Youngest" min={18} max={65} value={ageMin} onValueChange={(v) => setAgeMin(v ?? 0)} />
            </Field>
            <Field label="Oldest" hint="65 means 65 and over.">
              <NumberInput aria-label="Oldest" min={18} max={65} value={ageMax} onValueChange={(v) => setAgeMax(v ?? 0)} />
            </Field>
          </div>
          {platform === "google" ? (
            <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
              <Field label="Search keywords" hint="One per line. Ads show when people search for these.">
                <textarea className={textareaClass} rows={4} value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder={"oak dining table\nsolid wood table"} />
              </Field>
              <Field label="Match">
                <Select
                  aria-label="Match"
                  value={match}
                  onValueChange={(v) => setMatch(v as typeof match)}
                  options={[
                    { value: "phrase", label: "Phrase" },
                    { value: "exact", label: "Exact" },
                    { value: "broad", label: "Broad" },
                  ]}
                />
              </Field>
            </div>
          ) : null}
        </Card>

        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">Ad</h2>
          {platform === "meta" ? (
            <LinesField label="Primary text" hint="The text above the image. One version per line, up to 5." value={primary} onChange={setPrimary} platform="meta" field="primary_text" />
          ) : null}
          <LinesField
            label="Headlines"
            hint={platform === "google" ? "3 to 15, one per line, up to 30 characters each." : "One per line; Meta may cut off past 40 characters."}
            value={headlines}
            onChange={setHeadlines}
            platform={platform}
            field="headline"
            rows={platform === "google" ? 6 : 2}
          />
          <LinesField
            label="Descriptions"
            hint={platform === "google" ? "2 to 4, one per line, up to 90 characters each." : "Optional, shown under the headline in some places."}
            value={descriptions}
            onChange={setDescriptions}
            platform={platform}
            field="description"
          />
          {platform === "google" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Display path 1" hint={`${path1.length}/15`}>
                <input className={inputClass} value={path1} onChange={(e) => setPath1(e.target.value)} placeholder="tables" />
              </Field>
              <Field label="Display path 2" hint={`${path2.length}/15`}>
                <input className={inputClass} value={path2} onChange={(e) => setPath2(e.target.value)} placeholder="oak" />
              </Field>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
              <Field label="Image link" hint="An https link to a 1080×1080 image works everywhere.">
                <input className={inputClass} value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://" inputMode="url" />
              </Field>
              <Field label="Button">
                <Select
                  aria-label="Button"
                  value={cta}
                  onValueChange={setCta}
                  options={META_CALL_TO_ACTIONS.map((c) => ({ value: c, label: c.toLowerCase().replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()) }))}
                />
              </Field>
            </div>
          )}
        </Card>

        <Card className="flex flex-col gap-4 p-4">
          <h2 className="text-section-title">Budget and dates</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`Daily budget (${currency})`} hint={worstDay ? `${PLATFORM_SHORT[platform]} may spend up to ${formatMoney(worstDay, currency)} on a busy day.` : undefined}>
              <input className={inputClass} value={daily} onChange={(e) => setDaily(e.target.value)} inputMode="decimal" placeholder="20.00" />
            </Field>
            <Field label={`Total limit (${currency})`} hint="climbOS pauses the campaign before it spends more than this.">
              <input className={inputClass} value={cap} onChange={(e) => setCap(e.target.value)} inputMode="decimal" placeholder="300.00" />
            </Field>
            <Field label="Start">
              <DatePicker aria-label="Start" value={startDay} onValueChange={setStartDay} />
            </Field>
            <Field label="End">
              <DatePicker aria-label="End" value={endDay} onValueChange={setEndDay} />
            </Field>
          </div>
        </Card>
      </div>

      <aside className="flex flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-section-title">Before it can run</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-ui">
            <dt className="text-fg-2">Daily budget</dt>
            <dd className="tnum">{input.dailyBudgetMinor ? formatMoney(input.dailyBudgetMinor, currency) : "—"}</dd>
            <dt className="text-fg-2">Total limit</dt>
            <dd className="tnum">{input.lifetimeCapMinor ? formatMoney(input.lifetimeCapMinor, currency) : "—"}</dd>
            <dt className="text-fg-2">Budget × days</dt>
            <dd className="tnum">{scheduled ? formatMoney(scheduled, currency) : "—"}</dd>
            <dt className="text-fg-2">Monthly limit</dt>
            <dd className="tnum">{monthlyCap ? formatMoney(monthlyCap.minor, monthlyCap.currency) : "Not set"}</dd>
          </dl>
          {check.errors.length ? (
            <ul className="flex flex-col gap-1 text-meta text-red">
              {check.errors.slice(0, 8).map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-sage">Ready to send for approval.</p>
          )}
          {check.warnings.length ? (
            <ul className="flex flex-col gap-1 text-meta text-amber">
              {check.warnings.slice(0, 5).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <SubmitButton name="intent" value="save" variant="secondary">Save draft</SubmitButton>
            <SubmitButton name="intent" value="request" disabled={check.errors.length > 0}>Send for approval</SubmitButton>
          </div>
          <FormMessage state={state} idle="You approve the spend in Approvals. Changing anything afterwards cancels the request." />
        </Card>
      </aside>
    </form>
  );
}
