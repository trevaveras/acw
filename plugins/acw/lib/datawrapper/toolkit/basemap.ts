// Custom (uploaded) basemaps for choropleth and symbol maps, done the way the Datawrapper editor
// does it (read from its code 2026-12-01): the map is stored as TopoJSON in the chart asset
// "<id>.map.json", and visualize.basemap = "custom_upload", basemapRegions = the TopoJSON object
// to use as regions, basemapProjection = a d3 projection name, map-key-attr = the property that
// matches your data's key column.

import type { DwApi, Json } from "./api.ts";
// Vendored (ISC, Mike Bostock): real topology with shared borders, simplification, decoding.
import { topology as buildTopology } from "./vendor/topojson-server/index.js";
import { presimplify, quantile, simplify } from "./vendor/topojson-simplify/index.js";
import { feature as topoFeature, quantize } from "./vendor/topojson-client/index.js";

type Position = [number, number];
type Geometry =
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] }
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] };
export interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: { type: "Feature"; properties: Record<string, Json> | null; geometry: Geometry | null }[];
}
export interface TopoJson {
  type: "Topology";
  objects: Record<string, { type: "GeometryCollection"; geometries: Record<string, unknown>[] }>;
  arcs: Position[][];
  transform?: { scale: Position; translate: Position };
  bbox?: number[];
}

/**
 * Projections for uploaded basemaps: the five the editor offers, with the names it stores (read from
 * its code 2026-12-08), plus Mercator, which the renderer also draws (any d3 projection works) but the
 * editor doesn't offer, and geoAlbersUsaTerritories (Albers USA with insets for Puerto Rico and the
 * Pacific territories), which the renderer bundles. "geoNaturalEarth" (our old name) renders on the page but fails PNG export:
 * use geoNaturalEarth1. All six checked live on a state map 2026-12-08.
 */
export const PROJECTIONS = ["geoAzimuthalEqualArea", "geoNaturalEarth1", "geoConicEquidistant", "geoConicConformal", "geoAlbersUsa", "geoAlbersUsaTerritories", "geoMercator"] as const;
export type Projection = (typeof PROJECTIONS)[number];

/** A projection name as people (or older chart files) write it, as Datawrapper stores it; null if unknown. */
export function normalizeProjection(p: string | undefined | null): Projection | null {
  if (!p) return null;
  if (p === "geoNaturalEarth") return "geoNaturalEarth1";
  return (PROJECTIONS as readonly string[]).includes(p) ? (p as Projection) : null;
}

/**
 * A good projection for the area a map covers ([west, south, east, north] in degrees). Choropleths
 * compare areas, so equal-area projections are preferred: Albers (USA) for the whole US with Alaska
 * and Hawaii (it moves them into insets), Natural Earth for continents and the world, and
 * Azimuthal Equal Area (centred on the map) for everything smaller, such as a state, region or city.
 */
export function suggestProjection(bbox: number[] | undefined): { projection: Projection; why: string } {
  if (!bbox || bbox.length < 4) return { projection: "geoAzimuthalEqualArea", why: "equal-area, centred on the map" };
  const [w, s, e, n] = bbox;
  // the whole US: the lower 48 plus Alaska (Census files often add Puerto Rico and the island areas,
  // and the Aleutians cross 180°, so the box can span the globe)
  const us = w <= -125 && e >= -67 && s <= 30 && n >= 60 && n < 72;
  if (us && s < 18.5) return { projection: "geoAlbersUsaTerritories", why: "the whole US with Puerto Rico or other territories: they go into insets with Alaska and Hawaii" };
  if (us) return { projection: "geoAlbersUsa", why: "the whole US: Alaska and Hawaii go into insets" };
  if (e - w > 90 || n - s > 60) return { projection: "geoNaturalEarth1", why: "a continent or the world" };
  return { projection: "geoAzimuthalEqualArea", why: "equal-area, centred on the map" };
}

