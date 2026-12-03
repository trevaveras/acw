// Custom (uploaded) basemaps for choropleth and symbol maps, done the way the Datawrapper editor
// does it (read from its code 2026-12-01): the map is stored as TopoJSON in the chart asset
// "<id>.map.json", and visualize.basemap = "custom_upload", basemapRegions = the TopoJSON object
// to use as regions, basemapProjection = a d3 projection name, map-key-attr = the property that
// matches your data's key column.

import type { DwApi, Json } from "./api.ts";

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
}

/** Projections the editor offers (d3 names). */
export const PROJECTIONS = ["geoMercator", "geoAzimuthalEqualArea", "geoAlbersUsa", "geoConicConformal", "geoConicEquidistant", "geoNaturalEarth"] as const;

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

/**
 * Uploads a basemap to a choropleth or symbol map and switches the chart to it.
 * Pass TopoJSON or GeoJSON. `keyAttr` must be a property of the regions (e.g. "name").
 */
export async function useCustomBasemap(
  api: DwApi,
  id: string,
  o: { topojson?: TopoJson; geojson?: GeoJsonFeatureCollection; regions?: string; keyAttr: string; projection?: (typeof PROJECTIONS)[number]; filename?: string },
): Promise<{ regions: string; keys: string[] }> {
  const topo = o.topojson ?? (o.geojson ? geoJsonToTopoJson(o.geojson, o.regions ?? "regions") : null);
  if (!topo) throw new Error("useCustomBasemap needs topojson or geojson");
  const regions = o.regions ?? Object.keys(topo.objects)[0];
  if (!topo.objects[regions]) throw new Error(`No object "${regions}" in the TopoJSON (has: ${Object.keys(topo.objects).join(", ")})`);
  const keys = topoKeys(topo, regions);
  if (!keys.includes(o.keyAttr)) throw new Error(`Regions have no "${o.keyAttr}" property (have: ${keys.join(", ")})`);
  await api.putAsset(id, `${id}.map.json`, topo);
  await api.updateChart(id, {
    metadata: {
      visualize: {
        basemap: "custom_upload",
        basemapFilename: o.filename ?? "custom.geojson",
        basemapProjection: o.projection ?? "geoMercator",
        basemapRegions: regions,
        "map-key-attr": o.keyAttr,
      },
    },
  });
  return { regions, keys };
}
