
// Rule-based checks after a chart change, reported to Claude as text so it doesn't need to look
// at an image: annotations outside the data, data roles naming missing columns, map rows that
// match no region. The person judges the look from the preview link.

import type { DwApi, DwChartInfo, Json } from "./api.ts";
import { firstColumnIsYears } from "./charts.ts";
import { basemapKeyValues, MAP_COLORS, unmatchedKeys, type TopoJson } from "./basemap.ts";
import { markersOutsideView, type Marker } from "./locator.ts";
import { isIdColumn, UNCERTAIN } from "./drafts.ts";

const CATEGORY_AXIS = /^(d3-bars|d3-bars-|column-chart|grouped-column-chart|stacked-column-chart|d3-dot-plot|d3-range-plot|d3-arrow-plot)/;

export function parseCsv(csv: string): { header: string[]; rows: string[][] } {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  const split = (l: string) => {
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
      else if (ch === "," || ch === "\t" || ch === ";") {
        out.push(cur);
        cur = "";
      }
      else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const [h, ...r] = lines;
  return { header: h ? split(h) : [], rows: r.map(split) };
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? "").replace(/[, ]/g, ""));
  return Number.isFinite(n) && String(s ?? "").trim() !== "" ? n : null;
};

export async function checkChart(api: DwApi, chart: DwChartInfo, csv: string): Promise<string[]> {
  if (chart.type === "locator-map") return locatorChecks(chart, csv);
  const issues: string[] = [];
  const { header, rows } = parseCsv(csv);
  if (!rows.length) return ["The chart has no data rows."];
  const v = (chart.metadata.visualize ?? {}) as Record<string, Json>;

  // data roles must name existing columns
  for (const [role, value] of Object.entries((chart.metadata.axes ?? {}) as Record<string, Json>)) {
    for (const col of Array.isArray(value) ? value : [value]) {
      if (typeof col === "string" && col && !header.includes(col)) issues.push(`Data role "${role}" names column "${col}", which isn't in the data (columns: ${header.join(", ")}).`);
    }
  }

  // annotations inside the data
  const xs = rows.map((r) => r[0]);
  const numbers = rows.flatMap((r) => r.slice(1).map(num)).filter((n): n is number => n !== null);
  const yMin = Math.min(...numbers);
  const yMax = Math.max(...numbers);
  const span = yMax - yMin || Math.abs(yMax) || 1;
  const years = firstColumnIsYears(csv);
  const notes = (v["text-annotations"] as { text?: string; position?: { x?: Json; y?: Json } }[] | undefined) ?? [];
  for (const n of notes) {
    const x = n.position?.x;
    const y = typeof n.position?.y === "number" ? n.position.y : num(String(n.position?.y ?? ""));
    const label = `Note "${String(n.text ?? "").slice(0, 30)}"`;
    if (CATEGORY_AXIS.test(chart.type) && chart.type.startsWith("column") && typeof x === "number" && (x < 0 || x > rows.length - 1)) {
      issues.push(`${label}: x = ${x}, but category positions run 0–${rows.length - 1}.`);
    }
    if (years && x != null) {
      const yr = Number(String(x).slice(0, 4));
      const first = Number(xs[0]);
      const last = Number(xs[xs.length - 1]);
      if (!/^\d{4}/.test(String(x))) issues.push(`${label}: x = ${JSON.stringify(x)} isn't a date; this axis is years (use e.g. "${xs[0]}").`);
      else if (yr < Math.min(first, last) || yr > Math.max(first, last)) issues.push(`${label}: year ${yr} is outside the data (${xs[0]}–${xs[xs.length - 1]}), so it won't show.`);
    }
    if (y !== null && numbers.length && !CATEGORY_AXIS.test(chart.type) && (y < yMin - span * 0.5 || y > yMax + span * 0.5)) {
      issues.push(`${label}: y = ${y} is far outside the data (${yMin}–${yMax}); it may sit off the chart.`);
    }
  }

  // notes stacked on each other (same spot, give or take)
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const a = notes[i].position, b = notes[j].position;
      const ya = Number(a?.y), yb = Number(b?.y);
      if (String(a?.x) === String(b?.x) && Number.isFinite(ya) && Number.isFinite(yb) && Math.abs(ya - yb) < span * 0.06) {
        issues.push(`Notes "${String(notes[i].text ?? "").slice(0, 20)}" and "${String(notes[j].text ?? "").slice(0, 20)}" sit at almost the same spot and will overlap.`);
      }
    }
  }

  // notes on bar/column charts with value labels: a note at a category whose label sits near the
  // same height collides with it; a note at the last category runs off the edge unless right-aligned
  const valueLabelsOn = (v.valueLabels as { enabled?: boolean } | undefined)?.enabled === true || v["show-value-labels"] === true;
  if (CATEGORY_AXIS.test(chart.type)) {
    const vals = rows.map((r) => num(r[1]));
    for (const n of notes) {
      const x = n.position?.x;
      const y = Number(n.position?.y);
      const label = `Note "${String(n.text ?? "").slice(0, 30)}"`;
      if (typeof x !== "number" || !Number.isFinite(y)) continue;
      const v0 = vals[Math.round(x)];
      // value labels sit just above the bar (outside) or inside it: the risky band runs from a bit
      // below the bar's top to about a quarter of the value range above it
      if (valueLabelsOn && v0 !== null && v0 !== undefined && y >= v0 - span * 0.1 && y <= v0 + span * 0.25) {
        issues.push(`${label} sits next to the value label of "${rows[Math.round(x)]?.[0]}" and will likely overlap it; move it (y or dy) or put it on another category.`);
      }
      const align = String((n as { align?: string }).align ?? "tl");
      if (Math.round(x) >= rows.length - 1 && /l$/.test(align)) issues.push(`${label} is on the last category with left alignment and may run off the chart's edge; use align "tr".`);
    }
  }

  // columns that number, identify or qualify rows, drawn as bars or lines (seen in the 2026-12-11 baseline:
  // a top-10 bar chart drew its Rank column; a line chart drew the standard error as a third line)
  const SERIES = /^(d3-bars|d3-bars-split|d3-bars-stacked|d3-bars-grouped|column-chart|grouped-column-chart|stacked-column-chart|d3-lines|d3-area|multiple-lines|d3-dot-plot|d3-pies|d3-donuts)$/;
  if (SERIES.test(chart.type)) {
    const fmt = ((chart.metadata.data as Record<string, Json> | undefined)?.["column-format"] ?? {}) as Record<string, { ignore?: boolean }>;
    const drawnAxes = Object.values((chart.metadata.axes ?? {}) as Record<string, Json>).flat().filter((x): x is string => typeof x === "string");
    const body = rows;
    const isNum = (j: number) => body.every((r) => (r[j] ?? "").trim() === "" || num(r[j]) !== null);
    const labelledElsewhere = header.some((_, j) => j > 0 && !isNum(j));
    header.forEach((col, j) => {
      if ((j === 0 && !labelledElsewhere) || fmt[col]?.ignore || !body.every((r) => (r[j] ?? "").trim() === "" || num(r[j]) !== null)) return;
      if (drawnAxes.length && !drawnAxes.includes(col)) return;
      if (isIdColumn(col, body, j)) issues.push(`"${col}" numbers or identifies rows but will be drawn as a value. Hide it: data.column-format["${col}"].ignore = true.`);
      else if (UNCERTAIN.test(col)) issues.push(`"${col}" looks like a margin of error but will be drawn as its own series. Hide it: data.column-format["${col}"].ignore = true (it stays usable in tooltips).`);
    });
  }

  // spreadsheet leftovers: note/source lines under the table, and total rows among the categories
  if (chart.type !== "locator-map") {
    const noteRows = rows.filter((r) => /^(source|sources|note|notes|\*|†|footnote)\b/i.test((r[0] ?? "").trim()) && r.slice(1).every((x) => !(x ?? "").trim()));
    if (noteRows.length) issues.push(`${noteRows.length} row(s) look like notes from the spreadsheet, not data (e.g. ${JSON.stringify(noteRows[0][0].slice(0, 40))}). Remove them from the data; put sources in describe.source-name and notes in annotate.notes.`);
    const totals = rows.filter((r) => /^(total|all|grand total|overall|sum|average|all (states|counties|towns|districts))\b/i.test((r[0] ?? "").trim()));
    if (totals.length && rows.length > 2) issues.push(`"${totals[0][0]}" looks like a total or average row: it will be drawn alongside the categories${/maps/.test(chart.type) ? " (and matches no region)" : ""}. Remove it, or mention it in the description.`);
  }

  // choropleths without a value column: Datawrapper colours by the first numeric column, often the key itself
  if (chart.type === "d3-maps-choropleth") {
    const axes = (chart.metadata.axes ?? {}) as Record<string, Json>;
    if (typeof axes.values !== "string" || !header.includes(axes.values)) {
      const keyI = typeof axes.keys === "string" ? header.indexOf(axes.keys) : 0;
      const firstNum = header.find((_, j) => rows.every((r) => num(r[j]) !== null));
      issues.push(
        `No value column set (axes.values), so Datawrapper colours regions by "${firstNum ?? header[1]}"${firstNum && header.indexOf(firstNum) === keyI ? ", the key codes themselves: the map looks plausible but means nothing" : ""}. Set axes.values to the column to colour by.`,
      );
    }
  }

  // readability
  if (chart.title.length > 90) issues.push(`The title is ${chart.title.length} characters; over ~90 it wraps to several lines. Consider moving detail into the description.`);
  const series = header.length - 1;
  if (/^(d3-lines|d3-area)$/.test(chart.type) && series > 8 && !(v["highlighted-series"] as Json[] | undefined)?.length) {
    issues.push(`${series} lines are hard to tell apart; consider highlighting a few (visualize['highlighted-series']) or small multiples (multiple-lines).`);
  }
  if (/^d3-(pies|donuts)$/.test(chart.type) && rows.length > 7) issues.push(`${rows.length} slices are hard to read in a pie/donut; consider a bar chart or grouping small slices into "Other".`);
  if (/^(column-chart|grouped-column-chart|stacked-column-chart)$/.test(chart.type) && xs.some((x) => (x ?? "").length > 14) && rows.length > 6) {
    issues.push("Long category names on many columns will be rotated or cut; consider a bar chart (d3-bars) for long labels.");
  }

  // symbol maps: every row needs a position, in degrees, on the map
  if (chart.type === "d3-maps-symbols") {
    const axes = (chart.metadata.axes ?? {}) as Record<string, Json>;
    const latI = typeof axes.lat === "string" ? header.indexOf(axes.lat) : -1;
    const lonI = typeof axes.lon === "string" ? header.indexOf(axes.lon) : -1;
    if (latI < 0 || lonI < 0) {
      issues.push(`Symbol maps place each row by latitude and longitude: set axes.lat and axes.lon to those columns (${latI < 0 ? "lat" : "lon"} is ${latI < 0 && typeof axes.lat === "string" ? `"${axes.lat}", which isn't in the data` : "missing"}).`);
    } else {
      const coord = (c: string | undefined) => (c === undefined || c.trim() === "" ? NaN : Number(c)); // "" isn't 0
      const pts = rows.map((r) => [coord(r[lonI]), coord(r[latI])]);
      const bad = pts.filter(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y)).length;
      const ok = pts.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      if (bad) issues.push(`${bad} of ${rows.length} rows have no usable latitude/longitude and won't be drawn.`);
      if (ok.some(([, y]) => Math.abs(y) > 90) && ok.every(([x]) => Math.abs(x) <= 90)) {
        issues.push(`Latitude values above 90: the lat and lon columns look swapped (axes.lat should be the north-south one, -90 to 90).`);
      } else if (ok.some(([x, y]) => Math.abs(x) > 180 || Math.abs(y) > 90)) {
        issues.push("Some coordinates aren't in degrees (latitude -90 to 90, longitude -180 to 180): convert projected coordinates to WGS 84 in the script.");
      }
      // coloured by a number with no colour scale: Datawrapper draws them in shades of grey
      const valI = typeof axes.values === "string" ? header.indexOf(axes.values) : -1;
      const colors = (v.colorscale as Record<string, Json> | undefined)?.colors;
      if (valI >= 0 && rows.some((r) => Number.isFinite(Number(r[valI]))) && (!Array.isArray(colors) || colors.length === 0)) {
        issues.push(`Symbols are coloured by "${axes.values}" but there's no colour scale, so they come out grey. Set visualize.colorscale.colors, e.g. Datawrapper's choropleth scale: ${JSON.stringify(MAP_COLORS.map((c) => ({ color: c.color, position: Math.round(c.position * 1000) / 1000 })))}.`);
      }
      // off the map: points outside an uploaded basemap's extent
      if (v.basemap === "custom_upload" && ok.length) {
        try {
          const topo = JSON.parse(await api.getAsset(chart.id, `${chart.id}.map.json`)) as TopoJson;
          const [w, s, e, n] = topo.bbox ?? [];
          if ([w, s, e, n].every(Number.isFinite)) {
            const padX = (e - w) * 0.02, padY = (n - s) * 0.02;
            const out = ([x, y]: number[]) => x < w - padX || x > e + padX || y < s - padY || y > n + padY;
            const outside = ok.filter(out);
            if (outside.length) {
              const swapped = outside.filter(([x, y]) => !out([y, x])).length;
              issues.push(
                swapped === outside.length
                  ? `${outside.length} of ${ok.length} symbols fall off the map, but would land on it with latitude and longitude swapped: check axes.lat (north-south) and axes.lon.`
                  : `${outside.length} of ${ok.length} symbols are outside the basemap's area and fall off the map.`,
              );
            }
          }
        } catch {
          /* basemap unavailable: skip */
        }
      }
    }
  }

  // maps coloured by a number: one or two far-off values stretch a continuous scale so the rest look alike
  if (/^d3-maps-(choropleth|symbols)$/.test(chart.type)) {
    const out = colorOutliers(chart, header, rows);
    if (out) issues.push(out);
  }

  // maps: data rows that match no region of the basemap (built-in or uploaded)
  // (symbol maps are placed by coordinates, not keys)
  if (chart.type === "d3-maps-choropleth" && typeof v.basemap === "string" && typeof v["map-key-attr"] === "string") {
    const keyCol = (chart.metadata.axes as Record<string, Json> | undefined)?.keys;
    const idx = typeof keyCol === "string" ? header.indexOf(keyCol) : 0;
    const keyAttr = v["map-key-attr"];
    // codes made of digits (FIPS, GEOIDs, ZIP codes) are read as numbers unless the column is typed as text,
    // and then no region matches: the map stays grey (seen live 2026-12-08)
    const keyName = header[Math.max(idx, 0)];
    const keyType = ((chart.metadata.data as Record<string, Json> | undefined)?.["column-format"] as Record<string, { type?: string }> | undefined)?.[keyName]?.type;
    if (rows.length && rows.every((r) => /^\d+$/.test((r[Math.max(idx, 0)] ?? "").trim())) && keyType !== "text") {
      issues.push(`The key column "${keyName}" holds codes made of digits, which Datawrapper reads as numbers, so no region gets a colour. Set data.column-format["${keyName}"].type to "text".`);
    }
    try {
      let regionKeys: string[];
      let label: string;
      if (v.basemap === "custom_upload") {
        const topo = JSON.parse(await api.getAsset(chart.id, `${chart.id}.map.json`)) as TopoJson;
        const regions = typeof v.basemapRegions === "string" ? v.basemapRegions : Object.keys(topo.objects)[0];
        regionKeys = basemapKeyValues(topo, regions, keyAttr);
        label = "the uploaded basemap";
      } else {
        regionKeys = (await api.basemapKeys(v.basemap, keyAttr)).map(String);
        label = `"${v.basemap}"`;
      }
      const dataKeys = rows.map((r) => r[Math.max(idx, 0)] ?? "");
      const m = unmatchedKeys(dataKeys, regionKeys);
      const seen = new Set<string>();
      const repeated = [...new Set(dataKeys.filter((k) => k && (seen.has(k) ? true : (seen.add(k), false))))];
      if (repeated.length) {
        issues.push(`${repeated.length} region(s) have more than one data row (e.g. ${repeated.slice(0, 3).map((k) => JSON.stringify(k)).join(", ")}): the map shows only one of them. Aggregate in the script, or check the key column.`);
      }
      if (m.missing.length) {
        issues.push(
          `${m.missing.length} of ${rows.length} data rows match no region of ${label} (${keyAttr}), e.g. ${m.missing.slice(0, 5).map((k) => JSON.stringify(k)).join(", ")}.${m.hint ? ` ${m.hint}` : ` Check spelling, or list the valid keys: acw basemaps ${v.basemap === "custom_upload" ? "(acw boundaries <file> for your own)" : `${v.basemap} --key=${keyAttr}`} (find_basemap in chat).`}`,
        );
      }
      const regionCount = new Set(regionKeys).size;
      if (regionCount >= 4 && m.regionsWithoutData / regionCount > 0.25 && v["hide-empty-regions"] !== true) {
        issues.push(`${m.regionsWithoutData} of ${regionCount} regions have no data and are drawn as empty. If that's expected, set visualize["hide-empty-regions"] to true; if not, check the key column.`);
      }
    } catch {
      /* basemap keys unavailable: skip */
    }
  }
  return issues;
}

