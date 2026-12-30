// Short builders for the strict JSON schemas Claude's tools and reports use: every field is required.
import { ids, text } from "./types.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Schema = { [key: string]: Json };

export const object = (properties: Record<string, Schema>): Schema => ({ type: "object", properties, required: Object.keys(properties).sort(), additionalProperties: false });
export const string = (description: string): Schema => ({ type: "string", description });
export const integer = (description: string): Schema => ({ type: "integer", description });
export const number = (description: string): Schema => ({ type: "number", description });
export const boolean = (description: string): Schema => ({ type: "boolean", description });
export const array = (items: Schema, description: string): Schema => ({ type: "array", items, description });
export const choice = (kind: keyof typeof text.titles, description: string): Schema => ({ type: "string", enum: ids(kind), description });

/** Checks a value against the small part of JSON Schema that climbOS uses. Returns what is wrong, or null. */
export function problem(v: unknown, schema: Schema, path: string): string | null {
  const allowed = schema.enum as Json[] | undefined;
  if (allowed && !allowed.includes(v as Json)) return `${path} must be one of: ${allowed.join(", ")}.`;
  switch (schema.type) {
    case "object": {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return `${path} must be an object.`;
      const o = v as Record<string, unknown>;
      for (const key of (schema.required as string[] | undefined) ?? []) if (o[key] === undefined) return `${path}.${key} is missing.`;
      for (const [key, s] of Object.entries((schema.properties as Record<string, Schema>) ?? {})) {
        const p = Object.hasOwn(o, key) && o[key] !== undefined ? problem(o[key], s, `${path}.${key}`) : null;
        if (p) return p;
      }
      return null;
    }
    case "array":
      if (!Array.isArray(v)) return `${path} must be a list.`;
      for (const [n, x] of v.entries()) { const p = schema.items ? problem(x, schema.items as Schema, `${path}[${n}]`) : null; if (p) return p; }
      return null;
    case "string": return typeof v === "string" ? null : `${path} must be text.`;
    case "integer": return typeof v === "number" && Number.isFinite(v) ? null : `${path} must be a whole number.`;
    case "boolean": return typeof v === "boolean" ? null : `${path} must be true or false.`;
    default: return null;
  }
}
