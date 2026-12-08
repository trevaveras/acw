// Locator maps: markers (points, areas, lines) from GeoJSON or a CSV of points, and a view that frames them.
//
// Locator maps take JSON data ({ markers: [...] }), not CSV. Area and line markers carry a GeoJSON feature;
// their defaults below are the ones the locator-map renderer fills in (read from its code, 2026-12-08).
// Without a view the map opens on the whole world (zoom 0, centred on 0,0): frameMarkers() computes one.

import { createHash } from "node:crypto";
import { pointMarker } from "./charts.ts";
import { parseCsv } from "./checks.ts";
import type { Json } from "./api.ts";

type Position = number[];
interface Geometry {
  type: string;
  coordinates?: Json;
  geometries?: Geometry[];
}
interface Feature {
  type: "Feature";
  properties?: Record<string, Json> | null;
  geometry: Geometry | null;
}
export type Marker = { [k: string]: Json };

export class LocatorError extends Error {}

const AREA_DEFAULTS = {
  type: "area",
  visibility: { enabled: true },
  fill: true,
  stroke: true,
  exactShape: false,
  highlight: false,
  properties: { fill: "#000", "fill-opacity": 0.2, stroke: "#888", "stroke-width": 1, "stroke-opacity": 1, "stroke-dasharray": "none", pattern: "solid", "pattern-line-width": 2, "pattern-line-gap": 2 },
  tooltip: { enabled: false, text: "" },
};
const LINE_DEFAULTS = {
  type: "line",
  visibility: { enabled: true },
  exactShape: false,
  properties: { stroke: "#888", "stroke-width": 2, "stroke-opacity": 1, "stroke-dasharray": "none" },
  tooltip: { enabled: false, text: "" },
};

/** The same input always gives the same id, so re-applying unchanged data changes nothing. */
const stableId = (i: number, what: unknown) => createHash("sha256").update(`${i}:${JSON.stringify(what)}`).digest("hex").slice(0, 10);
/** 5 decimals ≈ 1 m: plenty for a map, and keeps the data small */
const round = (c: Json): Json => (typeof c === "number" ? Math.round(c * 1e5) / 1e5 : Array.isArray(c) ? c.map(round) : c);

const str = (p: Record<string, Json>, ...keys: string[]) => {
  for (const k of keys) if (typeof p[k] === "string" && (p[k] as string).trim()) return (p[k] as string).trim();
  for (const k of keys) if (typeof p[k] === "number") return String(p[k]);
  return undefined;
};
const numProp = (p: Record<string, Json>, k: string) => (typeof p[k] === "number" ? (p[k] as number) : typeof p[k] === "string" && p[k] !== "" && Number.isFinite(Number(p[k])) ? Number(p[k]) : undefined);
const TITLE = ["title", "name", "label", "NAME", "Name"];
const TOOLTIP = ["description", "tooltip"];

/** An area marker (filled shape) from a Polygon or MultiPolygon. Styles use GeoJSON "simplestyle" names. */
export function areaMarker(o: { geometry: Geometry; title?: string; fill?: string; fillOpacity?: number; stroke?: string; strokeWidth?: number; tooltip?: string; id?: string }): Marker {
  return {
    ...AREA_DEFAULTS,
    id: o.id ?? stableId(0, o.geometry),
    title: o.title ?? "",
    feature: { type: "Feature", properties: {}, geometry: { type: o.geometry.type, coordinates: round(o.geometry.coordinates ?? []) } },
    properties: {
      ...AREA_DEFAULTS.properties,
      ...(o.fill ? { fill: o.fill } : {}),
      ...(o.fillOpacity !== undefined ? { "fill-opacity": o.fillOpacity } : {}),
      ...(o.stroke ? { stroke: o.stroke } : {}),
      ...(o.strokeWidth !== undefined ? { "stroke-width": o.strokeWidth } : {}),
    },
    ...(o.tooltip ? { tooltip: { enabled: true, text: o.tooltip } } : {}),
  } as Marker;
}

/** A line marker (route, border, river) from a LineString or MultiLineString. */
export function lineMarker(o: { geometry: Geometry; title?: string; stroke?: string; strokeWidth?: number; dashed?: boolean; tooltip?: string; id?: string }): Marker {
  return {
    ...LINE_DEFAULTS,
    id: o.id ?? stableId(0, o.geometry),
    title: o.title ?? "",
    feature: { type: "Feature", properties: {}, geometry: { type: o.geometry.type, coordinates: round(o.geometry.coordinates ?? []) } },
    properties: {
      ...LINE_DEFAULTS.properties,
      ...(o.stroke ? { stroke: o.stroke } : {}),
      ...(o.strokeWidth !== undefined ? { "stroke-width": o.strokeWidth } : {}),
      ...(o.dashed ? { "stroke-dasharray": "4 3" } : {}),
    },
    ...(o.tooltip ? { tooltip: { enabled: true, text: o.tooltip } } : {}),
  } as Marker;
}

