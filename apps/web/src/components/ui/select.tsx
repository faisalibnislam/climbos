"use client";

import { Select as Base } from "@base-ui/react/select";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { groupLabelClass, itemClass, layerClass, popupClass, separatorClass, triggerClass, triggerIconClass, type ControlSize } from "./styles";
import { IconCheck, IconChevronDown } from "@/components/icons";

export type SelectOption = {
  value: string;
  label: ReactNode;
  /** A second, muted line under the label. */
  description?: ReactNode;
  disabled?: boolean;
  /** Text used for type-ahead when `label` isn't a plain string. */
  textValue?: string;
};
export type SelectGroup = { label: string; options: SelectOption[] };

function isGroup(o: SelectOption | SelectGroup): o is SelectGroup {
  return (o as SelectGroup).options !== undefined;
}

export type SelectProps = {
  /** Submitted with the form, like a native select's name. */
  name?: string;
  options: (SelectOption | SelectGroup)[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Shown when nothing is chosen. */
  placeholder?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  /** Submit the surrounding form as soon as a choice is made (for filter bars). */
  autoSubmit?: boolean;
  size?: ControlSize;
  id?: string;
  form?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Classes for the wrapper; use it for width (`w-40`, `max-w-44`). */
  className?: string;
  triggerClassName?: string;
};

/**
 * A single-choice dropdown in the climbOS style. Keyboard and screen reader
 * behaviour come from Base UI (type-ahead, arrows, Home/End, Escape, focus
 * return). With `name`, the value is posted in the form's FormData through a
 * hidden input, so server actions keep working unchanged.
 */
export function Select({
  name,
  options,
  value: controlled,
  defaultValue,
  onValueChange,
  placeholder = "Choose…",
  required,
  disabled,
  autoSubmit,
  size = "md",
  id,
  form,
  className = "",
  triggerClassName = "",
  ...aria
}: SelectProps) {
  const flat = useMemo(() => options.flatMap((o) => (isGroup(o) ? o.options : [o])), [options]);
  const labels = useMemo(() => new Map(flat.map((o) => [o.value, o.label])), [flat]);
  // A value with no matching option (often "" for "pick one") shows the placeholder.
  const known = (v: string | undefined | null) => (v != null && labels.has(v) ? v : null);
  const [inner, setInner] = useState<string | null>(() => known(defaultValue));
  const current = controlled !== undefined ? known(controlled) : inner;
  const input = useRef<HTMLInputElement>(null);
  const submitNext = useRef(false);

  useEffect(() => {
    if (!submitNext.current) return;
    submitNext.current = false;
    input.current?.form?.requestSubmit();
  }, [current]);

  return (
    <div className={`min-w-0 ${className}`} data-ui-control="">
      <Base.Root
        name={name}
        id={id}
        form={form}
        value={current}
        onValueChange={(v) => {
          const next = (v as string | null) ?? "";
          if (controlled === undefined) setInner(next);
          if (autoSubmit) submitNext.current = true;
          onValueChange?.(next);
        }}
        required={required}
        disabled={disabled}
        inputRef={input}
        modal={false}
      >
        <Base.Trigger className={triggerClass(size, triggerClassName)} data-ui-trigger="" {...aria}>
          <Base.Value className="min-w-0 flex-1 truncate data-[placeholder]:text-fg-3">
            {(v: string | null) => (v != null && labels.has(v) ? labels.get(v) : placeholder)}
          </Base.Value>
          <Base.Icon className="flex">
            <IconChevronDown className={triggerIconClass} />
          </Base.Icon>
        </Base.Trigger>
        <Base.Portal>
          <Base.Positioner className={layerClass} sideOffset={4} alignItemWithTrigger={false} collisionPadding={8}>
            <Base.Popup className={`${popupClass} min-w-[var(--anchor-width)] max-w-[min(28rem,var(--available-width))]`}>
              <Base.List className="max-h-[min(20rem,var(--available-height))] overflow-y-auto p-1 outline-none">
                {options.map((o, i) =>
                  isGroup(o) ? (
                    <Base.Group key={`g-${o.label}`}>
                      {i > 0 ? <Base.Separator className={separatorClass} /> : null}
                      <Base.GroupLabel className={groupLabelClass}>{o.label}</Base.GroupLabel>
                      {o.options.map((opt) => (
                        <Option key={opt.value} {...opt} />
                      ))}
                    </Base.Group>
                  ) : (
                    <Option key={o.value} {...o} />
                  ),
                )}
              </Base.List>
            </Base.Popup>
          </Base.Positioner>
        </Base.Portal>
      </Base.Root>
    </div>
  );
}

function Option({ value, label, description, disabled, textValue }: SelectOption) {
  return (
    <Base.Item value={value} disabled={disabled} label={textValue ?? (typeof label === "string" ? label : undefined)} className={`${itemClass} pr-8`}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <Base.ItemText className="truncate">{label}</Base.ItemText>
        {description ? <span className="text-xs text-fg-2">{description}</span> : null}
      </span>
      <Base.ItemIndicator className="absolute right-2 top-1/2 flex -translate-y-1/2 text-sage">
        <IconCheck />
      </Base.ItemIndicator>
    </Base.Item>
  );
}
