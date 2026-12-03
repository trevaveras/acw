// Checks a settings change against the catalog before it is sent. Datawrapper itself accepts any
// name silently (e.g. `barChart`, which does nothing; the real name is `showAsBar`), so this is
// where wrong names are caught.

import type { Json, Metadata } from "./api.ts";
import { confidence, COMPUTED, itemSchema, MAPS, setting, suggest, typeInfo, typesUsing, type Kind } from "./catalog.ts";

export interface Issue {
  level: "error" | "warning";
  path: string;
  message: string;
  suggestions?: string[];
}

export interface ValidationResult {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
}

/** Settings that only take effect together with another one (checked live 2026-12-01). */
const has = (p: Metadata, path: string[]) => getPath(p, path) !== undefined;
const PARTNERS: [(type: string, p: Metadata) => boolean, (p: Metadata) => boolean, { path: string; text: string }][] = [
  [(t, p) => t === "d3-scatter-plot" && typeof p.axes?.size === "string", (p) => p.visualize?.size === "dynamic", { path: "axes.size", text: 'sizing by a column also needs visualize.size: "dynamic" (unless already set on the chart)' }],
  [(t, p) => t === "d3-scatter-plot" && typeof p.axes?.shape === "string", (p) => p.visualize?.shape === "dynamic", { path: "axes.shape", text: 'shapes by a column also need visualize.shape: "dynamic" (unless already set on the chart)' }],
  [(t, p) => typeof p.axes?.color === "string", (p) => p.visualize?.["color-by-column"] === true && has(p, ["visualize", "color-category", "map"]), { path: "axes.color", text: "colouring by a column also needs visualize.color-by-column: true and a colour per value in visualize.color-category.map; without the map every point stays one colour (unless already set on the chart)" }],
];

const SECTIONS = new Set(["data", "describe", "visualize", "annotate", "publish", "axes", "custom"]);

const kindOf = (v: Json): Kind =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : (typeof v as Kind);