export interface MarkersReport {
  points: number;
  areas: number;
  lines: number;
  /** features left out: no geometry, or a type a locator map can't show */
  skipped: string[];
  bytes: number;
}

/**
 * Markers from a GeoJSON FeatureCollection (or one Feature): points become point markers (title from
 * "title"/"name"/"label"), polygons become areas, lines become lines. Optional per-feature styles use the
 * GeoJSON simplestyle names: marker-color, fill, fill-opacity, stroke, stroke-width; "description" becomes a tooltip.
 */
export function markersFromGeoJson(input: unknown): { markers: Marker[]; report: MarkersReport } {
  const g = input as { type?: string; features?: Feature[] };
  const feats: Feature[] = g?.type === "FeatureCollection" && Array.isArray(g.features) ? g.features : g?.type === "Feature" ? [g as unknown as Feature] : [];
  if (!feats.length) throw new LocatorError("Expected a GeoJSON FeatureCollection (or Feature) with at least one feature.");
  const markers: Marker[] = [];
  const report: MarkersReport = { points: 0, areas: 0, lines: 0, skipped: [], bytes: 0 };
  feats.forEach((f, i) => {
    const p = (f.properties ?? {}) as Record<string, Json>;
    const title = str(p, ...TITLE);
    const tooltip = str(p, ...TOOLTIP);
    const label = title ?? `feature ${i + 1}`;
    const geoms = f.geometry?.type === "GeometryCollection" ? (f.geometry.geometries ?? []) : f.geometry ? [f.geometry] : [];
    if (!geoms.length) return void report.skipped.push(`${label}: no geometry`);
    geoms.forEach((geom, j) => {
      const id = stableId(i * 1000 + j, geom);
      checkLonLat(geom.coordinates, label);
      if (geom.type === "Point" || geom.type === "MultiPoint") {
        const pts = (geom.type === "Point" ? [geom.coordinates] : geom.coordinates) as Position[];
        pts.forEach((c, k) => {
          const color = str(p, "marker-color");
          markers.push(
            pointMarker({ lon: round(c[0]) as number, lat: round(c[1]) as number, title: title ?? "", ...(color ? { markerColor: color } : {}), ...(tooltip ? { tooltip: { enabled: true, text: tooltip } } : {}), id: k ? `${id}-${k}` : id }),
          );
          report.points++;
        });
      } else if (geom.type === "Polygon" || geom.type === "MultiPolygon") {
        markers.push(areaMarker({ geometry: geom, title, fill: str(p, "fill"), fillOpacity: numProp(p, "fill-opacity"), stroke: str(p, "stroke"), strokeWidth: numProp(p, "stroke-width"), tooltip, id }));
        report.areas++;
      } else if (geom.type === "LineString" || geom.type === "MultiLineString") {
        markers.push(lineMarker({ geometry: geom, title, stroke: str(p, "stroke"), strokeWidth: numProp(p, "stroke-width"), tooltip, id }));
        report.lines++;
      } else report.skipped.push(`${label}: ${geom.type} isn't something a locator map can show`);
    });
  });
  if (!markers.length) throw new LocatorError(`No markers: ${report.skipped.slice(0, 3).join("; ")}.`);
  report.bytes = Buffer.byteLength(JSON.stringify({ markers }));
  return { markers, report };
}

function checkLonLat(c: Json | undefined, label: string) {
  let bad: number[] | null = null;
  const walk = (v: Json | undefined) => {
    if (bad || !Array.isArray(v)) return;
    if (typeof v[0] === "number") {
      const [x, y] = v as number[];
      if (!(Math.abs(x) <= 180 && Math.abs(y) <= 90)) bad = [x, y];
    } else v.forEach(walk);
  };
  walk(c);
  if (bad) {
    const [x, y] = bad as number[];
    throw new LocatorError(
      `${label}: coordinate [${x}, ${y}] isn't longitude/latitude in degrees. Locator maps need WGS84 (EPSG:4326): in Python, gdf.to_crs(4326) before writing the GeoJSON.`,
    );
  }
}

const LAT = /^(lat|latitude|y)$|^lat[_ ]|latitude/i;
const LON = /^(lon|lng|long|longitude|x)$|^(lon|lng)[_ ]|longitude/i;