/** Locator maps: their data is marker JSON ({"markers": [...]}), and what matters is that the view shows them. */
function locatorChecks(chart: DwChartInfo, data: string): string[] {
  let markers: Marker[] = [];
  try {
    markers = (JSON.parse(data || "{}") as { markers?: Marker[] }).markers ?? [];
  } catch {
    return ["The locator map's data isn't marker JSON."];
  }
  if (!markers.length) return ["The locator map has no markers."];
  const issues: string[] = [];
  const view = ((chart.metadata.visualize ?? {}) as Record<string, Json>).view as { zoom?: number; center?: number[]; fit?: Record<string, number[]> } | undefined;
  if (!view?.fit && (view?.zoom ?? 0) === 0 && (view?.center ?? [0, 0]).every((c) => c === 0)) {
    issues.push("The map shows the whole world (no view set), so the markers are tiny. Set visualize.view (acw frames it around the markers when the chart file has none; the toolkit's frameMarkers() computes one).");
  }
  const outside = markersOutsideView(markers, view);
  if (outside.length) issues.push(`${outside.length} of ${markers.length} markers are partly or wholly outside the view and get cut off: ${outside.slice(0, 5).join(", ")}. Widen visualize.view (or drop it from the chart file to have it framed automatically).`);
  const untitled = markers.filter((m) => m.type === "point" && !String(m.title ?? "").trim()).length;
  if (untitled) issues.push(`${untitled} point marker(s) have no label (fine for plain dots; otherwise give each a "title" or "name" property, or a text column).`);
  return issues;
}