/** A warning when a chosen projection suits the area badly; null when it's fine. */
export function projectionWarning(projection: Projection, bbox: number[] | undefined): string | null {
  if (!bbox || bbox.length < 4) return null;
  const [w, s, e, n] = bbox;
  const usa = projection === "geoAlbersUsa" || projection === "geoAlbersUsaTerritories";
  if (usa && (e < -130 || w > -60 || n < 15)) {
    return "Albers (USA) only draws the United States: anything outside it disappears. Use geoAzimuthalEqualArea, or geoNaturalEarth1 for the world.";
  }
  if (projection === "geoAlbersUsa" && s < 18.5) {
    return "Albers (USA) draws only the 50 states and D.C.: Puerto Rico and the other territories in this file disappear. Use geoAlbersUsaTerritories to keep them.";
  }
  if (usa && e - w < 25) {
    return "Albers (USA) is centred on the whole country, so a single state or region comes out tilted. Use geoAzimuthalEqualArea.";
  }
  if (projection === "geoMercator" && Math.max(Math.abs(s), Math.abs(n)) > 50 && n - s > 10) {
    return "Mercator stretches areas far from the equator, so a choropleth exaggerates northern (or southern) regions. Use an equal-area projection: geoAzimuthalEqualArea, or geoNaturalEarth1 for the world.";
  }
  return null;
}

