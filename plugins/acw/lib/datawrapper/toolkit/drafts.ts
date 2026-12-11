// First-draft settings inferred from the data itself: number formats from column names and values,
// which columns to draw (not ranks, codes or margins of error), value labels, and for maps the key
// and value columns, codes typed as text and a readable tooltip. Used by build_chart (the connector)
// and acw new, so a chart from a bare CSV comes out right without anyone choosing settings by hand.
// Every guess is reported as a note, and explicit settings always win over these.

import type { DwApi, Json, Metadata } from "./api.ts";
import { deepMerge } from "./charts.ts";
import { unmatchedKeys } from "./basemap.ts";

type Settings = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Inferred {
  settings: Settings;
  /** one line per guess, for the report */
  notes: string[];
}

// ---- reading the CSV ----------------------------------------------------------------------------

function parseCsv(csv: string): string[][] {
  const lines = csv.replace(/^﻿/, "").trim().split(/\r?\n/).filter((l) => l.trim() !== "");
  const delim = lines[0] && !lines[0].includes(",") && lines[0].includes("\t") ? "\t" : ",";
  return lines.map((l) => {
    const out: string[] = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (q) {
        if (ch === '"' && l[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  });
}

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(/[,$%\s]/g, "")));

function numericColumn(body: string[][], j: number): boolean {
  const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
  return vals.length > 0 && !vals.some((v) => Number.isNaN(v));
}

const isDigits = (body: string[][], j: number) => body.length > 0 && body.every((r) => /^\d+$/.test((r[j] ?? "").trim()));

export const UNCERTAIN = /±|margin of error|\bmoe\b|standard error|\bse\b|confidence|\bci\b/i;
const LAT = /^(lat|latitude|y)$|^lat[_ ]|latitude/i;
const LON = /^(lon|lng|long|longitude|x)$|^(lon|lng|long)[_ ]|longitude/i;

/** Columns that number or identify rows rather than measure anything: drawing them is always wrong. */
export function isIdColumn(name: string, body: string[][], j: number): boolean {
  const n = name.trim();
  if (/^(rank|ranking|#|no\.?|number|row|index|id|code|geoid|geo_id|fips|fips code|zip|zip code|zcta)$/i.test(n)) return true;
  if (/(^|\s)(rank|id|geoid|fips)$/i.test(n)) return true;
  // 1, 2, 3 … n with no unit: a rank, even if unnamed
  if (isDigits(body, j) && body.length >= 3 && body.every((r, i) => Number(r[j]) === i + 1)) return true;
  return false;
}

/** Chart types that draw every numeric column as a series or bar unless told otherwise. */
const SERIES_TYPES = /^(d3-bars|d3-bars-split|d3-bars-stacked|d3-bars-grouped|d3-bars-bullet|column-chart|grouped-column-chart|stacked-column-chart|d3-lines|d3-area|multiple-lines|d3-dot-plot|d3-range-plot|d3-arrow-plot|d3-pies|d3-donuts|d3-multiple-pies|d3-multiple-donuts)$/;

// ---- number formats and hidden columns ------------------------------------------------------------

/**
 * Per-column formats (percent columns get "%", money "$", big counts thousands separators), and on
 * charts that draw every numeric column, ranks, codes and uncertainty columns hidden (kept in the
 * data for tooltips). `hint` is extra text to look for money words in (the title, a file name).
 */
export function inferFormats(csv: string, hint = "", type = ""): Inferred {
  const money = /\$|income|dollar|price|cost|wage|earning|revenue|spend|salary|rent\b/i;
  const [head, ...body] = parseCsv(csv);
  const notes: string[] = [];
  const formats: Settings = {};
  if (!head) return { settings: {}, notes };
  const drawsSeries = SERIES_TYPES.test(type);
  // the first column labels the rows (names, keys, years), unless it's a rank or id and a text column follows
  const labelledElsewhere = head.some((_, j) => j > 0 && !numericColumn(body, j));
  head.forEach((col, j) => {
    if (j === 0 && !(drawsSeries && labelledElsewhere && numericColumn(body, 0) && isIdColumn(col, body, 0))) return;
    if (!numericColumn(body, j)) return; // text column
    if (drawsSeries && isIdColumn(col, body, j)) {
      formats[col] = { ignore: true };
      notes.push(`hidden from the chart (kept in the data): "${col}" numbers or identifies rows`);
      return;
    }
    const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
    const max = Math.max(...vals.map(Math.abs));
    const decimals = vals.some((v) => !Number.isInteger(v));
    let f: Settings | null = null;
    if (/%|percent/i.test(col)) {
      f = max <= 1 ? { "number-format": "0.0%" } : { "number-append": "%", "number-format": decimals ? "0.0" : "0" };
    } else if (/(^|[^a-z])(pts|points|±)/i.test(col)) {
      f = { "number-format": decimals ? "0.0" : "0" };
    } else if (money.test(col) || (money.test(hint) && !/count|number|homes|people|households|population|\bn\b/i.test(col))) {
      f = { "number-prepend": "$", "number-format": "0,0" };
    } else if (max >= 1000) {
      f = { "number-format": decimals ? "0,0.[0]" : "0,0" };
    }
    // uncertainty columns would be drawn as extra series: hide them (they stay in the data for tooltips)
    if (UNCERTAIN.test(col) && drawsSeries) {
      formats[col] = { ...(f ?? {}), ignore: true };
      notes.push(`hidden from the chart (kept in the data): "${col}"`);
      return;
    }
    if (!f) return;
    formats[col] = f;
    notes.push(`format "${col}": ${[f["number-prepend"], f["number-format"], f["number-append"]].filter(Boolean).join(" ")}`);
  });
  const settings: Settings = Object.keys(formats).length ? { data: { "column-format": formats } } : {};
  // bar and column value labels have their own number format: match the first shown value column's
  const first = Object.values(formats).find((f) => !f.ignore && f["number-format"]);
  if (first && type === "d3-bars") settings.visualize = { "value-label-format": first["number-format"] };
  if (first && type === "column-chart") settings.visualize = { valueLabels: { format: first["number-format"] } };
  return { settings, notes };
}

// ---- per-type defaults --------------------------------------------------------------------------

/** Value labels where they help: bars and columns with few enough rows to read. */
export function typeDefaults(type: string, rowCount: number): Inferred {
  if (rowCount > 20) return { settings: {}, notes: [] };
  if (type === "column-chart") return { settings: { visualize: { valueLabels: { enabled: true, show: "always" } } }, notes: ["value labels: always shown"] };
  if (type === "d3-bars") return { settings: { visualize: { "show-value-labels": true } }, notes: ["value labels: shown"] };
  return { settings: {}, notes: [] };
}

// ---- maps ---------------------------------------------------------------------------------------

/**
 * Choropleths colour regions by one column: without axes.values Datawrapper colours by the first
 * numeric column, which is often the key itself (a GEOID), giving a map that looks fine and means
 * nothing. Keys: `keyColumn` (when chosen by matching against the basemap) or the first column.
 * Values: the first numeric column that isn't the key, a code, a coordinate or an uncertainty column.
 */
export function mapAxes(type: string, csv: string, keyColumn?: string): Inferred {
  if (type === "d3-maps-symbols") return symbolAxes(csv);
  if (type !== "d3-maps-choropleth") return { settings: {}, notes: [] };
  const [header = [], ...body] = parseCsv(csv);
  const keyI = keyColumn && header.includes(keyColumn) ? header.indexOf(keyColumn) : 0;
  const key = header[keyI];
  const value = header.find((col, j) => j !== keyI && !UNCERTAIN.test(col) && !isIdColumn(col, body, j) && !LAT.test(col.trim()) && !LON.test(col.trim()) && numericColumn(body, j));
  // ids made of digits (FIPS codes, GEOIDs, ZIP codes) would be read as numbers and match no region
  const idDigits = isDigits(body, keyI);
  const keyText: Settings = idDigits ? { data: { "column-format": { [key]: { type: "text" } } } } : {};
  const notes = idDigits ? [`map: "${key}" holds codes, so it's read as text (as numbers they'd match no region)`] : [];
  if (!value) return { settings: { ...keyText, axes: { keys: key } }, notes: [...notes, `map: no numeric column to colour by; set axes.values`] };
  // the default tooltip title is the key column: a code when the key is digits, so name the region instead
  const isText = (v: string) => v.trim() !== "" && !Number.isFinite(num(v) ?? NaN);
  const name = header.find((c, j) => j !== keyI && body.some((r) => isText(r[j] ?? ""))) ?? (idDigits ? undefined : key);
  const tip = mapTooltip(header, body, name, [value], keyI);
  return {
    settings: { ...keyText, axes: { keys: key, values: value }, ...(tip ? { visualize: { tooltip: tip.tooltip } } : {}) },
    notes: [`map: regions matched by "${key}", coloured by "${value}"`, ...notes, ...(tip ? [tip.note] : [])],
  };
}

/** Datawrapper's name for a column in tooltip templates (same rule as the toolkit's tooltipVariable). */
const tipVar = (col: string) => col.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * A readable map tooltip: the region's name as the title, then the value(s) with their units, formatted
 * ("Poverty rate: 27.0% ± 2.3"), and up to two other numbers. Datawrapper's own default shows the raw key.
 */
function mapTooltip(header: string[], body: string[][], name: string | undefined, values: string[], keyI = 0): { tooltip: Settings; note: string } | null {
  const isCoord = (c: string) => LAT.test(c.trim()) || LON.test(c.trim());
  const others = header.filter((c, j) => !values.includes(c) && !UNCERTAIN.test(c) && !isCoord(c) && !(j === keyI && isDigits(body, keyI)) && !isIdColumn(c, body, j) && c !== name && numericColumn(body, j));
  const shown = [...values, ...others].slice(0, 3);
  if (!shown.length) return null;
  const moe = header.find((c) => UNCERTAIN.test(c));
  const line = (col: string, first: boolean) => {
    const j = header.indexOf(col);
    const whole = body.every((r) => (num(r[j] ?? "") ?? 0) % 1 === 0);
    const pct = /%/.test(col);
    const fmt = whole ? "0,0" : "0,0.0";
    const label = col.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const value = `{{ FORMAT(${tipVar(col)}, "${fmt}") }}${pct ? "%" : ""}`;
    const err = first && moe ? ` ± {{ FORMAT(${tipVar(moe)}, "0.0") }}` : "";
    return `${label}: <b>${value}</b>${err}`;
  };
  return {
    tooltip: { enabled: true, ...(name ? { title: `{{ ${tipVar(name)} }}` } : {}), body: shown.map((c, i) => line(c, i === 0)).join("<br>") },
    note: `tooltip: ${name ? `"${name}" as the title, ` : ""}${shown.map((c) => `"${c}"`).join(", ")}${moe ? ` with "${moe}"` : ""}`,
  };
}

/**
 * Symbol maps place each row by latitude and longitude columns (required; Datawrapper has no region
 * key for them), size by `axes.area` (with visualize.size "dynamic") and colour by `axes.values`.
 * Sized by the first numeric column that isn't a coordinate, a code or an uncertainty column;
 * labelled by the first text column.
 */
function symbolAxes(csv: string): Inferred {
  const [header = [], ...body] = parseCsv(csv);
  const lat = header.find((c, j) => LAT.test(c.trim()) && numericColumn(body, j));
  const lon = header.find((c, j) => LON.test(c.trim()) && numericColumn(body, j));
  if (!lat || !lon) return { settings: {}, notes: ["symbol map: no latitude/longitude columns found; symbol maps need both (add them to the data, e.g. region centres)"] };
  const area = header.find((c, j) => c !== lat && c !== lon && !UNCERTAIN.test(c) && !isIdColumn(c, body, j) && numericColumn(body, j));
  const label = header.find((c, j) => c !== lat && c !== lon && !numericColumn(body, j));
  const axes: Settings = { lat, lon, ...(area ? { area } : {}), ...(label ? { labels: label } : {}) };
  const notes = [`symbol map: placed by "${lat}" / "${lon}"${area ? `, sized by "${area}"` : ""}${label ? `, labelled "${label}"` : ""}`];
  // sized symbols mean nothing without a size legend (off by Datawrapper's default)
  if (area) notes.push("symbol map: size legend shown");
  // symbol maps have tooltips off by default
  const tip = area ? mapTooltip(header, body, label, [area], -1) : null;
  if (tip) notes.push(tip.note);
  const visualize = { ...(area ? { size: "dynamic", legends: { size: { enabled: true } } } : {}), ...(tip ? { tooltip: tip.tooltip } : {}) };
  return { settings: { axes, ...(Object.keys(visualize).length ? { visualize } : {}) }, notes };
}

/**
 * For a choropleth on one of Datawrapper's basemaps: which data column and which of the basemap's key
 * attributes (NAME, FIPS, postal code …) match best. Tries every text or code column against every key
 * attribute and keeps the pair that matches the most rows.
 */
export async function chooseMapKey(
  api: Pick<DwApi, "basemaps" | "basemapKeys">,
  basemap: string,
  csv: string,
): Promise<{ column: string; keyAttr: string; matched: number; rows: number } | null> {
  const [header = [], ...body] = parseCsv(csv);
  if (!header.length || !body.length) return null;
  const info = (await api.basemaps()).find((b) => b.id === basemap) as { keys?: { value?: string }[] } | undefined;
  const attrs = (info?.keys ?? []).map((k) => k.value).filter((v): v is string => typeof v === "string");
  if (!attrs.length) return null;
  // candidate data columns: text, or codes made of digits (not measurements)
  const cols = header.map((c, j) => ({ c, j })).filter(({ j }) => !numericColumn(body, j) || isDigits(body, j));
  let best: { column: string; keyAttr: string; matched: number; rows: number } | null = null;
  for (const attr of attrs) {
    let keys: string[];
    try {
      keys = (await api.basemapKeys(basemap, attr)).map(String);
    } catch {
      continue;
    }
    for (const { c, j } of cols) {
      const data = body.map((r) => r[j] ?? "");
      const matched = data.filter((k) => k.trim()).length - unmatchedKeys(data, keys).missing.length;
      if (matched > 0 && (!best || matched > best.matched)) best = { column: c, keyAttr: attr, matched, rows: data.length };
    }
  }
  return best;
}

// ---- all together -----------------------------------------------------------------------------------

/**
 * Everything a first draft should have, from the data alone, for build_chart and acw new.
 * `explicit` are the settings someone chose; they win over every guess here, and a guess about
 * something they set (axes, a column's format) is left out of the notes.
 */
export function draftDefaults(type: string, csv: string, o: { hint?: string; explicit?: Metadata; keyColumn?: string } = {}): Inferred {
  if (type === "locator-map") return { settings: {}, notes: [] };
  const rows = parseCsv(csv).length - 1;
  const explicitAxes = (o.explicit?.axes ?? {}) as Record<string, Json>;
  const keyColumn = o.keyColumn ?? (typeof explicitAxes.keys === "string" ? explicitAxes.keys : undefined);
  const parts = [inferFormats(csv, o.hint ?? "", type), typeDefaults(type, rows), mapAxes(type, csv, keyColumn)];
  let settings: Json = {};
  for (const p of parts) settings = deepMerge(settings, p.settings as Json);
  return { settings: settings as Settings, notes: parts.flatMap((p) => p.notes) };
}

/** The defaults with the explicit settings merged over them (explicit wins). */
export function withDefaults(defaults: Settings, explicit: Metadata | undefined): Metadata {
  return deepMerge(defaults as Json, (explicit ?? {}) as unknown as Json) as unknown as Metadata;
}
