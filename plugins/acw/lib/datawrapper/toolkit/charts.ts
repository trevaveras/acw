// High-level chart operations: every change is validated against the catalog first, sent, then
// read back so silent drops are caught. Nothing here publishes (see publish.ts) or deletes.

import type { ChartCreate, DwApi, DwChartInfo, ExportOptions, Json, Metadata } from "./api.ts";
import { editorDefaultsFor, itemSchema, typeInfo } from "./catalog.ts";
import { readBack, validateMetadata, type Issue } from "./validate.ts";
import markerExample from "../catalog/locator-marker.example.json" with { type: "json" };

export class ValidationError extends Error {
  readonly issues: Issue[];
  constructor(issues: Issue[]) {
    super(`Settings rejected:\n${issues.map((i) => `  ${i.path}: ${i.message}${i.suggestions?.length ? ` (did you mean ${i.suggestions.join(", ")}?)` : ""}`).join("\n")}`);
    this.issues = issues;
  }
}

export interface ChangeReport {
  chart: DwChartInfo;
  warnings: Issue[];
  /** settings Datawrapper didn't store as sent */
  notStored: { path: string; sent: Json; got: Json | undefined }[];
}

export type Rows = Record<string, string | number | boolean | null | undefined>[];

/** RFC 4180 CSV from rows (columns from the first row, in order). */
export function toCsv(rows: Rows, columns?: string[]): string {
  if (!rows.length) return columns ? columns.map(cell).join(",") + "\n" : "";
  const cols = columns ?? Object.keys(rows[0]);
  return [cols.map(cell).join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n") + "\n";
}
function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function assertValid(type: string, metadata: Metadata | undefined, strict: boolean): Issue[] {
  if (!metadata) return [];
  const result = validateMetadata(type, metadata);
  if (!result.ok && strict) throw new ValidationError(result.errors);
  return [...result.errors, ...result.warnings];
}

export interface CreateOptions extends Omit<ChartCreate, "metadata"> {
  metadata?: Metadata;
  /** CSV text or rows */
  data?: string | Rows;
  /** JSON data (locator maps) */
  jsonData?: unknown;
  /** reject unknown settings (default true) */
  strict?: boolean;
}

export async function createChart(api: DwApi, o: CreateOptions): Promise<ChangeReport> {
  if (!typeInfo(o.type)) throw new ValidationError([{ level: "error", path: "type", message: `Unknown chart type "${o.type}"` }]);
  const warnings = assertValid(o.type, o.metadata, o.strict ?? true);
  const { data, jsonData, strict: _strict, ...body } = o;
  void _strict;
  const created = await api.createChart(body);
  if (data !== undefined) await api.setData(created.id, typeof data === "string" ? data : toCsv(data));
  if (jsonData !== undefined) await api.setJsonData(created.id, jsonData);
  const chart = await api.getChart(created.id);
  return { chart, warnings, notStored: o.metadata ? readBack(o.metadata, chart.metadata) : [] };
}

export interface UpdateOptions {
  title?: string;
  type?: string;
  theme?: string;
  language?: string;
  folderId?: number;
  metadata?: Metadata;
  data?: string | Rows;
  jsonData?: unknown;
  strict?: boolean;
}

/** Changes a chart: settings are deep-merged (PATCH), data replaced. Returns what didn't stick. */
export async function updateChart(api: DwApi, id: string, o: UpdateOptions): Promise<ChangeReport> {
  const current = await api.getChart(id);
  const type = o.type ?? current.type;
  const warnings = assertValid(type, o.metadata, o.strict ?? true);
  const body: Record<string, unknown> = {};
  for (const k of ["title", "type", "theme", "language", "folderId", "metadata"] as const) if (o[k] !== undefined) body[k] = o[k];
  if (Object.keys(body).length) await api.updateChart(id, body);
  if (o.data !== undefined) await api.setData(id, typeof o.data === "string" ? o.data : toCsv(o.data));
  if (o.jsonData !== undefined) await api.setJsonData(id, o.jsonData);
  const chart = await api.getChart(id);
  return { chart, warnings, notStored: o.metadata ? readBack(o.metadata, chart.metadata) : [] };
}

/** Starts a chart from the settings the Datawrapper editor would write for this type, plus overrides. */
export function templateFor(type: string, overrides: Metadata = {}): Metadata {
  const base = editorDefaultsFor(type) ?? {};
  // computed sizes and data-specific state from the sample chart don't belong in a template
  delete base.publish?.["embed-width"];
  delete base.publish?.["embed-height"];
  delete base.publish?.["chart-height"];
  delete base.data?.changes;
  // data roles name the sample data's columns (e.g. axes.column "2023"): never part of a template
  delete base.axes;
  return deepMerge(base, overrides) as Metadata;
}

export function deepMerge(a: Json | undefined, b: Json | undefined): Json {
  if (b === undefined) return a ?? null;
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const out: { [k: string]: Json } = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = deepMerge(a[k], v);
    return out;
  }
  return b;
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * A text annotation with the drawing code's defaults filled in. Position is in data coordinates:
 * a value on number/date axes, but on category axes (bar and column charts) the category's
 * index, 0 = first. A category *name* is stored but never drawn (checked live 2026-11-30).
 */
export function textAnnotation(o: { x: Json; y: Json; text: string } & Record<string, Json>): { [k: string]: Json } {
  const { x, y, ...rest } = o;
  const defaults = itemSchema("visualize.text-annotations")?.defaults ?? {};
  return deepMerge({ ...defaults, id: newId() }, { ...rest, position: { x, y } }) as { [k: string]: Json };
}

/** A range (display "range") or line (display "line") annotation on the x or y axis. */
export function rangeAnnotation(o: {
  axis: "x" | "y";
  from: Json;
  to?: Json;
  display?: "range" | "line";
  [k: string]: Json | undefined;
}): { [k: string]: Json } {
  const { axis, from, to, display, ...rest } = o;
  const defaults = itemSchema("visualize.range-annotations")?.defaults ?? {};
  const position: { [k: string]: Json } = axis === "x" ? { x0: from, x1: to ?? from } : { y0: from, y1: to ?? from };
  return deepMerge({ ...defaults, id: newId() }, { ...(rest as { [k: string]: Json }), type: axis, display: display ?? (to === undefined ? "line" : "range"), position }) as {
    [k: string]: Json;
  };
}

/**
 * A locator-map point marker, based on a marker the Datawrapper editor created (Boston, recorded
 * 2026-12-01). Locator maps keep markers as JSON data: setJsonData(id, { markers: [...] }).
 * Coordinates are [longitude, latitude]. Override any field, e.g. { markerColor: "#c00", tooltip: { enabled: true, text: "…" } }.
 */
export function pointMarker(o: { lon: number; lat: number; title: string } & Record<string, Json>): { [k: string]: Json } {
  const { lon, lat, title, ...rest } = o;
  const base = JSON.parse(JSON.stringify(markerExample.markers[0])) as { [k: string]: Json };
  delete base.wikidata;
  return deepMerge({ ...base, id: newId(), name: "", title, coordinates: [lon, lat], orgLatLng: [lon, lat] }, rest as { [k: string]: Json }) as { [k: string]: Json };
}

/** Number format for one data column (Check & Describe step). */
export function columnFormat(
  column: string,
  o: { type?: "auto" | "text" | "number" | "date"; ignore?: boolean; numberFormat?: string; divisor?: number; prepend?: string; append?: string },
): Metadata {
  const f: { [k: string]: Json } = {};
  if (o.type) f.type = o.type;
  if (o.ignore !== undefined) f.ignore = o.ignore;
  if (o.numberFormat) f["number-format"] = o.numberFormat;
  if (o.divisor !== undefined) f["number-divisor"] = o.divisor;
  if (o.prepend !== undefined) f["number-prepend"] = o.prepend;
  if (o.append !== undefined) f["number-append"] = o.append;
  return { data: { "column-format": { [column]: f } } };
}

/** A PNG preview of the current draft (not published). */
export function preview(api: DwApi, id: string, o: ExportOptions = {}): Promise<Uint8Array> {
  return api.export(id, "png", { zoom: 1, ...o });
}

/**
 * The variable name a data column gets in tooltip templates ({{ name }}), e.g.
 * "Poverty rate (%)" → "poverty_rate", "Margin of error (± pts)" → "margin_of_error_pts".
 * Rule confirmed on a published map 2026-12-01: lowercase, every run of other characters becomes
 * one underscore, leading/trailing underscores dropped. Map tooltips also accept the editor's
 * placeholders %REGION_NAME% and %REGION_VALUE%. Formatting: {{ FORMAT(name, "0,0") }}.
 */
export function tooltipVariable(column: string): string {
  return column
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** True if a CSV's first column holds only four-digit years (Datawrapper reads such a column as dates). */
export function firstColumnIsYears(csv: string): boolean {
  const rows = csv.trim().split(/\r?\n/).slice(1);
  const values = rows.map((r) => r.split(/[,;\t]/)[0]?.trim().replace(/^"|"$/g, "")).filter(Boolean);
  return values.length > 0 && values.every((v) => /^\d{4}$/.test(v));
}

const YEAR_AXIS_TYPES = new Set(["d3-lines", "d3-area", "multiple-lines"]);

/**
 * Settings for a chart whose x axis is years: show "2015, 2016" instead of Datawrapper's automatic
 * month ticks ("Jan, Apr, Jul…"), which it uses for yearly data read as dates.
 */
export function yearAxisDefaults(type: string, csv: string): Metadata {
  return YEAR_AXIS_TYPES.has(type) && firstColumnIsYears(csv) ? { visualize: { "x-grid-format": "YYYY" } } : {};
}

/**
 * Datawrapper reads a column of years as dates, so a position given as the number 2022 is stored
 * but never drawn (seen live 2026-12-01); the date "2022-01-01" is drawn.
 */
export function yearPosition(x: Json, yearAxis: boolean): Json {
  if (!yearAxis) return x;
  const s = String(x).trim();
  return /^\d{4}$/.test(s) ? `${s}-01-01` : x;
}