/** Twice the signed planar area of a ring (lon/lat): > 0 counter-clockwise, < 0 clockwise. */
function signedArea(ring: Position[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a;
}
/**
 * d3 (which draws Datawrapper's maps) wants outer rings clockwise and holes counter-clockwise:
 * the opposite of GeoJSON's RFC 7946 rule. A ring the wrong way round is read as "the whole
 * globe except this shape" and floods the map (seen live 2026-12-01). Rewind before upload.
 */
function forD3(ring: Position[], outer: boolean): Position[] {
  const clockwise = signedArea(ring) < 0;
  return clockwise === outer ? ring : [...ring].reverse();
}

/**
 * GeoJSON → TopoJSON without a dependency: each ring or line becomes its own arc (no shared
 * borders, no quantization). Valid TopoJSON; files are larger than with topojson-server.
 */
export function geoJsonToTopoJson(fc: GeoJsonFeatureCollection, objectName = "regions"): TopoJson {
  const arcs: Position[][] = [];
  const arc = (line: Position[]) => (arcs.push(line), arcs.length - 1);
  const geometries = fc.features
    .filter((f) => f.geometry)
    .map((f) => {
      const g = f.geometry!;
      const properties = f.properties ?? {};
      switch (g.type) {
        case "Polygon":
          return { type: "Polygon", properties, arcs: g.coordinates.map((ring, i) => [arc(forD3(ring, i === 0))]) };
        case "MultiPolygon":
          return { type: "MultiPolygon", properties, arcs: g.coordinates.map((poly) => poly.map((ring, i) => [arc(forD3(ring, i === 0))])) };
        case "LineString":
          return { type: "LineString", properties, arcs: [arc(g.coordinates)] };
        case "MultiLineString":
          return { type: "MultiLineString", properties, arcs: g.coordinates.map((l) => arc(l)) };
        case "Point":
          return { type: "Point", properties, coordinates: g.coordinates };
      }
    });
  return { type: "Topology", objects: { [objectName]: { type: "GeometryCollection", geometries } }, arcs };
}

/** Property names available as keys in a TopoJSON object (what the editor offers as "match by"). */
export function topoKeys(topo: TopoJson, objectName: string): string[] {
  const keys = new Set<string>();
  for (const g of topo.objects[objectName]?.geometries ?? []) for (const k of Object.keys((g.properties as object) ?? {})) keys.add(k);
  return [...keys];
}

/** The visualize settings that point a choropleth or symbol map at its uploaded basemap (as the editor sets them). */
export function customBasemapSettings(o: { regions: string; keyAttr: string; projection: Projection; filename?: string }): Record<string, Json> {
  return {
    basemap: "custom_upload",
    basemapFilename: o.filename ?? "custom.geojson",
    basemapProjection: o.projection,
    basemapRegions: o.regions,
    "map-key-attr": o.keyAttr,
  };
}

/**
 * Uploads a basemap to a choropleth or symbol map and switches the chart to it. Pass TopoJSON or
 * GeoJSON; it's prepared first (prepareBasemap: checked, shared borders, simplified to fit).
 * `keyAttr` must be a property of the regions (e.g. "GEOID").
 */
export async function useCustomBasemap(
  api: DwApi,
  id: string,
  o: { topojson?: TopoJson; geojson?: GeoJsonFeatureCollection; regions?: string; keyAttr: string; projection?: string; filename?: string; maxBytes?: number },
): Promise<{ regions: string; keys: string[]; report: BasemapReport; projection: Projection; projectionWhy: string; projectionWarning: string | null }> {
  const input = o.topojson ?? o.geojson;
  if (!input) throw new Error("useCustomBasemap needs topojson or geojson");
  const asked = o.projection === undefined ? null : normalizeProjection(o.projection);
  if (o.projection !== undefined && !asked) throw new BasemapError(`Unknown projection "${o.projection}": use one of ${PROJECTIONS.join(", ")}`);
  const p = prepareBasemap(input, { keyAttr: o.keyAttr, regions: o.regions, maxBytes: o.maxBytes });
  const suggested = suggestProjection(p.topojson.bbox);
  const projection = asked ?? suggested.projection;
  await api.putAsset(id, `${id}.map.json`, p.topojson);
  await api.updateChart(id, { metadata: { visualize: customBasemapSettings({ regions: p.regions, keyAttr: o.keyAttr, projection, filename: o.filename }) } });
  return {
    regions: p.regions,
    keys: p.report.properties,
    report: p.report,
    projection,
    projectionWhy: asked ? "as asked" : suggested.why,
    projectionWarning: projectionWarning(projection, p.topojson.bbox),
  };
}

// ---------------------------------------------------------------------------------------------
// Preparing real boundary files (Census, state GIS offices, shapefile exports) for upload.

/** Datawrapper's default sequential colour scale for choropleths (green to blue); symbol maps start with none (grey). */
export const MAP_COLORS = [
  { color: "#f0f9e8", position: 0 },
  { color: "#b6e3bb", position: 1 / 6 },
  { color: "#75c8c5", position: 2 / 6 },
  { color: "#4ba8c9", position: 3 / 6 },
  { color: "#2989bd", position: 4 / 6 },
  { color: "#0a6aad", position: 5 / 6 },
  { color: "#254b8c", position: 1 },
];

/** Default size target for an uploaded basemap: small enough to load fast and render crisply in Word. */
export const BASEMAP_MAX_BYTES = 400_000;

export interface BasemapReport {
  regions: number;
  /** features without a geometry (dropped) */
  noGeometry: number;
  /** key values used by more than one region (they get the same data value) */
  duplicateKeys: string[];
  /** points in the borders before and after simplifying (shared borders counted once) */
  pointsBefore: number;
  pointsAfter: number;
  /** share of points kept (1 = not simplified) */
  kept: number;
  /** over maxBytes because simplifying further would make small regions disappear */
  overTarget: boolean;
  bytesIn: number;
  bytesOut: number;
  /** the region property values, for matching data */
  keyValues: string[];
  properties: string[];
}

export class BasemapError extends Error {}

const isTopo = (x: unknown): x is TopoJson => !!x && typeof x === "object" && (x as { type?: string }).type === "Topology";

/** Every lon/lat position of a geometry, for range checks. */
function* positions(g: Geometry): Generator<Position> {
  switch (g.type) {
    case "Point":
      yield g.coordinates;
      break;
    case "LineString":
      yield* g.coordinates;
      break;
    case "Polygon":
    case "MultiLineString":
      for (const r of g.coordinates) yield* r;
      break;
    case "MultiPolygon":
      for (const p of g.coordinates) for (const r of p) yield* r;
      break;
  }
}

function rewound(g: Geometry): Geometry {
  if (g.type === "Polygon") return { type: "Polygon", coordinates: g.coordinates.map((r, i) => forD3(r, i === 0)) };
  if (g.type === "MultiPolygon") return { type: "MultiPolygon", coordinates: g.coordinates.map((p) => p.map((r, i) => forD3(r, i === 0))) };
  return g;
}

/** Planar area of a feature's outer rings in lon/lat: 0 means it collapsed to nothing. */
function outerArea(g: Geometry | null): number {
  if (!g) return 0;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.reduce((sum, p) => sum + (p[0] ? Math.abs(signedArea(p[0])) : 0), 0);
}

const pointCount = (t: TopoJson) => t.arcs.reduce((n, a) => n + a.length, 0);

/**
 * Turns a boundary file into a basemap Datawrapper can draw well: checks it (longitude/latitude,
 * polygons, the key on every region), rewinds rings for d3, builds real topology (each shared
 * border stored once, so simplifying never opens gaps between neighbours), simplifies to fit
 * `maxBytes` without letting any region disappear, and quantizes. Throws BasemapError with a
 * plain explanation when the file can't be used.
 */
export function prepareBasemap(
  input: GeoJsonFeatureCollection | TopoJson,
  o: { keyAttr: string; regions?: string; maxBytes?: number },
): { topojson: TopoJson; regions: string; report: BasemapReport } {
  const bytesIn = JSON.stringify(input).length;
  let fc: GeoJsonFeatureCollection;
  if (isTopo(input)) {
    const name = o.regions ?? Object.keys(input.objects)[0];
    if (!input.objects[name]) throw new BasemapError(`No object "${name}" in the TopoJSON (has: ${Object.keys(input.objects).join(", ")})`);
    fc = topoFeature(input, input.objects[name]);
  } else if (input && (input as { type?: string }).type === "FeatureCollection" && Array.isArray(input.features)) {
    fc = input;
  } else {
    throw new BasemapError("The boundary file must be a GeoJSON FeatureCollection or TopoJSON.");
  }
  const regions = isTopo(input) ? (o.regions ?? Object.keys(input.objects)[0]) : (o.regions ?? "regions");

  const withGeometry = fc.features.filter((f) => f.geometry);
  const noGeometry = fc.features.length - withGeometry.length;
  if (!withGeometry.length) throw new BasemapError("The boundary file has no shapes.");
  const kinds = new Set(withGeometry.map((f) => f.geometry!.type));
  if (![...kinds].some((k) => k === "Polygon" || k === "MultiPolygon")) {
    throw new BasemapError(`The boundary file has no areas (only ${[...kinds].join(", ")}). Choropleth and symbol maps need polygons; for points, use a locator map's markers.`);
  }

  for (const f of withGeometry) {
    for (const [x, y] of positions(f.geometry!)) {
      if (!(Math.abs(x) <= 180 && Math.abs(y) <= 90)) {
        throw new BasemapError(
          `Coordinates like [${x}, ${y}] aren't longitude/latitude: the file is in a projected coordinate system (e.g. State Plane or UTM, in metres or feet). Re-export it as WGS 84 (EPSG:4326), e.g. in Python: geopandas.read_file(path).to_crs(4326).to_file(out, driver="GeoJSON").`,
        );
      }
    }
  }

  const properties = [...new Set(withGeometry.flatMap((f) => Object.keys(f.properties ?? {})))];
  const missingKey = withGeometry.filter((f) => f.properties?.[o.keyAttr] === undefined || f.properties?.[o.keyAttr] === null || f.properties?.[o.keyAttr] === "");
  if (missingKey.length === withGeometry.length) throw new BasemapError(`Regions have no "${o.keyAttr}" property (have: ${properties.join(", ")})`);
  if (missingKey.length) throw new BasemapError(`${missingKey.length} of ${withGeometry.length} regions have no "${o.keyAttr}" value, so no data can reach them. Fill it in or pick another key (properties: ${properties.join(", ")}).`);
  const keyValues = withGeometry.map((f) => String(f.properties![o.keyAttr]));
  const seen = new Set<string>();
  const duplicateKeys = [...new Set(keyValues.filter((k) => (seen.has(k) ? true : (seen.add(k), false))))];

  const clean: GeoJsonFeatureCollection = { type: "FeatureCollection", features: withGeometry.map((f) => ({ type: "Feature", properties: f.properties ?? {}, geometry: rewound(f.geometry!) })) };
  const pre = presimplify(buildTopology({ [regions]: clean }, 1e5));
  const pointsBefore = pointCount(pre);
  const max = o.maxBytes ?? BASEMAP_MAX_BYTES;

  const at = (keep: number) => {
    const t = keep >= 1 ? structuredClone(pre) : simplify(structuredClone(pre), quantile(pre, keep));
    for (const arc of t.arcs) for (const p of arc) p.length = 2; // drop presimplify's weights
    // presimplify returns plain coordinates; quantizing again (delta-encoded integers) about halves the size
    return quantize(t, 1e5);
  };
  const allVisible = (t: TopoJson) => topoFeature(t, t.objects[regions]).features.every((f, i) => outerArea(f.geometry) > 0 || outerArea(clean.features[i].geometry) === 0);
  const size = (t: TopoJson) => JSON.stringify(t).length;

  let keep = 1;
  let best = at(1);
  if (size(best) > max) {
    // the most detail that fits the size target: binary search on the share of points kept
    let lo = 0.001, hi = 1;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (size(at(mid)) <= max) lo = mid;
      else hi = mid;
    }
    keep = lo;
    best = at(lo);
    if (!allVisible(best)) {
      // small regions would vanish at that size: keep just enough detail for all of them, over the target
      let a = lo, b = 1;
      for (let i = 0; i < 14; i++) {
        const mid = (a + b) / 2;
        if (allVisible(at(mid))) b = mid;
        else a = mid;
      }
      keep = b;
      best = at(b);
    }
  }
  return {
    topojson: best,
    regions,
    report: { regions: withGeometry.length, noGeometry, duplicateKeys, pointsBefore, pointsAfter: pointCount(best), kept: Math.round(keep * 1000) / 1000, overTarget: size(best) > max, bytesIn, bytesOut: size(best), keyValues, properties },
  };
}

