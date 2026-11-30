"use client";

import { useEffect, type ReactNode } from "react";

/** Inline error text under a field. */
export function FieldError({ children, id }: { children?: ReactNode; id?: string }) {
  if (!children) return null;
  return (
    <span id={id} role="alert" className="text-xs text-red">
      {children}
    </span>
  );
}

type Validatable = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** The plain-words message for a field the browser found invalid. */
export function validationMessage(el: Validatable): string {
  const v = el.validity;
  const input = el instanceof HTMLInputElement ? el : null;
  const type = input?.type ?? "";
  if (v.customError) return el.validationMessage;
  if (v.valueMissing) {
    if (el.dataset.missingMessage) return el.dataset.missingMessage;
    if (type === "checkbox") return "Tick this box to go on.";
    if (type === "radio") return "Choose one of these.";
    if (type === "file") return "Choose a file.";
    if (el instanceof HTMLSelectElement || el.getAttribute("aria-hidden") === "true") return "Choose an option.";
    return "Fill this in.";
  }
  if (v.typeMismatch) {
    if (type === "email") return "Enter an email address, like name@example.com.";
    if (type === "url") return "Enter a full web address, starting with https://.";
    return "Check the format.";
  }
  if (v.patternMismatch) return el.dataset.patternMessage ?? "Check the format.";
  if (v.tooShort && input) return `Use at least ${input.minLength} characters (now ${input.value.length}).`;
  if (v.tooLong && (input || el instanceof HTMLTextAreaElement)) return `Use ${(el as HTMLInputElement).maxLength} characters or fewer.`;
  if (v.rangeUnderflow && input) return `Use ${input.min} or more.`;
  if (v.rangeOverflow && input) return `Use ${input.max} or less.`;
  if (v.stepMismatch && input) return input.step === "1" || !input.step ? "Use a whole number." : `Use steps of ${input.step}.`;
  if (v.badInput) return type === "number" ? "Enter a number." : "Check this value.";
  return "Check this field.";
}

const BUBBLE_CLASS =
  "pointer-events-none absolute z-[85] max-w-72 rounded-chip border border-red/25 bg-red-soft px-2 py-1 text-xs font-medium leading-snug text-red shadow-sm";

/**
 * Replaces the browser's "Please fill out this field" bubbles everywhere.
 * Constraint checks (required, type=email, minlength, pattern…) still run and
 * still block the submit; this listener cancels the native bubble, marks the
 * field `aria-invalid`, focuses the first problem and shows the message in
 * the field's error slot (`Field` has one) or a small climbOS note under it.
 * Mounted once in UIProvider.
 */
export function FormValidation() {
  useEffect(() => {
    let focusedThisRound = false;
    const bubbles = new Map<Element, HTMLElement>();

    const removeBubble = (key: Element) => {
      bubbles.get(key)?.remove();
      bubbles.delete(key);
    };

    const onInvalid = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return;
      e.preventDefault();
      const control = el.closest("[data-ui-control]");
      const hidden = el.getAttribute("aria-hidden") === "true" || el.classList.contains("sr-only") || el.type === "hidden";
      const visible = ((hidden && control?.querySelector<HTMLElement>("[data-ui-trigger], [role='checkbox'], [role='radio'], label")) || (hidden && control) || el) as HTMLElement;
      const message = validationMessage(el);
      visible.setAttribute("aria-invalid", "true");

      const slot = (control ?? el).closest("[data-field]")?.querySelector<HTMLElement>("[data-field-error]");
      if (slot) {
        slot.textContent = message;
        slot.hidden = false;
      } else {
        removeBubble(visible);
        const r = visible.getBoundingClientRect();
        const b = document.createElement("div");
        b.className = BUBBLE_CLASS;
        b.setAttribute("role", "alert");
        b.textContent = message;
        b.style.left = `${Math.max(8, r.left + window.scrollX)}px`;
        b.style.top = `${r.bottom + window.scrollY + 4}px`;
        document.body.appendChild(b);
        bubbles.set(visible, b);
      }

      if (!focusedThisRound) {
        focusedThisRound = true;
        // One submit fires an invalid event per bad field in a row; focus only the first.
        setTimeout(() => {
          focusedThisRound = false;
        }, 0);
        (visible.matches("input, select, textarea, button, [tabindex]") ? visible : (visible.querySelector<HTMLElement>("button, input, [tabindex]") ?? visible)).focus({ preventScroll: false });
      }

      const clear = () => {
        visible.removeAttribute("aria-invalid");
        if (slot) {
          slot.hidden = true;
          slot.textContent = "";
        }
        removeBubble(visible);
        cleanup();
      };
      const target: Element = hidden && control ? control : el;
      const events = hidden ? ["pointerdown", "keydown"] : ["input", "change"];
      const cleanup = () => events.forEach((ev) => target.removeEventListener(ev, clear));
      events.forEach((ev) => target.addEventListener(ev, clear));
    };

    const onResize = () => {
      bubbles.forEach((b) => b.remove());
      bubbles.clear();
    };

    document.addEventListener("invalid", onInvalid, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("invalid", onInvalid, true);
      window.removeEventListener("resize", onResize);
      onResize();
    };
  }, []);
  return null;
}
