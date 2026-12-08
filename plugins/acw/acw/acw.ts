// acw: build and revise Datawrapper charts from chart files in a chart workspace (a folder with
// acw.json; acw finds it from the current folder or any folder above).
//
//   acw init <folder>                     make a new chart workspace (or add the setup to a folder)
//   acw new <name> <type> <csv> "<title>" start a chart from a ready CSV and put the draft in Datawrapper,
//                                         with source, number formats and value labels inferred (--bare: none);
//                                         maps: --basemap=<id> --key=<attr> (Datawrapper's), or
//                                         --boundaries=<file> --key=<property> (your own); locator-map: the data is
//                                         GeoJSON (points, areas, lines) or a CSV of points. Refine the file, then apply
//   acw apply  charts/<name>.chart.json   create or update the chart (checks, read-back, preview;
//                                         --no-preview skips the image)
//   acw check  charts/<name>.chart.json   validate without changing anything
//   acw pull   <chart id> [name]          bring an existing Datawrapper chart into this folder
//   acw preview <name>                    save a fresh preview image
//   acw publish <name> --confirm          publish committed, pushed work (the safety hook asks first); records
//                                         the commit, script, data and inputs, then records the version in the
//                                         app's history for Word. --dry-run: check and show only
//   acw record <name>                     record the chart's published version in the app's history (if
//                                         acw publish couldn't reach the app)
//   acw settings <type> [search]          setting names for a chart type, with defaults, values and labels
//   acw basemaps <search>                 map basemaps (id, label, key attributes) for choropleth/symbol maps;
//                                         acw basemaps <id> --key=<attr> lists the values data must match
//   acw boundaries <file> [--key=<prop>]  check your own boundary file (GeoJSON/TopoJSON): regions, properties
//                                         that work as keys, and how it will be prepared for upload
//   acw list                              charts in this folder
//   acw doctor                            check the setup
//   acw toolkit                           path of the toolkit, for scripts: import from it
//   acw version                           acw's version
//   acw help                              this list
//
// acw ships in the auto-chart wrapper Claude Code plugin. Every chart change goes through its toolkit: settings are checked against
// Datawrapper's own catalog, read back after sending, and rule-checked. Nothing is ever deleted.

import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { inferFormats, inferSource, mapAxes, typeDefaults } from "./defaults.ts";
import {
  BasemapError,
  checkChart,
  createChart,
  customBasemapSettings,
  deepMerge,
  dwApi,
  DwApiError,
  editorDefaultsFor,
  firstColumnIsYears,
  frameMarkers,
  LocatorError,
  markersFromCsv,
  markersFromGeoJson,
  prepareBasemap,
  normalizeProjection,
  projectionWarning,
  PROJECTIONS,
  publishChart,
  suggestProjection,
  rangeAnnotation,
  readBack,
  settingsDiff,
  templateFor,
  textAnnotation,
  typeInfo,
  updateChart,
  validateMetadata,
  yearAxisDefaults,
  yearPosition,
  type DwApi as Api,
  type DwChartInfo,
  type GeoJsonFeatureCollection,
  type Json,
  type Marker,
  type MarkersReport,
  type Metadata,
  type TopoJson,
} from "../lib/datawrapper/toolkit/index.ts";

const PLUGIN = resolve(dirname(new URL(import.meta.url).pathname), "..");
const VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8")).version ?? "unknown";
  } catch {
    return "unknown";
  }
})();
/** The chart workspace: the nearest folder at or above the current one that has acw.json. */
function findWorkspace(from: string): string | null {
  for (let d = resolve(from); ; d = dirname(d)) {
    if (existsSync(join(d, "acw.json"))) return d;
    if (dirname(d) === d) return null;
  }
}
const WORKSPACE = findWorkspace(process.cwd());
const ROOT = WORKSPACE ?? process.cwd();
function needWorkspace(): void {
  if (!WORKSPACE) fail(`not in a chart workspace (no acw.json in ${process.cwd()} or above). Make one with "acw init <folder>", or cd into one.`);
}
const CHARTS = join(ROOT, "charts");
const PREVIEWS = join(ROOT, ".acw", "previews");
const YEAR_AXIS_TYPES = new Set(["d3-lines", "d3-area", "multiple-lines"]);

interface Note {
  x: Json;
  y: Json;
  text: string;
  [k: string]: Json;
}
interface Range {
  axis: "x" | "y";
  from: Json;
  to?: Json;
  [k: string]: Json | undefined;
}
interface ChartFile {
  name: string;
  /** Datawrapper chart id, filled in by the first apply */
  id: string | null;
  type: string;
  title: string;
  /** CSV file, relative to this folder (locator-map: GeoJSON of points/areas/lines, a CSV of points, or {"markers": [...]}) */
  data: string;
  /** the script in analysis/ that writes `data` (found automatically when it names the file) */
  script?: string;
  /** files the script reads that git doesn't keep (e.g. data/raw downloads): fingerprinted at publish */
  inputs?: string[];
  language?: string;
  theme?: string;
  /** settings that differ from Datawrapper's defaults: { visualize, describe, annotate, axes, data } */
  settings: Metadata;
  /** text notes, positions in data units (a year axis takes the year) */
  notes?: Note[];
  /** shaded ranges or lines: { axis: "x" | "y", from, to? } */
  ranges?: Range[];
  /**
   * your own boundaries for a choropleth or symbol map (instead of a Datawrapper basemap): a GeoJSON or
   * TopoJSON file in this folder, the region property that matches the data's key column, and optionally
   * the TopoJSON object, the projection (default: chosen for the area) and a size target in KB (default 400)
   */
  basemap?: { file: string; key: string; regions?: string; projection?: string; maxKB?: number };
  /** setting paths the catalog doesn't know but which came from the live chart (kept; checked as warnings) */
  unverified?: string[];
  /** written by acw: when and from what this chart was last applied */
  lastApplied?: { at: string; commit: string | null; fingerprint: string; version: number; source?: string };
}

// ---------------------------------------------------------------------------------------------

const out = (s = "") => process.stdout.write(s + "\n");
const fail = (msg: string): never => {
  process.stderr.write(`acw: ${msg}\n`);
  process.exit(1);
};

function api(): Api {
  const token = process.env.DATAWRAPPER_ACCESS_TOKEN;
  if (!token) fail("DATAWRAPPER_ACCESS_TOKEN is not set. See SETUP.md.");
  return dwApi(token!);
}

/** The auto-chart wrapper app, which keeps every published version for Word. */
const APP_URL = (process.env.ACW_APP_URL || "https://auto-chart-wrapper.vercel.app").replace(/\/$/, "");