/** Key values of an uploaded basemap (for checking data against it). */
export function basemapKeyValues(topo: TopoJson, regions: string, keyAttr: string): string[] {
  return (topo.objects[regions]?.geometries ?? []).map((g) => (g.properties as Record<string, Json> | undefined)?.[keyAttr]).filter((v) => v !== undefined && v !== null).map(String);
}

/**
 * Data keys that match no region, with a hint when the cause is common and fixable (leading zeros
 * dropped from codes like FIPS/GEOIDs by a spreadsheet, or different capitalisation/spacing).
 */
export function unmatchedKeys(dataKeys: string[], regionKeys: string[]): { missing: string[]; hint: string | null; regionsWithoutData: number } {
  const known = new Set(regionKeys);
  const missing = dataKeys.filter((k) => k && !known.has(k));
  const have = new Set(dataKeys);
  const regionsWithoutData = regionKeys.filter((k) => !have.has(k)).length;
  let hint: string | null = null;
  if (missing.length) {
    const noZeros = new Map(regionKeys.map((k) => [k.replace(/^0+/, ""), k]));
    const loose = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");
    const looseKnown = new Map(regionKeys.map((k) => [loose(k), k]));
    // Census-style names carry a type and the state: "Barnstable County, Massachusetts", "Boston city"
    const bare = (k: string) =>
      loose(
        k
          .replace(/,.*$/, "")
          .replace(/\s+(county|parish|borough|city and borough|census area|municipality|city|town|township|village|cdp|school district|regional school district|unified school district)$/i, "")
          .replace(/\s+(town|city)$/i, ""),
      );
    const bareKnown = new Map(regionKeys.map((k) => [bare(k), k]));
    const z = missing.filter((k) => /^\d+$/.test(k) && noZeros.has(k.replace(/^0+/, "")));
    const l = missing.filter((k) => looseKnown.has(loose(k)));
    const b = missing.filter((k) => !looseKnown.has(loose(k)) && bareKnown.has(bare(k)));
    if (z.length) hint = `${z.length} look like codes with leading zeros dropped (e.g. "${z[0]}" vs "${noZeros.get(z[0].replace(/^0+/, ""))}"): keep the key column as text and pad it (Python: .astype(str).str.zfill(n); R: sprintf / stringr::str_pad).`;
    else if (l.length) hint = `${l.length} differ only in capitalisation, spaces or punctuation (e.g. "${l[0]}" vs "${looseKnown.get(loose(l[0]))}").`;
    else if (b.length) hint = `${b.length} look like the region names with a type or state added (e.g. "${b[0]}" vs "${bareKnown.get(bare(b[0]))}"): strip it in the script (or match on a code instead of a name).`;
  }
  return { missing, hint, regionsWithoutData };
}
