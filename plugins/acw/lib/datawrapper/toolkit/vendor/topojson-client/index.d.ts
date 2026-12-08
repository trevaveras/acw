// Minimal types for the parts the toolkit uses.
import type { TopoJson, GeoJsonFeatureCollection } from "../../basemap.ts";
export function feature(topology: TopoJson, object: unknown): GeoJsonFeatureCollection;
export function quantize(topology: TopoJson, transform: number): TopoJson;