/**
 * Tells the app a version was just published, so it's recorded even if the Datawrapper webhook is
 * off or misses it (Datawrapper keeps no list of past versions: a missed one can't be fetched later).
 * The Datawrapper token proves which account is asking; the app never stores it.
 */
async function recordInApp(id: string, version: number): Promise<{ ok: boolean; message: string }> {
  const token = process.env.DATAWRAPPER_ACCESS_TOKEN!;
  try {
    const res = await fetch(`${APP_URL}/api/datawrapper/published`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id, version }),
      signal: AbortSignal.timeout(90_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; results?: { status: string; detail: string | null }[] };
    if (!res.ok) {
      const why = body.error ?? body.results?.find((r) => r.status === "failed")?.detail ?? `HTTP ${res.status}`;
      return { ok: false, message: why };
    }
    const status = body.results?.[0]?.status ?? "recorded";
    return { ok: true, message: status === "superseded" ? `version ${version} was already replaced by a later publish` : `version ${version} is in the history for Word` };
  } catch (e) {
    return { ok: false, message: `couldn't reach ${APP_URL} (${(e as Error).message})` };
  }
}

function gitCommit(): string | null {
  try {
    const sha = execSync("git rev-parse --short HEAD", { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain", { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${sha}+uncommitted` : sha;
  } catch {
    return null;
  }
}

const git = (args: string): string => execSync(`git ${args}`, { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
const tryGit = (args: string): string | null => {
  try {
    return git(args);
  } catch {
    return null;
  }
};

/** The script that writes the chart's data: `script` in the chart file, else the one analysis/ file naming the CSV. */
function findScript(chart: ChartFile): string | null {
  if (chart.script) return chart.script;
  const dir = join(ROOT, "analysis");
  if (!existsSync(dir)) return null;
  const name = basename(chart.data);
  const hits = readdirSync(dir)
    .filter((f) => /\.(py|R|r|ts|js|sql)$/.test(f))
    .filter((f) => readFileSync(join(dir, f), "utf8").includes(name));
  if (hits.length === 1) return `analysis/${hits[0]}`;
  // several scripts mention it (one writes it, others read it): the one named like the CSV writes it
  const stem = name.replace(/\.(csv|geojson|json)$/, "");
  const named = hits.filter((f) => f.replace(/\.[^.]+$/, "") === stem);
  if (named.length === 1) return `analysis/${named[0]}`;
  // …or the one whose line naming it is an output (OUT = …, to_csv, write.csv, open(…, "w"))
  const writes = hits.filter((f) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .some((l) => l.includes(name) && /\bOUT|output|to_csv|to_file|write[._]?csv|write\(|["']w["']/i.test(l)),
  );
  return writes.length === 1 ? `analysis/${writes[0]}` : null;
}

/** sha256 of a file, read in chunks (raw downloads can be hundreds of MB). */
function sha256File(path: string): string {
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  const buf = Buffer.alloc(1 << 20);
  try {
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

/** What the chart file asks for (everything but what acw writes back), plus its data: changes when either does. */
function sourceHash(chart: ChartFile, csv: string): string {
  // script and inputs describe where the data came from, not the chart: editing them needs no re-apply
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { lastApplied: _ignored, id: _id, script: _s, inputs: _i, ...rest } = chart;
  const h = createHash("sha1").update(JSON.stringify(rest)).update(csv);
  if (chart.basemap && existsSync(resolve(ROOT, chart.basemap.file))) h.update(sha256File(resolve(ROOT, chart.basemap.file)));
  return h.digest("hex").slice(0, 16);
}

/** Reads and prepares a chart's own boundary file for upload (see prepareBasemap). */
function chartBasemap(chart: ChartFile) {
  const b = chart.basemap!;
  if (!b.file || !b.key) fail(`"basemap" needs "file" and "key" (the region property that matches the data's key column)`);
  if (b.projection && !normalizeProjection(b.projection)) fail(`basemap projection "${b.projection}": use one of ${PROJECTIONS.join(", ")}, or leave it out to have one chosen for the area`);
  const abs = resolve(ROOT, b.file);
  if (!existsSync(abs)) fail(`boundary file ${b.file} not found`);
  let parsed: GeoJsonFeatureCollection | TopoJson;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    return fail(`${b.file} isn't valid JSON (GeoJSON or TopoJSON). Shapefiles: convert first, e.g. geopandas.read_file("x.shp").to_crs(4326).to_file("x.geojson", driver="GeoJSON")`);
  }
  try {
    const p = prepareBasemap(parsed, { keyAttr: b.key, regions: b.regions, maxBytes: b.maxKB ? b.maxKB * 1000 : undefined });
    const json = JSON.stringify(p.topojson);
    const suggested = suggestProjection(p.topojson.bbox);
    const projection = normalizeProjection(b.projection) ?? suggested.projection;
    return {
      ...p,
      json,
      sha256: createHash("sha256").update(json).digest("hex"),
      fileSha256: sha256File(abs),
      projection,
      projectionNote: b.projection ? null : `${projection} (chosen: ${suggested.why}; set "projection" to change it)`,
      projectionWarning: projectionWarning(projection, p.topojson.bbox),
    };
  } catch (e) {
    if (e instanceof BasemapError) return fail(`${b.file}: ${e.message}`);
    throw e;
  }
}

const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`);

/** https URL of the repo's origin (GitHub, GitLab…), for links from the Word add-in; null when there is none. */
function repoUrl(): string | null {
  const u = tryGit("remote get-url origin");
  if (!u) return null;
  const m = u.match(/^git@([^:]+):(.+?)(\.git)?$/);
  if (m) return `https://${m[1]}/${m[2]}`;
  return /^https:\/\//.test(u) ? u.replace(/\.git$/, "").replace(/\/\/[^@/]+@/, "//") : null;
}

/**
 * Where a chart came from, stored in the chart as custom.acw and so in every published version the app
 * records. `published: true` only from acw publish, which first makes sure all of it is committed, and
 * then `forVersion` is the version it publishes: the record stays in the chart, so a later publish made
 * in Datawrapper carries it too, and the app trusts it only for that version.
 */
function provenance(chart: ChartFile, file: string, csv: string, published: boolean, forVersion?: number) {
  const script = findScript(chart);
  const head = tryGit("rev-parse HEAD");
  const inputs = (chart.inputs ?? []).map((p) => {
    const abs = resolve(ROOT, p);
    return { path: p, sha256: existsSync(abs) ? sha256File(abs) : null, inGit: tryGit(`ls-files --error-unmatch -- "${p}"`) !== null };
  });
  return {
    v: 1,
    published,
    ...(published && forVersion ? { forVersion } : {}),
    file: relative(ROOT, file),
    script,
    // the exact script version: git's id for its contents at this commit
    scriptBlob: script && head ? tryGit(`rev-parse "HEAD:${script}"`) : null,
    data: chart.data,
    dataSha256: createHash("sha256").update(csv).digest("hex"),
    inputs,
    ...(chart.basemap
      ? { basemap: { path: chart.basemap.file, sha256: existsSync(resolve(ROOT, chart.basemap.file)) ? sha256File(resolve(ROOT, chart.basemap.file)) : null, inGit: tryGit(`ls-files --error-unmatch -- "${chart.basemap.file}"`) !== null } }
      : {}),
    commit: head,
    // unsaved changes to the files above (always false from acw publish, which refuses them)
    uncommitted: head
      ? git(`status --porcelain -- ${[relative(ROOT, file), chart.data, ...(script ? [script] : []), ...(chart.inputs ?? []), ...(chart.basemap ? [chart.basemap.file] : [])].map((p) => `"${p}"`).join(" ")}`).length > 0
      : null,
    repo: repoUrl(),
    tool: { name: "acw", version: VERSION },
    at: new Date().toISOString(),
  };
}

function chartPath(arg: string): string {
  if (arg.endsWith(".json")) return resolve(arg);
  return join(CHARTS, `${arg}.chart.json`);
}

function load(arg: string): { file: string; chart: ChartFile } {
  const file = chartPath(arg);
  if (!existsSync(file)) fail(`no chart file ${relative(ROOT, file)} (acw list shows the charts here)`);
  const chart = JSON.parse(readFileSync(file, "utf8")) as ChartFile;
  for (const k of ["name", "type", "title", "data"] as const) if (!chart[k]) fail(`${relative(ROOT, file)} is missing "${k}"`);
  chart.settings ??= {};
  return { file, chart };
}

function save(file: string, chart: ChartFile) {
  writeFileSync(file, JSON.stringify(chart, null, 2) + "\n");
}

/**
 * The chart's data as sent to Datawrapper: the CSV, or for a locator map the marker JSON
 * ({"markers": [...]}) built from the data file. Same input, same text, so change detection works.
 */
function readCsv(chart: ChartFile): string {
  const p = resolve(ROOT, chart.data);
  if (!existsSync(p)) fail(`data file ${chart.data} not found (run the analysis script that writes it?)`);
  const text = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  return chart.type === "locator-map" ? JSON.stringify({ markers: locatorMarkers(chart, text).markers }) : text;
}

const markerCache = new Map<string, { markers: Marker[]; report: MarkersReport | null }>();
/** Locator-map markers from the data file: GeoJSON, a CSV of points, or saved markers ({"markers": [...]}, from acw pull). */
function locatorMarkers(chart: ChartFile, text?: string): { markers: Marker[]; report: MarkersReport | null } {
  const hit = markerCache.get(chart.data);
  if (hit) return hit;
  text ??= readFileSync(resolve(ROOT, chart.data), "utf8").replace(/\r\n/g, "\n");
  let r: { markers: Marker[]; report: MarkersReport | null };
  try {
    if (/\.csv$/i.test(chart.data)) r = markersFromCsv(text);
    else {
      const parsed = JSON.parse(text) as { markers?: Marker[] };
      r = Array.isArray(parsed.markers) ? { markers: parsed.markers, report: null } : markersFromGeoJson(parsed);
    }
  } catch (e) {
    if (e instanceof LocatorError || e instanceof SyntaxError) fail(`${chart.data}: ${e.message}`);
    throw e;
  }
  markerCache.set(chart.data, r!);
  return r!;
}

/** The chart file's own settings plus its notes/ranges (what gets validated; the template is trusted). */
function ownMetadata(chart: ChartFile, csv: string): Metadata {
  const full = desiredMetadata(chart, csv, false);
  return full;
}

/** What a chart should look like in Datawrapper: the editor's defaults + the file's settings + notes/ranges. */
function desiredMetadata(chart: ChartFile, csv: string, withTemplate = true): Metadata {
  const yearAxis = YEAR_AXIS_TYPES.has(chart.type) && firstColumnIsYears(csv);
  const notes = (chart.notes ?? []).map((n) => textAnnotation({ ...n, x: yearPosition(n.x, yearAxis), y: n.y, text: n.text }));
  const ranges = (chart.ranges ?? []).map((r) =>
    rangeAnnotation({ ...(r as Record<string, Json>), axis: r.axis, from: r.axis === "x" ? yearPosition(r.from, yearAxis) : r.from, to: r.to === undefined ? undefined : r.axis === "x" ? yearPosition(r.to, yearAxis) : r.to }),
  );
  const s = chart.settings;
  const visualize = {
    ...(yearAxisDefaults(chart.type, csv).visualize ?? {}),
    ...(s.visualize ?? {}),
    // notes and ranges listed in the file are the full set: replace, don't append
    ...(chart.notes ? { "text-annotations": notes } : {}),
    ...(chart.ranges ? { "range-annotations": ranges } : {}),
  };
  // a locator map with no view of its own is framed around its markers (Datawrapper would show the whole world)
  if (chart.type === "locator-map" && !(s.visualize as Record<string, Json> | undefined)?.view) {
    const view = frameMarkers(locatorMarkers(chart).markers);
    if (view) (visualize as Record<string, Json>).view = view as unknown as Json;
  }
  const own = { ...s, visualize } as Metadata;
  return withTemplate ? templateFor(chart.type, own) : own;
}

/** Fingerprint of a chart's state in Datawrapper, to notice edits made outside this folder. */
function fingerprint(c: DwChartInfo, csv: string): string {
  const md = JSON.parse(JSON.stringify(c.metadata)) as Metadata;
  delete md.publish?.["embed-width"];
  delete md.publish?.["embed-height"];
  delete md.publish?.["chart-height"];
  delete md.publish?.["embed-codes"];
  delete md.custom?.acw;
  const sorted = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : Array.isArray(v) ? v.map(sorted) : v;
  return createHash("sha1").update(JSON.stringify({ t: c.title, type: c.type, md: sorted(md), d: csv.trim().replace(/\r\n/g, "\n") })).digest("hex").slice(0, 16);
}

async function savePreview(a: Api, id: string, name: string): Promise<string> {
  mkdirSync(PREVIEWS, { recursive: true });
  for (let i = 0; ; i++) {
    try {
      const png = await a.export(id, "png", { zoom: 2, margin: 10 });
      const p = join(PREVIEWS, `${name}.png`);
      writeFileSync(p, png);
      return relative(ROOT, p);
    } catch (e) {
      const status = e instanceof DwApiError ? e.status : 0;
      if (i >= 3 || (status && status < 500 && status !== 429)) throw e;
      await new Promise((r) => setTimeout(r, 2500 * 2 ** i));
    }
  }
}

function log(chart: ChartFile, line: Record<string, unknown>) {
  appendFileSync(join(CHARTS, `${chart.name}.log`), JSON.stringify({ at: new Date().toISOString(), ...line }) + "\n");
}

const links = (id: string) => ({ editor: `https://app.datawrapper.de/edit/${id}/visualize` });

// ---------------------------------------------------------------------------------------------

/** Validate, treating errors on settings marked "unverified" (they came from the live chart) as warnings. */
function validate(chart: ChartFile, metadata: Metadata) {
  const r = validateMetadata(chart.type, metadata);
  const unverified = new Set(chart.unverified ?? []);
  const soft = r.errors.filter((e) => unverified.has(e.path));
  const errors = r.errors.filter((e) => !unverified.has(e.path));
  const warnings = [...r.warnings, ...soft.map((e) => ({ ...e, level: "warning" as const, message: `unverified (came from the live chart): ${e.message}` }))];
  return { ok: errors.length === 0, errors, warnings };
}

async function cmdCheck(arg: string) {
  const { chart } = load(arg);
  if (!typeInfo(chart.type)) fail(`unknown chart type "${chart.type}"`);
  const csv = readCsv(chart);
  const r = validate(chart, ownMetadata(chart, csv));
  for (const e of r.errors) out(`ERROR   ${e.path}: ${e.message}${e.suggestions?.length ? ` (did you mean ${e.suggestions.join(", ")}?)` : ""}`);
  for (const w of r.warnings) out(`warning ${w.path}: ${w.message}`);
  const script = findScript(chart);
  out(script ? `script: ${script}` : `warning: no script found for ${chart.data}; add "script": "analysis/<file>" (needed to publish)`);
  out(r.ok ? `ok: ${chart.name} (${chart.type}) is valid${r.warnings.length ? ` with ${r.warnings.length} warning(s)` : ""}` : `${r.errors.length} error(s): fix the chart file; nothing was sent`);
  if (!r.ok) process.exit(1);
}

/** Locator maps take their markers as JSON; every other type takes CSV. */
const dataFor = (chart: ChartFile, text: string) => (chart.type === "locator-map" ? { jsonData: JSON.parse(text) as unknown } : { data: text });

async function cmdApply(arg: string, flags: Set<string>) {
  const t0 = Date.now();
  const { file, chart } = load(arg);
  const csv = readCsv(chart);
  const a = api();
  const metadata = desiredMetadata(chart, csv);
  const v = validate(chart, ownMetadata(chart, csv));
  // your own boundaries: prepared now (so a bad file stops here), settings added after validation
  // (the catalog doesn't list the editor's basemap fields), uploaded only when they changed
  const map = chart.basemap ? chartBasemap(chart) : null;
  if (map) {
    if (!/maps-(choropleth|symbols)/.test(chart.type)) fail(`"basemap" is for d3-maps-choropleth and d3-maps-symbols charts, not ${chart.type}`);
    metadata.visualize = { ...(metadata.visualize ?? {}), ...customBasemapSettings({ regions: map.regions, keyAttr: chart.basemap!.key, projection: map.projection, filename: basename(chart.basemap!.file) }) } as Metadata["visualize"];
  }
  let uploaded = false;
  if (!v.ok && !flags.has("--allow-unverified")) {
    for (const e of v.errors) out(`ERROR ${e.path}: ${e.message}${e.suggestions?.length ? ` (did you mean ${e.suggestions.join(", ")}?)` : ""}`);
    fail("settings rejected; nothing was sent");
  }

  let id = chart.id;
  if (id) {
    // someone changed it in Datawrapper (or through Claude chat) since the last apply?
    const live = await a.getChart(id);
    const liveCsv = await a.getData(id).catch(() => "");
    if (chart.lastApplied && fingerprint(live, liveCsv) !== chart.lastApplied.fingerprint && !flags.has("--force")) {
      out(`The chart ${id} was changed outside this folder since it was last applied (${chart.lastApplied.at}).`);
      out(`Run "acw pull ${id} ${chart.name}" to bring those changes into the chart file first, or "acw apply ${relative(ROOT, file)} --force" to overwrite them.`);
      process.exit(2);
    }
    const liveBasemap = (live.metadata.custom as { acwBasemap?: { sha256?: string } } | undefined)?.acwBasemap;
    if (map && liveBasemap?.sha256 !== map.sha256) {
      await a.putAsset(id, `${id}.map.json`, map.json);
      uploaded = true;
    }
    await updateChart(a, id, { title: chart.title, type: chart.type, language: chart.language, theme: chart.theme, metadata, ...dataFor(chart, csv), strict: false });
  } else {
    const r = await createChart(a, { type: chart.type, title: chart.title, language: chart.language, theme: chart.theme, metadata, ...dataFor(chart, csv), strict: false });
    id = r.chart.id;
    if (map) {
      await a.putAsset(id, `${id}.map.json`, map.json);
      uploaded = true;
    }
  }

  const commit = gitCommit();
  // custom.acwBasemap says which prepared boundaries the chart has, so unchanged ones aren't uploaded again
  const acwBasemap = map ? { sha256: map.sha256, file: chart.basemap!.file, kept: map.report.kept, bytes: map.report.bytesOut } : undefined;
  await a.updateChart(id!, { metadata: { custom: { acw: provenance(chart, file, csv, false), ...(acwBasemap ? { acwBasemap } : {}) } } });
  const after = await a.getChart(id!);
  const notStored = readBack(metadata, after.metadata).map((n) => n.path);
  const checks = await checkChart(a, after, csv);
  chart.id = id!;
  chart.lastApplied = { at: new Date().toISOString(), commit, fingerprint: fingerprint(after, csv), version: after.publicVersion, source: sourceHash(chart, csv) };
  save(file, chart);
  const preview = flags.has("--no-preview") ? null : await savePreview(a, id!, chart.name);
  log(chart, { action: "apply", id, commit, checks, notStored, warnings: v.warnings.map((w) => w.path) });

  out(`${chart.id === arg ? "" : ""}applied ${chart.name} → ${id} (${after.publicVersion ? `published v${after.publicVersion}; this draft is not published` : "not published"}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (map) {
    const r = map.report;
    out(
      `boundaries: ${chart.basemap!.file}: ${r.regions} regions, ${kb(r.bytesIn)} → ${kb(r.bytesOut)} (${r.kept < 1 ? `kept ${Math.round(r.kept * 100)}% of the border detail` : "full detail"}${r.overTarget ? `; over the ${chart.basemap!.maxKB ?? 400} KB target so no region disappears` : ""}), ${uploaded ? "uploaded" : "unchanged"}`,
    );
    if (map.projectionNote) out(`  - projection: ${map.projectionNote}`);
    if (map.projectionWarning) out(`  - projection warning: ${map.projectionWarning}`);
    if (r.noGeometry) out(`  - ${r.noGeometry} feature(s) without a shape were left out`);
    if (r.duplicateKeys.length) out(`  - ${r.duplicateKeys.length} key value(s) are used by more than one region (they share one data value): ${r.duplicateKeys.slice(0, 5).join(", ")}`);
  }
  if (chart.type === "locator-map") {
    const { markers, report } = locatorMarkers(chart);
    const own = (chart.settings.visualize as Record<string, Json> | undefined)?.view;
    out(
      `markers: ${report ? `${report.points} point(s), ${report.areas} area(s), ${report.lines} line(s)` : `${markers.length} from ${chart.data}`}, ${kb(Buffer.byteLength(csv))}; view: ${own ? "set in the chart file" : "framed around the markers"}`,
    );
    for (const s of report?.skipped.slice(0, 5) ?? []) out(`  - left out: ${s}`);
    if (Buffer.byteLength(csv) > 2_000_000) out(`  - the markers are large (${kb(Buffer.byteLength(csv))}): simplify the shapes in the script (e.g. gdf.simplify(0.001)) so the map loads quickly`);
  }
  out(`checks: ${checks.length ? "" : "ok"}`);
  for (const c of checks) out(`  - ${c}`);
  if (notStored.length) out(`not stored as sent: ${notStored.join(", ")}`);
  for (const w of v.warnings) out(`warning ${w.path}: ${w.message}`);
  if (preview) out(`preview: ${preview}`);
  out(`editor:  ${links(id!).editor}`);
}

async function cmdPull(id: string, name?: string) {
  if (!/^[A-Za-z0-9]{5}$/.test(id ?? "")) fail("usage: acw pull <chart id> [name]");
  const a = api();
  const [c, csv] = await Promise.all([a.getChart(id), a.getData(id)]);
  const slug = name ?? (c.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || id.toLowerCase());
  const file = join(CHARTS, `${slug}.chart.json`);
  // a locator map's data is its markers (JSON), kept as-is; its view stays in the settings
  const dataPath = join("data", "clean", c.type === "locator-map" ? `${slug}.markers.json` : `${slug}.csv`);
  const settings = settingsDiff(c.metadata, editorDefaultsFor(c.type) ?? {});
  delete settings.custom;
  // an uploaded basemap comes into the folder as a boundary file, referenced by "basemap"
  let basemap: ChartFile["basemap"];
  const cv = c.metadata.visualize as Record<string, Json> | undefined;
  if (cv?.basemap === "custom_upload" && typeof cv["map-key-attr"] === "string") {
    const geo = join("data", "geo", `${slug}.topojson`);
    mkdirSync(join(ROOT, "data", "geo"), { recursive: true });
    writeFileSync(join(ROOT, geo), await a.getAsset(id, `${id}.map.json`));
    basemap = {
      file: geo,
      key: cv["map-key-attr"],
      ...(typeof cv.basemapRegions === "string" ? { regions: cv.basemapRegions } : {}),
      ...(typeof cv.basemapProjection === "string" && normalizeProjection(cv.basemapProjection) ? { projection: normalizeProjection(cv.basemapProjection)! } : {}),
    };
    const sv = settings.visualize as Record<string, Json> | undefined;
    if (sv) for (const k of ["basemap", "basemapFilename", "basemapProjection", "basemapRegions", "map-key-attr"]) delete sv[k];
  }
  // Leftovers Datawrapper ignores: fields that don't exist inside items (e.g. a table column's
  // "barChart"; the real name is showAsBar) are dropped. Unknown top-level names that Datawrapper
  // itself may have written are kept but marked unverified.
  const dropped: string[] = [];
  const unverified: string[] = [];
  for (const e of validateMetadata(c.type, settings).errors) {
    const parts = e.path.split(".");
    if (/is not a field of/.test(e.message)) {
      let o: Record<string, Json> | undefined = settings as unknown as Record<string, Json>;
      for (const p of parts.slice(0, -1)) o = (o?.[p] as Record<string, Json> | undefined) ?? undefined;
      if (o) delete o[parts[parts.length - 1]];
      dropped.push(e.path);
    } else unverified.push(e.path);
  }
  mkdirSync(CHARTS, { recursive: true });
  mkdirSync(join(ROOT, "data", "clean"), { recursive: true });
  writeFileSync(join(ROOT, dataPath), csv.endsWith("\n") ? csv : csv + "\n");
  const chart: ChartFile = {
    name: slug,
    id,
    type: c.type,
    title: c.title,
    data: dataPath,
    ...(basemap ? { basemap } : {}),
    ...(c.language ? { language: c.language } : {}),
    ...(c.theme ? { theme: c.theme } : {}),
    settings,
    ...(unverified.length ? { unverified } : {}),
    lastApplied: { at: new Date().toISOString(), commit: gitCommit(), fingerprint: fingerprint(c, csv), version: c.publicVersion },
  };
  save(file, chart);
  log(chart, { action: "pull", id });
  out(`pulled ${id} → ${relative(ROOT, file)} and ${dataPath}${basemap ? ` and its boundaries ${basemap.file}` : ""} (${c.type}, ${c.publicVersion ? `published v${c.publicVersion}` : "not published"})`);
  if (dropped.length) out(`dropped settings Datawrapper ignores (wrong names): ${dropped.join(", ")}; they'll be removed from the chart on the next apply only if you also clear them there`);
  if (unverified.length) out(`kept but marked unverified (not in the catalog): ${unverified.join(", ")}`);
}

async function cmdPreview(arg: string) {
  const { chart } = load(arg);
  if (!chart.id) fail(`${chart.name} hasn't been applied yet`);
  out(`preview: ${await savePreview(api(), chart.id!, chart.name)}`);
}

async function cmdPublish(arg: string, flags: Set<string>) {
  const { file, chart } = load(arg);
  if (!chart.id) fail(`${chart.name} hasn't been applied yet`);
  const dryRun = flags.has("--dry-run");
  if (!dryRun && !flags.has("--confirm")) fail(`publishing is permanent and updates Word documents that use this chart. Run "acw publish ${chart.name} --confirm" once the user has said yes.`);
  // Every published version records the commit, script and data it came from, so all of it must be
  // committed, and the chart in Datawrapper must be exactly what that committed chart file describes.
  const csvLocal = readCsv(chart);
  const script = findScript(chart);
  if (!script) fail(`${chart.name} has no script: add "script": "analysis/<file>" to ${relative(ROOT, file)} (the script that writes ${chart.data})`);
  if (!existsSync(resolve(ROOT, script!))) fail(`script ${script} not found`);
  if (!tryGit("rev-parse HEAD")) fail("this folder isn't a git repository with commits yet; publishing records the commit it came from");
  const missing = (chart.inputs ?? []).filter((p) => !existsSync(resolve(ROOT, p)));
  if (missing.length) fail(`input file(s) not found: ${missing.join(", ")}`);
  if (chart.basemap && !existsSync(resolve(ROOT, chart.basemap.file))) fail(`boundary file ${chart.basemap.file} not found`);
  const mustBeClean = [relative(ROOT, file), chart.data, script!, ...(chart.inputs ?? []), ...(chart.basemap ? [chart.basemap.file] : [])];
  const dirty = git(`status --porcelain -- ${mustBeClean.map((p) => `"${p}"`).join(" ")}`);
  if (dirty) fail(`commit first: publishing records the commit, so these must have no unsaved changes:\n${dirty}`);
  // the Word add-in links to the commit, so it must be on the shared repository too
  if (tryGit("remote get-url origin")) {
    tryGit("fetch -q origin");
    if (!tryGit("branch -r --contains HEAD")) fail(`push first: commit ${git("rev-parse --short HEAD")} isn't on the shared repository yet (git push), and the published version will link to it`);
  }
  if (chart.lastApplied?.source !== sourceHash(chart, csvLocal)) {
    fail(`the chart file or its data changed since the last apply; run "acw apply ${relative(ROOT, file)}", commit, then publish`);
  }
  const a = api();
  const [live, csv] = await Promise.all([a.getChart(chart.id!), a.getData(chart.id!)]);
  if (chart.lastApplied && fingerprint(live, csv) !== chart.lastApplied.fingerprint) {
    fail(`the chart was changed outside this folder since it was last applied; pull or apply first so what's published matches the chart file`);
  }
  const prov = provenance(chart, file, csvLocal, true, (live.publicVersion ?? 0) + 1);
  if (dryRun) {
    out(`ready to publish ${chart.name} (${chart.id}); it would record:`);
    out(JSON.stringify(prov, null, 2));
    return;
  }
  await a.updateChart(chart.id!, { metadata: { custom: { acw: prov } } });
  const r = await publishChart(a, chart.id!, { confirm: chart.id! });
  chart.lastApplied = { ...(chart.lastApplied ?? { at: "", commit: null, fingerprint: "" }), version: r.version };
  save(file, chart);
  log(chart, { action: "publish", id: chart.id, version: r.version, commit: prov.commit, script: prov.script, scriptBlob: prov.scriptBlob });
  out(`published ${chart.name} (${chart.id}) as version ${r.version}: ${r.url}`);
  out(`recorded: ${prov.script} at commit ${prov.commit!.slice(0, 7)}${prov.inputs.length ? `, ${prov.inputs.length} input file(s) fingerprinted` : ""}`);
  const rec = await recordInApp(chart.id!, r.version);
  if (rec.ok) out(`history: ${rec.message}`);
  else {
    out(`warning: published, but not yet recorded in the history for Word: ${rec.message}`);
    out(`  If the Datawrapper webhook is on it will record it. Otherwise run "acw record ${chart.name}" now, before publishing this chart again.`);
  }
}

async function cmdRecord(arg: string) {
  const { chart } = load(arg);
  if (!chart.id) fail(`${chart.name} hasn't been applied yet`);
  const live = await api().getChart(chart.id!);
  if (!live.publicVersion) fail(`${chart.name} (${chart.id}) isn't published`);
  const rec = await recordInApp(chart.id!, live.publicVersion);
  if (!rec.ok) fail(`couldn't record ${chart.name} v${live.publicVersion}: ${rec.message}`);
  out(`${chart.name} (${chart.id}): ${rec.message}`);
}

async function cmdNew(name: string, type: string, csvPath: string, title: string) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) fail(`name "${name}": use lowercase letters, digits and hyphens (it becomes charts/${name}.chart.json)`);
  const file = join(CHARTS, `${name}.chart.json`);
  if (existsSync(file)) fail(`charts/${name}.chart.json already exists; edit it and run acw apply`);
  if (!typeInfo(type)) fail(`unknown chart type "${type}" (common: d3-bars, column-chart, d3-lines, tables, d3-scatter-plot, d3-maps-choropleth; the skill lists more)`);
  const data = relative(ROOT, resolve(csvPath));
  if (!existsSync(resolve(ROOT, data))) fail(`data file ${data} not found`);
  const opt = (k: string) => [...flags].find((f) => f.startsWith(`--${k}=`))?.slice(k.length + 3);
  const settings: Metadata = {};
  let basemapFile: ChartFile["basemap"];
  if (/maps-(choropleth|symbols)/.test(type)) {
    const basemap = opt("basemap");
    const boundaries = opt("boundaries");
    const key = opt("key");
    // symbol maps are placed by latitude/longitude, so the region key only names the regions
    const symbols = type === "d3-maps-symbols";
    if ((!basemap && !boundaries) || (!key && !symbols)) {
      fail(`maps need --basemap=<id> --key=<attribute> (a Datawrapper basemap: acw basemaps <search>) or --boundaries=<file> --key=<property> (your own; acw boundaries <file> lists the properties)`);
    }
    if (boundaries) {
      const projection = opt("projection");
      if (projection && !normalizeProjection(projection)) fail(`--projection=${projection}: use one of ${PROJECTIONS.join(", ")}, or leave it out to have one chosen for the area`);
      const k = key ?? uniqueProperty(resolve(boundaries));
      if (!k) fail(`no property of ${boundaries} is unique on every region; pass --key=<property> (acw boundaries ${boundaries} lists them)`);
      basemapFile = { file: relative(ROOT, resolve(boundaries)), key: k!, ...(projection ? { projection } : {}) };
    } else settings.visualize = { basemap, ...(key ? { "map-key-attr": key } : {}) } as Metadata["visualize"];
  }
  const chart: ChartFile = { name, id: null, type, title, data, ...(basemapFile ? { basemap: basemapFile } : {}), settings };
  const script = findScript(chart);
  if (script) chart.script = script;
  // a nearly finished first draft: source, number formats and value labels, each reported
  if (!flags.has("--bare")) {
    const csv = readCsv(chart);
    const notes: string[] = [];
    const src = inferSource(ROOT, script);
    if (src) {
      chart.settings = deepMerge(chart.settings, { describe: { "source-name": src.name, ...(src.url ? { "source-url": src.url } : {}) } } as Metadata) as Metadata;
      notes.push(`source: ${src.name}${src.url ? ` (${src.url})` : ""}  [from ${src.from}]`);
    } else notes.push(`source: none found; add "Source: …" to the script's header, or set describe.source-name`);
    const infer = type === "locator-map" ? [] : [inferFormats(csv, `${title} ${data}`, type), typeDefaults(type, csv.trim().split("\n").length - 1), mapAxes(type, csv)];
    if (type === "locator-map") notes.push("view: framed around the markers at every apply (set visualize.view in the chart file to fix your own)");
    for (const inf of infer) {
      chart.settings = deepMerge(chart.settings, inf.settings as Metadata) as Metadata;
      notes.push(...inf.notes);
    }
    out("inferred (check, and change in the chart file if wrong):");
    for (const n of notes) out(`  - ${n}`);
  }
  mkdirSync(CHARTS, { recursive: true });
  save(file, chart);
  out(`wrote charts/${name}.chart.json${script ? ` (script: ${script})` : ""}`);
  // the draft goes up straight away; the preview image comes with the next apply
  const applyFlags = new Set(flags);
  if (!flags.has("--preview")) applyFlags.add("--no-preview");
  await cmdApply(file, applyFlags);
}

function cmdSettings(type: string, search?: string) {
  const info = typeInfo(type);
  if (!info) fail(`unknown chart type "${type}"`);
  // words match in order ("value label"); "|" separates alternatives ("format|number")
  const re = search ? new RegExp(search.split("|").map((w) => w.trim().replace(/[.*+?^${}()[\]\\]/g, "\\$&").replace(/\s+/g, ".*")).join("|"), "i") : null;
  let n = 0;
  for (const [path, st] of Object.entries(info!.settings)) {
    const label = (st.labels ?? [])[0] ?? "";
    if (re && !re.test(`${path} ${(st.labels ?? []).join(" ")}`)) continue;
    n++;
    const vals = st.values?.length ? ` values ${JSON.stringify(st.values).slice(0, 120)}` : "";
    out(`${path}  default ${JSON.stringify(st.default ?? null).slice(0, 60)}${vals}${label ? `  · ${label}` : ""}`);
  }
  if (!n) out(`no settings for ${type} match "${search}" (try a shorter word; the editor's labels are searched too)`);
}

/** The first property with a different value on every region of a boundary file (a usable key). */
function uniqueProperty(abs: string): string | undefined {
  const parsed = JSON.parse(readFileSync(abs, "utf8")) as GeoJsonFeatureCollection | TopoJson;
  const feats = parsed.type === "Topology" ? Object.values(parsed.objects)[0]?.geometries ?? [] : parsed.features;
  const props = (feats as { properties?: Record<string, Json> | null }[]).map((f) => f.properties ?? {});
  const names = [...new Set(props.flatMap((p) => Object.keys(p)))];
  return names.find((n) => new Set(props.map((p) => p[n]).filter((v) => v !== undefined && v !== null && v !== "").map(String)).size === props.length);
}

/** What's in a boundary file, which property can be the key, and how it would be prepared. */
function cmdBoundaries(path: string) {
  const abs = resolve(path);
  if (!existsSync(abs)) fail(`${path} not found`);
  let parsed: GeoJsonFeatureCollection | TopoJson;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    return fail(`${path} isn't valid JSON (GeoJSON or TopoJSON). Shapefiles: convert first, e.g. geopandas.read_file("x.shp").to_crs(4326).to_file("x.geojson", driver="GeoJSON")`);
  }
  const key = [...flags].find((f) => f.startsWith("--key="))?.slice(6);
  const regions = [...flags].find((f) => f.startsWith("--regions="))?.slice(10);
  // a first pass with any property, to read the regions and their properties
  const props = (() => {
    const fc = parsed.type === "Topology" ? null : parsed;
    const feats = fc ? fc.features : (parsed as TopoJson).objects[regions ?? Object.keys((parsed as TopoJson).objects)[0]]?.geometries ?? [];
    return (feats as { properties?: Record<string, Json> | null }[]).map((f) => f.properties ?? {});
  })();
  const names = [...new Set(props.flatMap((p) => Object.keys(p)))];
  out(`${path}: ${props.length} regions${parsed.type === "Topology" ? ` (TopoJSON objects: ${Object.keys((parsed as TopoJson).objects).join(", ")})` : ""}`);
  out("properties (a good key has a value on every region, all different):");
  for (const n of names) {
    const vals = props.map((p) => p[n]).filter((v) => v !== undefined && v !== null && v !== "");
    const unique = new Set(vals.map(String)).size;
    const good = vals.length === props.length && unique === props.length;
    out(`  ${good ? "✓" : " "} ${n}  ${unique} different of ${props.length}${vals.length < props.length ? `, ${props.length - vals.length} missing` : ""}  e.g. ${[...new Set(vals.map((v) => JSON.stringify(v)))].slice(0, 3).join(", ")}`);
  }
  const k = key ?? names.find((n) => new Set(props.map((p) => p[n]).filter((v) => v != null && v !== "").map(String)).size === props.length);
  if (!k) return out("no property works as a key as is; pass --key=<property> to see why");
  try {
    const prepared = prepareBasemap(parsed, { keyAttr: k, regions });
    const r = prepared.report;
    const sp = suggestProjection(prepared.topojson.bbox);
    out(`prepared with key ${k}: ${kb(r.bytesIn)} → ${kb(r.bytesOut)}, ${r.kept < 1 ? `kept ${Math.round(r.kept * 100)}% of the border detail` : "full detail"}${r.overTarget ? " (over the 400 KB target so no region disappears)" : ""}`);
    out(`projection: ${sp.projection} (${sp.why})`);
    if (r.noGeometry) out(`  ${r.noGeometry} feature(s) without a shape will be left out`);
    if (r.duplicateKeys.length) out(`  ${r.duplicateKeys.length} ${k} value(s) used by more than one region: ${r.duplicateKeys.slice(0, 5).join(", ")}`);
    out(`use it: "basemap": { "file": "${relative(process.cwd(), abs)}", "key": "${k}" } in the chart file, or acw new … --boundaries=${relative(process.cwd(), abs)} --key=${k}`);
  } catch (e) {
    if (e instanceof BasemapError) fail(e.message);
    throw e;
  }
}

async function cmdBasemaps(search: string) {
  // acw basemaps <id> --key=<attr>: the valid values, to match data against
  const key = [...flags].find((f) => f.startsWith("--key="))?.slice(6);
  if (key) {
    const values = (await api().basemapKeys(search.trim(), key)).map(String).sort((x, y) => x.localeCompare(y));
    out(`${search.trim()} · ${key}: ${values.length} regions`);
    for (const v of values) out(`  ${v}`);
    return;
  }
  const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, ".*"), "i");
  const all = (await api().basemaps()) as unknown as { id: string; label?: string; title?: string; keys?: { value: string; label: string }[] }[];
  const hits = all.filter((b) => re.test(`${b.id} ${b.label ?? b.title ?? ""}`)).slice(0, 25);
  for (const b of hits) out(`${b.id}  · ${b.label ?? b.title ?? ""}  · keys: ${(b.keys ?? []).map((k) => `${k.value} (${k.label})`).join(", ")}`);
  if (!hits.length) out(`no basemap matches "${search}"`);
}

function cmdHelp() {
  const lines = readFileSync(new URL(import.meta.url), "utf8").split("\n");
  out(lines.slice(0, lines.findIndex((l) => !l.startsWith("//"))).join("\n").replace(/^\/\/ ?/gm, ""));
}

function cmdList() {
  if (!existsSync(CHARTS)) return out("no charts yet");
  for (const f of readdirSync(CHARTS).filter((x) => x.endsWith(".chart.json")).sort()) {
    const c = JSON.parse(readFileSync(join(CHARTS, f), "utf8")) as ChartFile;
    out(`${c.name.padEnd(32)} ${String(c.id ?? "(not applied)").padEnd(14)} ${c.type.padEnd(20)} ${(findScript(c) ?? "(no script)").padEnd(40)} ${c.lastApplied ? `applied ${c.lastApplied.at.slice(0, 16)}${c.lastApplied.version ? `, published v${c.lastApplied.version}` : ""}` : ""}`);
  }
}

async function cmdDoctor() {
  out(`acw ${VERSION} (${PLUGIN})`);
  out(WORKSPACE ? `workspace ${WORKSPACE}` : `no workspace here: "acw init <folder>" makes one`);
  const [maj, min] = process.versions.node.split(".").map(Number);
  out(`node ${process.versions.node} ${maj > 22 || (maj === 22 && min >= 6) ? "ok" : "too old: install Node 22.6 or later"}`);
  out(`git ${gitCommit() !== null ? "ok" : "not set up here (optional, but recommended)"}`);
  if (!process.env.DATAWRAPPER_ACCESS_TOKEN) return out("DATAWRAPPER_ACCESS_TOKEN missing: see SETUP.md");
  try {
    const me = await api().me();
    out(`Datawrapper ok: signed in as ${me.name ?? "(no name)"}`);
  } catch (e) {
    out(`Datawrapper token rejected (${(e as Error).message.slice(0, 80)})`);
  }
  try {
    const res = await fetch(`${APP_URL}/api/datawrapper/published`, { headers: { authorization: `Bearer ${process.env.DATAWRAPPER_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(20_000) });
    const body = (await res.json().catch(() => ({}))) as { connected?: boolean; settings?: string; error?: string };
    if (body.connected) out(`history for Word ok: this Datawrapper account is connected to ${APP_URL}`);
    else if (res.ok) out(`history for Word: this Datawrapper account isn't connected yet; connect it at ${body.settings ?? `${APP_URL}/settings`} so published versions reach Word`);
    else out(`history for Word: couldn't check (${body.error ?? `HTTP ${res.status}`})`);
  } catch (e) {
    out(`history for Word: couldn't reach ${APP_URL} (${(e as Error).message.slice(0, 80)})`);
  }
}

function cmdInit(target: string) {
  const dest = resolve(target);
  const tpl = join(PLUGIN, "template");
  if (findWorkspace(dest) === dest) fail(`${dest} is already a chart workspace`);
  // copy the starter files, never overwriting what's there
  const added: string[] = [];
  const skipped: string[] = [];
  const copy = (rel: string) => {
    const src = join(tpl, rel);
    if (statSync(src).isDirectory()) {
      for (const f of readdirSync(src)) copy(join(rel, f));
      return;
    }
    const to = join(dest, rel === "gitignore" ? ".gitignore" : rel);
    if (existsSync(to)) return void skipped.push(relative(dest, to));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(src, to);
    added.push(relative(dest, to));
  };
  mkdirSync(dest, { recursive: true });
  copy(".");
  writeFileSync(join(dest, "acw.json"), JSON.stringify({ workspace: 1, createdWith: `acw ${VERSION}` }, null, 2) + "\n");
  added.push("acw.json");
  let gitNote = "";
  try {
    execSync("git rev-parse --git-dir", { cwd: dest, stdio: "ignore" });
  } catch {
    try {
      execSync("git init -q", { cwd: dest, stdio: "ignore" });
      gitNote = " (and started a git repository)";
    } catch {
      gitNote = " (git isn't installed: install it before publishing)";
    }
  }
  out(`chart workspace ready at ${dest}${gitNote}`);
  out(`added: ${added.join(", ")}`);
  if (skipped.length) out(`kept existing: ${skipped.join(", ")}`);
  out(`next: install the plugin if needed, add your Datawrapper token and connect Word (SETUP.md), then open this folder in Claude and run "acw doctor"`);
}

// ---------------------------------------------------------------------------------------------

// output piped into head etc. closes early: that's not an error
process.stdout.on("error", (e: NodeJS.ErrnoException) => (e.code === "EPIPE" ? process.exit(0) : undefined));

const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));
const commands: Record<string, () => unknown> = {
  apply: () => cmdApply(args[0] ?? fail("usage: acw apply charts/<name>.chart.json"), flags),
  check: () => cmdCheck(args[0] ?? fail("usage: acw check charts/<name>.chart.json")),
  pull: () => cmdPull(args[0], args[1]),
  preview: () => cmdPreview(args[0] ?? fail("usage: acw preview <name>")),
  publish: () => cmdPublish(args[0] ?? fail("usage: acw publish <name> --confirm"), flags),
  record: () => cmdRecord(args[0] ?? fail("usage: acw record <name>")),
  new: () => (args.length < 4 ? fail('usage: acw new <name> <type> <csv> "<title>"') : cmdNew(args[0], args[1], args[2], args[3])),
  settings: () => cmdSettings(args[0] ?? fail("usage: acw settings <type> [search]"), args.slice(1).join(" ") || undefined),
  basemaps: () => cmdBasemaps(args.join(" ") || fail("usage: acw basemaps <search>")),
  boundaries: () => cmdBoundaries(args[0] ?? fail("usage: acw boundaries <file.geojson|file.topojson> [--key=<property>]")),
  list: cmdList,
  doctor: cmdDoctor,
  init: () => cmdInit(args[0] ?? fail("usage: acw init <folder>")),
  toolkit: () => out(join(PLUGIN, "lib", "datawrapper", "toolkit", "index.ts")),
  version: () => out(VERSION),
  help: cmdHelp,
  "--help": cmdHelp,
};
if (!cmd || !commands[cmd]) {
  cmdHelp();
  process.exit(cmd ? 1 : 0);
}
if (!["init", "toolkit", "version", "help", "--help", "doctor", "settings", "basemaps", "boundaries"].includes(cmd)) needWorkspace();
Promise.resolve(commands[cmd]()).catch((e) => fail(e instanceof DwApiError ? `Datawrapper said ${e.status}: ${e.body.slice(0, 200)}` : (e as Error).message));

