// The settings catalog (built from Datawrapper's own code and live checks; see scripts/datawrapper-catalog/).

import catalogJson from "../catalog/catalog.json" with { type: "json" };
import editorDefaultsJson from "../catalog/editor-defaults.json" with { type: "json" };
import type { Json, Metadata } from "./api.ts";

export type Kind = "boolean" | "number" | "string" | "array" | "object" | "map" | "null";
export type Evidence = "editor-default" | "editor-control" | "renderer" | "editor-binding" | "item" | "computed" | "targeted";

export interface SettingInfo {
  default?: Json;
  kind?: Kind;
  sources: Evidence[];
  /** the editor's labels for the control(s) that write this setting, e.g. "refine: Show grid lines" */
  labels?: string[];
  /** values the editor's controls write (dropdowns, radio buttons, switches) */
  values?: Json[];
  /** editor control kind */
  control?: string;
  verified?: { stored?: boolean; renders?: boolean | null; note?: string };
}

export interface ChartTypeInfo {
  title: string;
  /** false: Datawrapper has the type but this catalog's account can't use it (see plan) */
  available: boolean;
  plan: string | null;
  namespace: string | null;
  axes: Record<string, { accepts?: string[]; multiple?: boolean; optional?: boolean }>;
  settings: Record<string, SettingInfo>;
}

export interface ItemSchema {
  what: string;
  types: string[];
  defaults: { [k: string]: Json } | null;
}

interface Catalog {
  builtAt: string;
  extractedAt: string;
  maps: string[];
  computed: string[];
  itemSchemas: Record<string, ItemSchema>;
  types: Record<string, ChartTypeInfo>;
}

export const catalog = catalogJson as unknown as Catalog;
const editorDefaults = editorDefaultsJson as unknown as Record<string, Metadata>;

export const MAPS = new Set(catalog.maps);
export const COMPUTED = new Set(catalog.computed);

export function chartTypes(): string[] {
  return Object.keys(catalog.types).sort();
}

export function typeInfo(type: string): ChartTypeInfo | undefined {
  return catalog.types[type];
}

export function setting(type: string, path: string): SettingInfo | undefined {
  return catalog.types[type]?.settings[path];
}

/** The chart types that use a setting path. */
export function typesUsing(path: string): string[] {
  return chartTypes().filter((t) => catalog.types[t].settings[path]);
}

/** Item schema for a per-item container path, e.g. "visualize.columns" or "visualize.text-annotations". */
export function itemSchema(containerPath: string, type?: string): ItemSchema | undefined {
  for (const [p, s] of Object.entries(catalog.itemSchemas)) {
    if (p.replace(/\.\*$|\[\]$/, "") === containerPath && (!type || s.types.includes(type))) return s;
  }
  return undefined;
}

/** A fresh copy of the settings the Datawrapper editor writes for a new chart of this type. */
export function editorDefaultsFor(type: string): Metadata | undefined {
  const d = editorDefaults[type];
  return d ? (JSON.parse(JSON.stringify(d)) as Metadata) : undefined;
}

/** Confidence in a setting for a type: "confirmed" (seen on a real chart or verified live), "likely", "weak". */
export function confidence(s: SettingInfo): "confirmed" | "likely" | "weak" {
  if (s.verified?.stored || s.sources.includes("editor-default") || s.sources.includes("editor-control")) return "confirmed";
  if (s.sources.includes("renderer") || s.sources.includes("item")) return "likely";
  return "weak";
}

/** Closest setting names for a type (for "did you mean" messages). */
export function suggest(type: string, path: string, limit = 3): string[] {
  const names = Object.keys(catalog.types[type]?.settings ?? {});
  const leaf = path.split(".").pop()!.toLowerCase();
  return names
    .map((n) => ({ n, d: Math.min(distance(n.toLowerCase(), path.toLowerCase()), distance(n.split(".").pop()!.toLowerCase(), leaf) + 1) }))
    .filter((x) => x.d <= Math.max(3, Math.floor(leaf.length / 2)))
    .sort((a, b) => a.d - b.d || a.n.localeCompare(b.n))
    .slice(0, limit)
    .map((x) => x.n);
}

function distance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
