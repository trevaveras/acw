// Sensible first-draft settings for `acw new`, inferred from what the workspace already knows:
// the source from the analysis script's header, number formats from column names and values,
// and a few per-type defaults. Every guess is reported, so it can be checked and corrected.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

type Settings = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Inferred {
  settings: Settings;
  /** one line per guess, for the output */
  notes: string[];
}

// ---- source -------------------------------------------------------------------------------

/** The header of a script: its docstring (Python), roxygen/#' or leading # comments (R, Python, shell). */
function header(text: string): string {
  const doc = text.match(/^(?:#![^\n]*\n)?\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/);
  if (doc) return doc[1] ?? doc[2] ?? "";
  const lines: string[] = [];
  for (const l of text.split("\n")) {
    if (/^\s*(#|\/\/)/.test(l)) lines.push(l.replace(/^\s*(#'?|\/\/)\s?/, ""));
    else if (lines.length || l.trim()) break;
  }
  return lines.join("\n");
}

/** "Source: …" from a script: the paragraph's first sentence, plus a link (SOURCE_URL, else a URL in it). */
export function sourceInScript(text: string): { name: string; url: string | null } | null {
  const h = header(text);
  // the paragraph ends at a blank line or at the next labelled header line ("Output: …", "Run: …")
  const para = h
    .match(/(?:^|\n)\s*Sources?:\s*([\s\S]*?)(?:\n\s*\n|$)/i)?.[1]
    ?.split("\n")
    .reduce<{ lines: string[]; done: boolean }>(
      (acc, l, i) => (acc.done || (i > 0 && /^\s*[A-Z][A-Za-z]*(?: [A-Za-z]+){0,2}:(?:\s|$)/.test(l)) ? { ...acc, done: true } : { lines: [...acc.lines, l], done: false }),
      { lines: [], done: false },
    )
    .lines.join("\n");
  const constName = text.match(/^SOURCE_NAME\s*=\s*["']([^"'{}]+)["']/m)?.[1];
  const constUrl = text.match(/^SOURCE_URL\s*=\s*["'](https?:\/\/[^"']+)["']/m)?.[1];
  if (!para && !constName) return null;
  let name = constName ?? "";
  let url = constUrl ?? null;
  if (para) {
    const lines = para.split("\n").map((l) => l.trim());
    url ??= lines.join(" ").match(/https?:\/\/\S+/)?.[0]?.replace(/[).,]+$/, "") ?? null;
    const prose = lines.filter((l) => l && !/^https?:\/\//.test(l)).join(" ").replace(/\s+/g, " ");
    // first sentence; "U.S. Census" isn't a sentence end (a capital before the full stop)
    const end = prose.search(/[a-z0-9")\]]\.\s/);
    if (!name) name = (end >= 0 ? prose.slice(0, end + 1) : prose).replace(/[.,;:]+$/, "").trim();
  }
  // keep it citation-length: drop asides after a quoted table title and trailing "from …" clauses
  name = name.replace(/("[^"]+")\s*\([^)]*\)/g, "$1").replace(/,\s*from\b.*$/i, "").trim();
  return name ? { name, url } : null;
}

/**
 * The source of a chart's data: its script's "Source:", else (for a script that reshapes another
 * clean CSV) the source of the script that wrote that CSV.
 */
export function inferSource(root: string, script: string | null, depth = 0): { name: string; url: string | null; from: string } | null {
  const found = sourcesFor(root, script, depth);
  if (!found.length) return null;
  // several upstream tables (a join): cite them all, link the first
  const names = found.map((f) => f.name);
  // "X, table A" + "X, table B" → "X, tables A and B"
  const parts = names.map((n) => n.match(/^(.*?), table (.*)$/));
  const name =
    names.length > 1 && parts.every((p) => p && p[1] === parts[0]![1])
      ? `${parts[0]![1]}, tables ${parts.map((p) => p![2]).join(" and ")}`
      : names.join("; ");
  return { name, url: found[0].url, from: [...new Set(found.map((f) => f.from))].join(", ") };
}

function sourcesFor(root: string, script: string | null, depth: number): { name: string; url: string | null; from: string }[] {
  if (!script || depth > 2 || !existsSync(join(root, script))) return [];
  const text = readFileSync(join(root, script), "utf8");
  const own = sourceInScript(text);
  if (own) return [{ ...own, from: script }];
  const dir = join(root, "analysis");
  const out: { name: string; url: string | null; from: string }[] = [];
  for (const csv of new Set(text.match(/[\w.-]+\.csv/g) ?? [])) {
    const writers = readdirSync(dir)
      .filter((f) => /\.(py|R|r)$/.test(f) && `analysis/${f}` !== script)
      .filter((f) => readFileSync(join(dir, f), "utf8").includes(basename(csv)));
    for (const w of writers) {
      const s = sourcesFor(root, `analysis/${w}`, depth + 1);
      if (s.length) {
        for (const x of s) if (!out.some((o) => o.name === x.name)) out.push(x);
        break;
      }
    }
  }
  return out;
}

// ---- number formats ---------------------------------------------------------------------------

function parseCsv(csv: string): string[][] {
  // chart-ready CSVs: simple quoting is enough here
  return csv
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((f) => f.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"')).slice(0, -1 || undefined));
}

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(/[,$%\s]/g, "")));

/** Per-column formats: percent columns get "%", money gets "$", big counts get thousands separators. */
export function inferFormats(csv: string, hint = "", type = ""): Inferred {
  const money = /\$|income|dollar|price|cost|wage|earning|revenue|spend|salary|rent\b/i;
  const [head, ...body] = parseCsv(csv);
  const notes: string[] = [];
  const formats: Settings = {};
  if (!head) return { settings: {}, notes };
  head.forEach((col, j) => {
    if (j === 0) return; // labels, keys or years
    const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
    if (!vals.length || vals.some((v) => Number.isNaN(v))) return; // text column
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
    // uncertainty columns (± pts, margin of error, standard error) would be drawn as extra series
    // on bar, column and line charts: hide them there (they stay in the data for tooltips)
    const uncertainty = /±|margin of error|\bmoe\b|standard error|\bse\b|confidence/i.test(col);
    if (uncertainty && /^(d3-bars|column-chart|d3-lines|d3-area|grouped-column-chart|stacked-column-chart|d3-bars-stacked|d3-bars-grouped)$/.test(type)) {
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

/**
 * Choropleths colour regions by one column: without axes.values Datawrapper draws every region grey.
 * Keys: the first column (the region ids or names). Values: the first numeric column after it that
 * isn't an uncertainty column.
 */
export function mapAxes(type: string, csv: string): Inferred {
  if (type === "d3-maps-symbols") return symbolAxes(csv);
  if (type !== "d3-maps-choropleth") return { settings: {}, notes: [] };
  const [header = [], ...body] = parseCsv(csv);
  const value = header.find((col, j) => {
    if (j === 0 || /±|margin of error|\bmoe\b|standard error|\bse\b|confidence/i.test(col)) return false;
    const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
    return vals.length > 0 && !vals.some((v) => Number.isNaN(v));
  });
  // ids made of digits (FIPS codes, GEOIDs, ZIP codes) would be read as numbers and match no region
  const idDigits = body.length > 0 && body.every((r) => /^\d+$/.test((r[0] ?? "").trim()));
  const keyText: Settings = idDigits ? { data: { "column-format": { [header[0]]: { type: "text" } } } } : {};
  const notes = idDigits ? [`map: "${header[0]}" holds codes, so it's read as text (as numbers they'd match no region)`] : [];
  if (!value) return { settings: keyText, notes: [...notes, `map: no numeric column to colour by; set axes.values`] };
  // the default tooltip title is the key column: a code (GEOID) when the key is digits, so name the region instead
  const isText = (v: string) => v.trim() !== "" && !Number.isFinite(num(v) ?? NaN);
  const name = header.find((c, j) => j > 0 && body.some((r) => isText(r[j] ?? ""))) ?? (idDigits ? undefined : header[0]);
  const tip = mapTooltip(header, body, name, [value]);
  return {
    settings: { ...keyText, axes: { keys: header[0], values: value }, ...(tip ? { visualize: { tooltip: tip.tooltip } } : {}) },
    notes: [`map: regions matched by "${header[0]}", coloured by "${value}"`, ...notes, ...(tip ? [tip.note] : [])],
  };
}

/** Datawrapper's name for a column in tooltip templates (same rule as the toolkit's tooltipVariable). */
const tipVar = (col: string) => col.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * A readable map tooltip: the region's name as the title, then the value(s) with their units, formatted
 * ("Poverty rate: 27.0% ± 2.3"), and up to two other numbers. Datawrapper's own default shows the raw key.
 */
function mapTooltip(header: string[], body: string[][], name: string | undefined, values: string[]): { tooltip: Settings; note: string } | null {
  const numeric = (j: number) => {
    const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
    return vals.length > 0 && !vals.some((v) => Number.isNaN(v));
  };
  const isCoord = (c: string) => LAT.test(c.trim()) || LON.test(c.trim());
  const keyDigits = body.length > 0 && body.every((r) => /^\d+$/.test((r[0] ?? "").trim()));
  const others = header.filter((c, j) => !values.includes(c) && !UNCERTAIN.test(c) && !isCoord(c) && !(j === 0 && keyDigits) && c !== name && numeric(j));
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

/** Value labels where they help: bars and columns with few enough rows to read. */
export function typeDefaults(type: string, rowCount: number): Inferred {
  if (rowCount > 20) return { settings: {}, notes: [] };
  if (type === "column-chart") return { settings: { visualize: { valueLabels: { enabled: true, show: "always" } } }, notes: ["value labels: always shown"] };
  if (type === "d3-bars") return { settings: { visualize: { "show-value-labels": true } }, notes: ["value labels: shown"] };
  return { settings: {}, notes: [] };
}

const LAT = /^(lat|latitude|y)$|^lat[_ ]|latitude/i;
const LON = /^(lon|lng|long|longitude|x)$|^(lon|lng|long)[_ ]|longitude/i;
const UNCERTAIN = /±|margin of error|\bmoe\b|standard error|\bse\b|confidence/i;

/**
 * Symbol maps place each row by latitude and longitude columns (required; Datawrapper has no region
 * key for them), size by `axes.area` (with visualize.size "dynamic") and colour by `axes.values`.
 * Sized by the first numeric column that isn't a coordinate or an uncertainty column; labelled by the
 * first text column.
 */
function symbolAxes(csv: string): Inferred {
  const [header = [], ...body] = parseCsv(csv);
  const numeric = (j: number) => {
    const vals = body.map((r) => num(r[j] ?? "")).filter((v): v is number => v !== null);
    return vals.length > 0 && !vals.some((v) => Number.isNaN(v));
  };
  const lat = header.find((c, j) => LAT.test(c.trim()) && numeric(j));
  const lon = header.find((c, j) => LON.test(c.trim()) && numeric(j));
  if (!lat || !lon) return { settings: {}, notes: ["symbol map: no latitude/longitude columns found; symbol maps need both (add them in the script, e.g. region centres)"] };
  const area = header.find((c, j) => c !== lat && c !== lon && !UNCERTAIN.test(c) && numeric(j));
  const label = header.find((c, j) => c !== lat && c !== lon && !numeric(j));
  const axes: Settings = { lat, lon, ...(area ? { area } : {}), ...(label ? { labels: label } : {}) };
  const notes = [`symbol map: placed by "${lat}" / "${lon}"${area ? `, sized by "${area}"` : ""}${label ? `, labelled "${label}"` : ""}`];
  // sized symbols mean nothing without a size legend (off by Datawrapper's default)
  if (area) notes.push("symbol map: size legend shown");
  // symbol maps have tooltips off by default
  const tip = area ? mapTooltip(header, body, label, [area]) : null;
  if (tip) notes.push(tip.note);
  const visualize = { ...(area ? { size: "dynamic", legends: { size: { enabled: true } } } : {}), ...(tip ? { tooltip: tip.tooltip } : {}) };
  return { settings: { axes, ...(Object.keys(visualize).length ? { visualize } : {}) }, notes };
}