function isPlainObject(v: Json): v is { [k: string]: Json } {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** True if any catalog setting for the type starts with `path.` */
function hasChildren(type: string, path: string): boolean {
  const settings = typeInfo(type)?.settings ?? {};
  const prefix = `${path}.`;
  return Object.keys(settings).some((k) => k.startsWith(prefix));
}

function checkItem(type: string, container: string, item: Json, at: string, issues: Issue[]) {
  const schema = itemSchema(container, type);
  if (!schema?.defaults || !isPlainObject(item)) return;
  const walk = (value: { [k: string]: Json }, defaults: { [k: string]: Json }, path: string) => {
    for (const [k, v] of Object.entries(value)) {
      if (!(k in defaults)) {
        issues.push({
          level: "error",
          path: `${path}.${k}`,
          message: `"${k}" is not a field of a ${schema.what}. Known fields: ${Object.keys(defaults).join(", ")}`,
        });
      } else if (isPlainObject(v) && isPlainObject(defaults[k]) && Object.keys(defaults[k] as object).length) {
        walk(v, defaults[k] as { [k: string]: Json }, `${path}.${k}`);
      }
    }
  };
  walk(item, schema.defaults, at);
}

/**
 * Validates a metadata patch (the shape PATCH /charts/{id} takes) for a chart type.
 * Errors: names the type doesn't use, unknown sections, wrong fields inside items.
 * Warnings: value kind differs from the default's, settings only weakly evidenced, computed settings.
 */
export function validateMetadata(type: string, patch: Metadata): ValidationResult {
  const issues: Issue[] = [];
  const info = typeInfo(type);
  if (!info) {
    return { ok: false, errors: [{ level: "error", path: "type", message: `Unknown chart type "${type}"` }], warnings: [] };
  }
  if (!info.available) {
    issues.push({ level: "warning", path: "type", message: `"${type}" isn't available on the catalog's account (${info.plan ?? "plan unknown"}); settings are less certain.` });
  }

  const visit = (value: Json, path: string) => {
    if (MAPS.has(path)) {
      if (!isPlainObject(value)) {
        issues.push({ level: "error", path, message: `${path} must be an object keyed by column name or id` });
        return;
      }
      for (const [k, item] of Object.entries(value)) checkItem(type, path, item, `${path}.${k}`, issues);
      return;
    }
    const s = setting(type, path);
    if (s) {
      if (Array.isArray(value)) value.forEach((item, i) => checkItem(type, path, item, `${path}[${i}]`, issues));
      if (s.kind && value !== null && s.kind !== "null" && s.kind !== "map" && kindOf(value) !== s.kind) {
        const both = new Set([s.kind, kindOf(value)]);
        // numbers in strings are common and accepted by Datawrapper (e.g. colorscale rangeMin "0")
        if (!(both.has("number") && both.has("string"))) {
          issues.push({ level: "warning", path, message: `expected ${s.kind} (default ${JSON.stringify(s.default)}), got ${kindOf(value)}` });
        }
      }
      // dropdowns and radio buttons offer a fixed set of values; anything else is unusual
      if (s.values?.length && /select|radio/.test(s.control ?? "") && value !== null && typeof value !== "object" && !s.values.some((v) => String(v) === String(value))) {
        issues.push({ level: "warning", path, message: `the editor offers ${s.values.map((v) => JSON.stringify(v)).join(", ")}; got ${JSON.stringify(value)}` });
      }
      if (isPlainObject(value) && s.kind === "object" && hasChildren(type, path)) {
        for (const [k, v] of Object.entries(value)) visit(v, `${path}.${k}`);
      }
      if (COMPUTED.has(path)) issues.push({ level: "warning", path, message: "set by Datawrapper itself; usually not needed" });
      else if (confidence(s) === "weak") {
        issues.push({ level: "warning", path, message: "only weakly evidenced for this chart type (editor control, not seen on a chart yet)" });
      }
      return;
    }
    if (isPlainObject(value) && hasChildren(type, path)) {
      for (const [k, v] of Object.entries(value)) visit(v, `${path}.${k}`);
      return;
    }
    const others = typesUsing(path);
    issues.push({
      level: "error",
      path,
      message: others.length
        ? `"${type}" charts don't use ${path} (used by: ${others.slice(0, 6).join(", ")}${others.length > 6 ? ", …" : ""})`
        : `${path} isn't a Datawrapper setting known to the catalog`,
      suggestions: suggest(type, path),
    });
  };

  for (const [section, obj] of Object.entries(patch ?? {})) {
    if (!SECTIONS.has(section)) {
      issues.push({ level: "error", path: section, message: `"${section}" isn't a metadata section (${[...SECTIONS].join(", ")})` });
      continue;
    }
    if (section === "custom") continue; // free-form, for your own use
    if (section === "axes") {
      // data roles: which column plays which part (from the chart type's own definition)
      const roles = Object.keys(info.axes ?? {});
      for (const [role, v] of Object.entries((obj ?? {}) as Record<string, Json>)) {
        if (!roles.includes(role)) {
          issues.push({ level: "error", path: `axes.${role}`, message: `"${type}" charts have no "${role}" data role (roles: ${roles.join(", ") || "none"})` });
        } else if (v !== null && typeof v !== "string" && !(Array.isArray(v) && v.every((x) => typeof x === "string"))) {
          issues.push({ level: "error", path: `axes.${role}`, message: "a data role takes a column name (or a list of column names)" });
        }
      }
      continue;
    }
    if (!isPlainObject(obj as Json)) {
      issues.push({ level: "error", path: section, message: `${section} must be an object` });
      continue;
    }
    for (const [k, v] of Object.entries(obj)) visit(v, `${section}.${k}`);
  }

  for (const [when, needs, message] of PARTNERS) {
    if (when(type, patch) && !needs(patch)) issues.push({ level: "warning", path: message.path, message: message.text });
  }
  const formulas = (patch.describe?.["computed-columns"] ?? []) as { name?: string; formula?: string }[];
  if (Array.isArray(formulas)) {
    for (const f of formulas) {
      if (typeof f?.formula === "string" && /\b[A-Z][A-Za-z0-9_]*\b/.test(f.formula.replace(/"[^"]*"|'[^']*'/g, "")) && !/\b(FORMAT|ROUND|IF|AND|OR|NOT|MIN|MAX|SUM|ABS|LOG|SQRT|POW|DATE|YEAR|MONTH|DAY|TRUE|FALSE)\b/.test(f.formula)) {
        issues.push({ level: "warning", path: "describe.computed-columns", message: `formula "${f.formula}" uses capitalised names; formulas use lowercase column variables (see tooltipVariable), e.g. "Poverty rate (%)" → poverty_rate. A wrong name is stored but never drawn.` });
      }
    }
  }
  const errors = issues.filter((i) => i.level === "error");
  return { ok: errors.length === 0, errors, warnings: issues.filter((i) => i.level === "warning") };
}

/** Paths and values of every leaf in a patch (arrays and map entries count as leaves). */
export function leaves(patch: Metadata): { path: string[]; value: Json }[] {
  const out: { path: string[]; value: Json }[] = [];
  const walk = (v: Json, path: string[]) => {
    if (isPlainObject(v) && Object.keys(v).length && !MAPS.has(path.join("."))) {
      for (const [k, c] of Object.entries(v)) walk(c, [...path, k]);
    } else out.push({ path, value: v });
  };
  for (const [s, obj] of Object.entries(patch ?? {})) walk(obj as Json, [s]);
  return out;
}

export function getPath(obj: unknown, path: string[]): Json | undefined {
  let cur: unknown = obj;
  for (const p of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur as Json | undefined;
}

/** Deep equality for JSON values, treating map entries as subsets (Datawrapper may add fields). */
export function sameJson(sent: Json | undefined, got: Json | undefined): boolean {
  if (sent === got) return true;
  if (sent === null || got === null || sent === undefined || got === undefined) return false;
  if (Array.isArray(sent)) return Array.isArray(got) && sent.length === got.length && sent.every((v, i) => sameJson(v, got[i]));
  if (typeof sent === "object") {
    if (typeof got !== "object" || Array.isArray(got)) return false;
    return Object.entries(sent).every(([k, v]) => sameJson(v, (got as { [k: string]: Json })[k]));
  }
  // numbers sent as strings or vice versa
  return String(sent) === String(got);
}

/** Compares what was sent with what Datawrapper stored. */
export function readBack(patch: Metadata, stored: Metadata): { path: string; sent: Json; got: Json | undefined }[] {
  return leaves(patch)
    .filter(({ path, value }) => !sameJson(value, getPath(stored, path)))
    .map(({ path, value }) => ({ path: path.join("."), sent: value, got: getPath(stored, path) }));
}
