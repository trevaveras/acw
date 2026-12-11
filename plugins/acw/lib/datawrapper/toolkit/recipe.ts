// Chart recipes: everything needed to rebuild a chart, taken from the chart itself.
// A recipe is the chart type, title, the settings that differ from the editor's defaults for that
// type, and the data. From a recipe you can recreate the chart (same style, optionally new data)
// or export a script that does it with this toolkit, to keep in a repo and rerun.

import type { DwApi, DwChartInfo, Json, Metadata } from "./api.ts";
import { COMPUTED, editorDefaultsFor } from "./catalog.ts";
import { createChart, type ChangeReport } from "./charts.ts";

export interface Recipe {
  recipe: 1;
  type: string;
  title: string;
  language?: string;
  theme?: string;
  /** settings that differ from the Datawrapper editor's defaults for this type */
  metadata: Metadata;
  /** CSV data (omitted when larger than maxCsvBytes; then `dataNote` says so) */
  csv?: string;
  dataNote?: string;
  /** where it came from */
  fromChart?: string;
  createdAt: string;
}

// Written by Datawrapper itself or tied to one chart: never part of a recipe.
const SKIP = new Set([...COMPUTED, "publish.embed-codes", "visualize.sharing.url", "visualize.chart-type-set", "visualize.map-type-set"]);

const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === "object" && !Array.isArray(v);

/** The settings of `metadata` that differ from `defaults` (arrays and values compared whole). */
export function settingsDiff(metadata: Metadata, defaults: Metadata): Metadata {
  const walk = (v: Json | undefined, d: Json | undefined, path: string): Json | undefined => {
    if (SKIP.has(path)) return undefined;
    if (isObj(v)) {
      const out: Record<string, Json> = {};
      for (const [k, x] of Object.entries(v)) {
        const r = walk(x, isObj(d) ? d[k] : undefined, path ? `${path}.${k}` : k);
        if (r !== undefined) out[k] = r;
      }
      return Object.keys(out).length ? out : undefined;
    }
    return JSON.stringify(v) === JSON.stringify(d) ? undefined : (v ?? null);
  };
  return (walk(metadata as unknown as Json, defaults as unknown as Json, "") ?? {}) as Metadata;
}

export function recipeFromChart(chart: DwChartInfo, csv: string, o: { maxCsvBytes?: number } = {}): Recipe {
  const max = o.maxCsvBytes ?? 200_000;
  const big = csv.length > max;
  return {
    recipe: 1,
    type: chart.type,
    title: chart.title,
    language: chart.language || undefined,
    theme: chart.theme || undefined,
    metadata: settingsDiff(chart.metadata, editorDefaultsFor(chart.type) ?? {}),
    ...(big ? { dataNote: `Data not included (${Math.round(csv.length / 1000)} kB); supply it when rebuilding.` } : { csv }),
    fromChart: chart.id,
    createdAt: new Date().toISOString(),
  };
}

/** Creates a new chart from a recipe: same type and settings, optionally new data and title. */
export async function createFromRecipe(api: DwApi, recipe: Recipe, o: { csv?: string; title?: string; folderId?: number } = {}): Promise<ChangeReport> {
  const csv = o.csv ?? recipe.csv;
  if (!csv) throw new Error("This recipe has no data; pass csv.");
  // Settings came from a real chart, so names the catalog doesn't know yet are reported, not refused.
  return createChart(api, {
    type: recipe.type,
    title: o.title ?? recipe.title,
    language: recipe.language,
    theme: recipe.theme,
    folderId: o.folderId,
    metadata: recipe.metadata,
    data: csv,
    strict: false,
  });
}

/** A runnable script (this repo's toolkit) that rebuilds the chart from a CSV file. */
export function recipeScript(recipe: Recipe, o: { csvPath?: string; scriptName?: string } = {}): string {
  const csvPath = o.csvPath ?? "workspace/data/clean/CHANGE-ME.csv";
  const r = { ...recipe, csv: undefined };
  return `// Rebuilds Datawrapper chart ${recipe.fromChart ?? ""} ("${recipe.title.replace(/"/g, "'")}") from a recipe.
// Run: DATAWRAPPER_ACCESS_TOKEN=… node --experimental-strip-types --no-warnings ${o.scriptName ?? "workspace/scripts/rebuild-chart.ts"}
// Creates a NEW unpublished chart with the same type and settings, using the CSV below.
import { readFileSync } from "node:fs";
import { createFromRecipe, dwApi, type Recipe } from "../../src/lib/datawrapper/toolkit/index.ts";

const recipe: Recipe = ${JSON.stringify(r, null, 2)};

const api = dwApi(process.env.DATAWRAPPER_ACCESS_TOKEN ?? "");
const csv = readFileSync(${JSON.stringify(csvPath)}, "utf8");
const { chart, warnings, notStored } = await createFromRecipe(api, recipe, { csv });
console.log(\`Created \${chart.id}: https://app.datawrapper.de/edit/\${chart.id}/visualize\`);
for (const w of warnings) console.log(\`  note: \${w.path}: \${w.message}\`);
if (notStored.length) console.log("  not stored:", notStored);
`;
}

// ---- what changed between two versions ----------------------------------------------------------

const ANNOTATIONS: Record<string, string> = { "visualize.text-annotations": "note", "visualize.range-annotations": "highlighted range" };
const short = (v: Json | undefined) => {
  const t = v === undefined ? "(not set)" : JSON.stringify(v);
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};

/**
 * The settings that changed from one version's metadata to the next, as readable lines
 * ("visualize.colorscale.rangeMax: (not set) → 20"). Records written by acw and the connector
 * (custom.*) and values Datawrapper computes are left out; notes and ranges are counted.
 */
export function settingsChanges(prev: Metadata, next: Metadata, limit = 12): string[] {
  const out: string[] = [];
  const walk = (a: Json | undefined, b: Json | undefined, path: string) => {
    if (SKIP.has(path) || path === "custom" || path.startsWith("custom.") || path === "publish" || path.startsWith("publish.")) return;
    if (ANNOTATIONS[path]) {
      const n = (x: Json | undefined) => (Array.isArray(x) ? x.length : 0);
      if (JSON.stringify(a ?? []) !== JSON.stringify(b ?? [])) {
        const w = ANNOTATIONS[path];
        out.push(n(a) === n(b) ? `${w}s edited (${n(b)})` : `${w}s: ${n(a)} → ${n(b)}`);
      }
      return;
    }
    if (isObj(a) || isObj(b)) {
      const keys = new Set([...Object.keys(isObj(a) ? a : {}), ...Object.keys(isObj(b) ? b : {})]);
      for (const k of keys) walk(isObj(a) ? a[k] : undefined, isObj(b) ? b[k] : undefined, path ? `${path}.${k}` : k);
      return;
    }
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) out.push(`${path}: ${short(a)} → ${short(b)}`);
  };
  walk(prev as unknown as Json, next as unknown as Json, "");
  return out.length > limit ? [...out.slice(0, limit), `and ${out.length - limit} more`] : out;
}