/** A value is an outlier when it's more than 3 interquartile ranges beyond the middle half of the values. */
function colorOutliers(chart: DwChartInfo, header: string[], rows: string[][]): string | null {
  const axes = (chart.metadata.axes ?? {}) as Record<string, Json>;
  const cs = (((chart.metadata.visualize ?? {}) as Record<string, Json>).colorscale ?? {}) as Record<string, Json>;
  const valI = typeof axes.values === "string" ? header.indexOf(axes.values) : -1;
  if (valI < 0) return null;
  // already handled: a custom range, or steps that don't stretch (quantiles, custom)
  if (cs.rangeMin !== undefined && cs.rangeMin !== "" && cs.rangeMax !== undefined && cs.rangeMax !== "") return null;
  if (cs.mode === "discrete" && (cs.stops === "quantiles" || cs.stops === "custom")) return null;
  const nameCol = [axes.keys, axes.labels].find((c): c is string => typeof c === "string" && header.includes(c));
  const nameI = nameCol ? header.indexOf(nameCol) : -1;
  // a text column names the row better than a code (District rather than GEOID)
  const textI = header.findIndex((_, i) => i !== valI && rows.some((r) => r[i] && !/^[\d.\s-]+$/.test(r[i])));
  const labelI = textI >= 0 ? textI : nameI;
  const vals = rows.map((r) => ({ v: num(r[valI] ?? ""), name: labelI >= 0 ? r[labelI] : "" })).filter((x): x is { v: number; name: string } => x.v !== null);
  if (vals.length < 8) return null;
  const sorted = vals.map((x) => x.v).sort((p, q) => p - q);
  const q = (f: number) => sorted[Math.floor(f * (sorted.length - 1))];
  const [q1, q3] = [q(0.25), q(0.75)];
  const iqr = q3 - q1;
  if (!(iqr > 0)) return null;
  const hiFence = q3 + 3 * iqr;
  const loFence = q1 - 3 * iqr;
  const hi = cs.rangeMax !== undefined && cs.rangeMax !== "" ? [] : vals.filter((x) => x.v > hiFence);
  const lo = cs.rangeMin !== undefined && cs.rangeMin !== "" ? [] : vals.filter((x) => x.v < loFence);
  if (!hi.length && !lo.length) return null;
  if (hi.length + lo.length > Math.max(2, vals.length * 0.05)) return null; // a long tail, not a few outliers
  const fmt = (x: { v: number; name: string }) => `${x.name || "a row"} (${x.v})`;
  // a round number just past the rest, in steps of half a unit of its size (18.9 → 20, 207 → 250)
  const nice = (x: number, up: boolean) => {
    const step = (10 ** Math.floor(Math.log10(Math.abs(x) || 1)) / 10) * 5;
    return (up ? Math.ceil(x / step) : Math.floor(x / step)) * step;
  };
  const restMax = Math.max(...vals.filter((x) => x.v <= hiFence).map((x) => x.v));
  const restMin = Math.min(...vals.filter((x) => x.v >= loFence).map((x) => x.v));
  // only outliers that take a large share of the scale squash the rest (a skewed tail doesn't)
  const span = sorted[sorted.length - 1] - sorted[0];
  const hiShare = hi.length ? (sorted[sorted.length - 1] - restMax) / span : 0;
  const loShare = lo.length ? (restMin - sorted[0]) / span : 0;
  if (hiShare < 0.3 && loShare < 0.3) return null;
  if (hiShare < 0.3) hi.length = 0;
  if (loShare < 0.3) lo.length = 0;
  const parts = [
    ...(hi.length ? [`${hi.map(fmt).join(", ")} ${hi.length > 1 ? "are" : "is"} far above the rest (next highest ${restMax})`] : []),
    ...(lo.length ? [`${lo.map(fmt).join(", ")} ${lo.length > 1 ? "are" : "is"} far below the rest (next lowest ${restMin})`] : []),
  ];
  const fix = [
    ...(hi.length ? [`visualize.colorscale.rangeMax: ${Math.min(nice(restMax, true), Math.min(...hi.map((x) => x.v)))}`] : []),
    ...(lo.length ? [`visualize.colorscale.rangeMin: ${Math.max(nice(restMin, false), Math.max(...lo.map((x) => x.v)))}`] : []),
  ];
  return `${parts.join("; ")}: on a continuous scale the other regions all get similar colours. Cap the scale with ${fix.join(" and ")} (the outlier keeps the end colour; say so in the description), or use steps by quantile (visualize.colorscale.mode: "discrete", stops: "quantiles").`;
}
