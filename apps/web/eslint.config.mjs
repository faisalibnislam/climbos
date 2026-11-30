import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/*
  No native browser UI in climbOS. Every dropdown, date, checkbox, dialog and
  tooltip uses the climbOS components in src/components/ui/ (see ui.tsx).
  Only those components, and the renderers of customers' published landing
  pages, may use the native elements underneath.
*/
const NATIVE_INPUT_TYPES = "date|time|datetime-local|month|week|checkbox|radio|file|number|range|color";
const nativeUi = [
  { selector: "JSXOpeningElement[name.name='select']", message: "Use <Select> (or <Combobox> for long lists) from @/components/ui, not a native <select>." },
  { selector: "JSXOpeningElement[name.name='details']", message: "Use <Disclosure> from @/components/ui, not <details>." },
  { selector: "JSXOpeningElement[name.name=/^(dialog|datalist)$/]", message: "Use the climbOS dialog (useConfirm / ConfirmDialog) or Combobox instead of a native <dialog> or <datalist>." },
  {
    selector: `JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'][value.value=/^(${NATIVE_INPUT_TYPES})$/]`,
    message:
      "Use the climbOS control instead of a native input of this type: DatePicker, TimePicker, DateTimePicker, Checkbox, RadioGroup/Radio, Switch, FileDrop, NumberInput, Slider or ColorPicker from @/components/ui.",
  },
  {
    // Any lowercase (DOM) element except <iframe>, where title names the frame for screen readers.
    selector: "JSXOpeningElement[name.name=/^(?!iframe$)[a-z]/] > JSXAttribute[name.name='title']",
    message: "Use <Tooltip content=…> from @/components/ui instead of a title attribute (keep aria-label on icon buttons).",
  },
];
const nativeDialogs = {
  globals: ["confirm", "alert", "prompt"].map((name) => ({
    name,
    message: name === "alert" ? "Use toast() from @/components/ui instead of alert()." : `Use useConfirm() from @/components/ui instead of ${name}().`,
  })),
  properties: ["confirm", "alert", "prompt"].map((property) => ({
    object: "window",
    property,
    message: property === "alert" ? "Use toast() from @/components/ui." : "Use useConfirm() from @/components/ui.",
  })),
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...nativeUi],
      "no-restricted-globals": ["error", ...nativeDialogs.globals],
      "no-restricted-properties": ["error", ...nativeDialogs.properties],
    },
  },
  {
    // The climbOS components themselves wrap the native elements.
    // Customers' published landing pages keep their native lead-form
    // checkboxes and FAQ <details>: they must work without JavaScript and
    // follow the customer's page styling, not the app's.
    files: ["src/components/ui/**", "src/components/landing/blocks.tsx", "src/components/landing/lead-form.tsx", "src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-globals": "off",
      "no-restricted-properties": "off",
    },
  },
  {
    // TEMPORARY, pending the native-UI sweep: these files are being rewritten
    // on other branches (settings, team, billing, connections, sidebar, plan,
    // ask, notifications, Make it happen runs, time zone picker). They still use native UI and
    // only warn. Sweep them after those branches merge, then delete this block.
    files: [
      "src/app/app/[[]slug]/settings/**",
      "src/app/app/[[]slug]/team/**",
      "src/app/app/[[]slug]/billing/**",
      "src/app/app/[[]slug]/connections/**",
      "src/app/app/[[]slug]/plan/**",
      "src/app/app/[[]slug]/runs/**",
      "src/app/app/[[]slug]/ask/**",
      "src/app/app/[[]slug]/notifications/**",
      "src/app/app/[[]slug]/sidebar.tsx",
      "src/app/app/[[]slug]/sidebar-frame.tsx",
      "src/app/app/[[]slug]/nav-links.tsx",
      "src/app/app/[[]slug]/workspace-switcher.tsx",
      "src/app/advisor-actions.ts",
      "src/components/time-zone-picker.tsx",
    ],
    rules: {
      "no-restricted-syntax": "warn",
      "no-restricted-globals": "warn",
      "no-restricted-properties": "warn",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
