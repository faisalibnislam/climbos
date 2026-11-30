"use client";

import { useState, type ReactNode } from "react";
import { Segmented } from "@/components/ui/segmented";
import { Patterns } from "./patterns";
import {
  Button,
  Card,
  Checkbox,
  ColorPicker,
  Combobox,
  ContextMenu,
  DatePicker,
  DateTimePicker,
  Disclosure,
  DropdownMenu,
  Field,
  FileDrop,
  InfoTip,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  NumberInput,
  Pill,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Switch,
  Tabs,
  TimePicker,
  Tooltip,
  inputClass,
  toast,
  useConfirm,
} from "@/components/ui";

const kinds = [
  { value: "post", label: "Social post" },
  { value: "email", label: "Email" },
  { value: "blog", label: "Blog article", description: "Long-form, with a header image" },
  { value: "video", label: "Video", disabled: true },
];

const countries = ["United Kingdom", "United States", "Germany", "France", "Spain", "Italy", "Netherlands", "Sweden", "Norway", "Ireland", "Canada", "Australia", "New Zealand", "Japan", "Brazil", "Mexico"].map((c) => ({
  value: c.toLowerCase().replace(/\s+/g, "-"),
  label: c,
}));

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-3 border-b border-line py-4 last:border-0 md:grid-cols-[10rem_1fr] md:items-start">
      <p className="pt-1.5 text-meta font-medium text-fg-2">{label}</p>
      <div className="flex min-w-0 flex-wrap items-start gap-3">{children}</div>
    </div>
  );
}