/** Point markers from a CSV with latitude and longitude columns; title from the first text column, optional color/description columns. */
export function markersFromCsv(csv: string): { markers: Marker[]; report: MarkersReport } {
  const { header, rows } = parseCsv(csv);
  const latI = header.findIndex((h) => LAT.test(h));
  const lonI = header.findIndex((h) => LON.test(h));
  if (latI < 0 || lonI < 0) throw new LocatorError(`A locator map from a CSV needs latitude and longitude columns (found: ${header.join(", ")}).`);
  const colorI = header.findIndex((h) => /^(marker[-_ ]?)?colou?r$/i.test(h));
  const tipI = header.findIndex((h) => /^(description|tooltip)$/i.test(h));
  const titleI = header.findIndex((h, i) => i !== latI && i !== lonI && i !== colorI && i !== tipI && rows.some((r) => r[i] && !Number.isFinite(Number(r[i]))));
  const markers: Marker[] = [];
  const report: MarkersReport = { points: 0, areas: 0, lines: 0, skipped: [], bytes: 0 };
  rows.forEach((r, i) => {
    const title = titleI >= 0 ? (r[titleI] ?? "").trim() : "";
    const lat = r[latI]?.trim() ? Number(r[latI]) : NaN;
    const lon = r[lonI]?.trim() ? Number(r[lonI]) : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return void report.skipped.push(`${title || `row ${i + 1}`}: no latitude/longitude`);
    checkLonLat([lon, lat], title || `row ${i + 1}`);
    const color = colorI >= 0 ? r[colorI]?.trim() : "";
    const tip = tipI >= 0 ? r[tipI]?.trim() : "";
    markers.push(
      pointMarker({ lon: round(lon) as number, lat: round(lat) as number, title, ...(color ? { markerColor: color } : {}), ...(tip ? { tooltip: { enabled: true, text: tip } } : {}), id: stableId(i, [lon, lat, title]) }),
    );
    report.points++;
  });
  if (!markers.length) throw new LocatorError("No rows with a latitude and longitude.");
  report.bytes = Buffer.byteLength(JSON.stringify({ markers }));
  return { markers, report };
}

/** [west, south, east, north] of every coordinate in the markers. */
export function markersBbox(markers: Marker[]): [number, number, number, number] | null {
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  const add = (c: Json | undefined) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number" && typeof c[1] === "number") {
      w = Math.min(w, c[0]);
      e = Math.max(e, c[0]);
      s = Math.min(s, c[1]);
      n = Math.max(n, c[1]);
    } else c.forEach(add);
  };
  for (const m of markers) {
    if (Array.isArray(m.coordinates)) add(m.coordinates);
    add(((m.feature as { geometry?: Geometry } | undefined)?.geometry?.coordinates) as Json);
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
const unmercY = (y: number) => ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;

/**
 * A view that frames all markers with some space around them. Datawrapper fits the map to view.fit (the
 * midpoints of the box's four edges) at every width, so the framing holds on phones too; zoom and center
 * are its starting point. A single point gets a city-scale view around it.
 */
export function frameMarkers(markers: Marker[], o: { padding?: number; minSpanKm?: number } = {}): { center: number[]; zoom: number; fit: { top: number[]; right: number[]; bottom: number[]; left: number[] } } | null {
  const b = markersBbox(markers);
  if (!b) return null;
  let [w, s, e, n] = b;
  // at least ~minSpanKm across (default 20 km), so a single point or a tight cluster isn't zoomed to street level
  const minDeg = (o.minSpanKm ?? 20) / 111;
  const cyDeg = (s + n) / 2;
  const minLon = minDeg / Math.max(0.2, Math.cos((cyDeg * Math.PI) / 180));
  if (e - w < minLon) [w, e] = [(w + e) / 2 - minLon / 2, (w + e) / 2 + minLon / 2];
  if (n - s < minDeg) [s, n] = [(s + n) / 2 - minDeg / 2, (s + n) / 2 + minDeg / 2];
  const pad = o.padding ?? 0.15;
  const dx = (e - w) * pad;
  const [y0, y1] = [mercY(s), mercY(n)];
  const dy = (y1 - y0) * pad;
  w = Math.max(-180, w - dx);
  e = Math.min(180, e + dx);
  s = unmercY(y0 - dy);
  n = unmercY(y1 + dy);
  const cx = (w + e) / 2;
  const cy = unmercY((mercY(s) + mercY(n)) / 2);
  // starting zoom for a ~600 px wide, 450 px tall map with 512 px tiles; the renderer refines it from fit
  const zx = Math.log2((600 / 512) * (360 / (e - w)));
  const zy = Math.log2(((450 / 512) * (2 * Math.PI)) / (mercY(n) - mercY(s)));
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    center: [r(cx), r(cy)],
    zoom: Math.round(Math.max(0, Math.min(zx, zy)) * 100) / 100,
    fit: { top: [r(cx), r(n)], right: [r(e), r(cy)], bottom: [r(cx), r(s)], left: [r(w), r(cy)] },
  };
}

/** Markers outside a view's fitted box (they'd be cut off). */
export function markersOutsideView(markers: Marker[], view: { fit?: { top?: number[]; right?: number[]; bottom?: number[]; left?: number[] } } | undefined): string[] {
  const f = view?.fit;
  if (!f?.top || !f.right || !f.bottom || !f.left) return [];
  const [w, e, s, n] = [f.left[0], f.right[0], f.bottom[1], f.top[1]];
  return markers
    .filter((m) => {
      const b = markersBbox([m]);
      return b && (b[0] < w || b[2] > e || b[1] < s || b[3] > n);
    })
    .map((m) => String(m.title || m.id));
}