export function Gallery() {
  const confirm = useConfirm();
  const [submitted, setSubmitted] = useState<string>("");
  const [theme, setTheme] = useState("system");
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 md:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-page-title">climbOS controls and patterns</h1>
          <p className="mt-1 text-body text-fg-2">Every control in each state, and the page patterns. Internal and development-only.</p>
        </div>
        <Segmented
          aria-label="Theme"
          value={theme}
          onValueChange={(t) => {
            setTheme(t);
            if (t === "system") delete document.documentElement.dataset.theme;
            else document.documentElement.dataset.theme = t;
          }}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
            { value: "system", label: "System" },
          ]}
        />
      </div>

      <h2 className="mt-8 text-title">Page patterns</h2>
      <Patterns />

      <h2 className="mt-8 text-title">Controls</h2>

      <Card className="mt-6 px-5">
        <Row label="Buttons and input">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Delete…</Button>
          <Button variant="destructive">Delete</Button>
          <Button disabled>Disabled</Button>
          <Button pending>Pending</Button>
          <input className={`${inputClass} w-48`} placeholder="Text input" />
        </Row>
        <Row label="Select">
          <Select options={kinds} placeholder="Choose a type" aria-label="Type" className="w-52" />
          <Select options={kinds} defaultValue="email" aria-label="Type" className="w-52" />
          <Select
            aria-label="Grouped"
            className="w-52"
            defaultValue="gbp"
            options={[
              { label: "Common", options: [{ value: "gbp", label: "GBP" }, { value: "usd", label: "USD" }] },
              { label: "Others", options: [{ value: "eur", label: "EUR" }, { value: "jpy", label: "JPY" }] },
            ]}
          />
          <Select options={kinds} defaultValue="post" size="sm" aria-label="Small" className="w-40" />
          <Select options={kinds} defaultValue="post" disabled aria-label="Disabled" className="w-40" />
        </Row>
        <Row label="Combobox">
          <Combobox options={countries} placeholder="Search countries" aria-label="Country" className="w-60" />
          <Combobox options={countries} defaultValue="germany" clearable aria-label="Country" className="w-60" />
        </Row>
        <Row label="Date and time">
          <DatePicker aria-label="Date" className="w-44" />
          <DatePicker aria-label="Date" defaultValue="2026-11-30" className="w-44" />
          <DatePicker aria-label="Bounded" defaultValue="2026-11-18" min="2026-11-10" max="2026-12-20" className="w-44" />
          <TimePicker aria-label="Time" defaultValue="14:30" className="w-28" />
          <DateTimePicker aria-label="Publish at" defaultValue="2026-12-01T09:00" className="w-80" />
        </Row>
        <Row label="Number">
          <NumberInput aria-label="Budget" defaultValue={250} className="w-32" />
          <NumberInput aria-label="Steps" defaultValue={3} min={1} max={9} stepper className="w-32" />
        </Row>
        <Row label="Slider and colour">
          <div className="w-60">
            <Slider aria-label="Visitors" defaultValue={20} min={-50} max={100} step={5} />
          </div>
          <ColorPicker aria-label="Theme colour" defaultValue="#4d6043" />
        </Row>
        <Row label="Tabs">
          <Tabs
            label="Add feedback"
            className="w-full max-w-md"
            tabs={[
              { value: "one", label: "Add one", content: <p className="text-ui text-fg-2">One piece of feedback at a time.</p> },
              { value: "many", label: "Import many", content: <p className="text-ui text-fg-2">Paste rows or drop a CSV.</p> },
            ]}
          />
        </Row>
        <Row label="Choices">
          <div className="flex flex-col gap-2">
            <Checkbox label="Unticked" />
            <Checkbox label="Ticked" defaultChecked />
            <Checkbox label="Mixed" indeterminate />
            <Checkbox label="Disabled" disabled />
            <Checkbox label="With a note" description="A second line in the muted colour." defaultChecked />
          </div>
          <RadioGroup
            defaultValue="delete"
            aria-label="People"
            options={[
              { value: "delete", label: "Delete them too" },
              { value: "keep", label: "Keep them, without a company" },
              { value: "off", label: "Disabled choice", disabled: true },
            ]}
          />
          <div className="flex flex-col gap-2">
            <Switch label="Off" />
            <Switch label="On" defaultChecked />
            <Switch label="Disabled" disabled />
          </div>
          <RadioGroup aria-label="Inline" orientation="horizontal" defaultValue="no">
            <Radio value="no" label="No" />
            <Radio value="yes" label="Yes" />
          </RadioGroup>
        </Row>
        <Row label="Menus">
          <DropdownMenu trigger={<Button variant="secondary">Actions</Button>}>
            <MenuGroup label="This deal">
              <MenuItem onClick={() => toast("Renamed")}>Rename</MenuItem>
              <MenuItem shortcut="⌘D">Duplicate</MenuItem>
              <MenuItem disabled>Archive</MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem tone="danger">Delete</MenuItem>
          </DropdownMenu>
          <ContextMenu
            className="grid h-16 w-56 place-items-center rounded-card border border-dashed border-line-3 text-meta text-fg-2"
            menu={
              <>
                <MenuItem>Open</MenuItem>
                <MenuItem>Copy link</MenuItem>
                <MenuSeparator />
                <MenuItem tone="danger">Remove</MenuItem>
              </>
            }
          >
            Right-click here
          </ContextMenu>
        </Row>
        <Row label="Feedback">
          <Button
            variant="danger"
            onClick={async () => {
              const ok = await confirm({ title: "Delete this workspace?", body: "Its leads, pages and history are removed for everyone. This can't be undone.", confirmLabel: "Delete workspace", destructive: true });
              toast(ok ? "Deleted" : "Kept", { tone: ok ? "success" : "neutral" });
            }}
          >
            Open a confirm
          </Button>
          <Button variant="secondary" onClick={() => toast("Saved", { tone: "success", description: "Your changes are live." })}>
            Success toast
          </Button>
          <Button variant="secondary" onClick={() => toast("Couldn't save", { tone: "error", description: "Check your connection and try again." })}>
            Error toast
          </Button>
          <Tooltip content="Copies the link to this page">
            <Button variant="ghost">Hover for a tooltip</Button>
          </Tooltip>
          <span className="inline-flex items-center gap-1.5 text-ui text-fg-2">
            Info tip <InfoTip>A short explanation of a term.</InfoTip>
          </span>
          <Pill>Coming soon</Pill>
          <Pill tone="good">In your plan</Pill>
          <Pill tone="warn">Medium effort</Pill>
        </Row>
        <Row label="Disclosure">
          <Disclosure summary={<span className="text-ui font-medium">Advanced options</span>} className="w-80" panelClassName="pt-2 text-ui text-fg-2">
            Hidden until opened. Fields inside still post with the form.
          </Disclosure>
          <Disclosure defaultOpen summary={<span className="text-ui font-medium">Open by default</span>} className="w-80" panelClassName="pt-2 text-ui text-fg-2">
            Shown straight away.
          </Disclosure>
        </Row>
        <Row label="File drop">
          <FileDrop name="file" accept=".csv,text/csv" typeHint="CSV" maxSize={5 * 1024 * 1024} hint="CSV up to 5 MB" className="w-80" />
          <FileDrop name="file2" compact accept="image/*" typeHint="image" label="Add an image" className="w-80" />
        </Row>
        <Row label="Form and validation">
          <form
            noValidate={false}
            className="grid w-full max-w-xl gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))));
            }}
          >
            <Field label="Name">
              <input name="name" required className={inputClass} />
            </Field>
            <Field label="Email">
              <input name="email" type="email" required className={inputClass} />
            </Field>
            <Field label="Type">
              <Select name="kind" options={kinds} placeholder="Choose a type" required />
            </Field>
            <Field label="Date">
              <DatePicker name="date" required />
            </Field>
            <Field label="Time">
              <TimePicker name="time" defaultValue="09:00" />
            </Field>
            <Field label="Budget">
              <NumberInput name="budget" defaultValue={100} min={0} />
            </Field>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Checkbox name="channels" value="email" label="Email" defaultChecked />
              <Checkbox name="channels" value="social" label="Social" />
              <Switch name="paused" label="Paused" />
            </div>
            <div className="flex items-center gap-3 sm:col-span-2">
              <Button type="submit">Submit</Button>
              <code className="min-w-0 break-all text-meta text-fg-2">{submitted}</code>
            </div>
          </form>
        </Row>
      </Card>
    </main>
  );
}
