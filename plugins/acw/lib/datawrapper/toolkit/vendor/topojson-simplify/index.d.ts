// Minimal types for the parts the toolkit uses.
import type { TopoJson } from "../../basemap.ts";
export function presimplify(topology: TopoJson, weight?: unknown): TopoJson;
export function simplify(topology: TopoJson, minWeight?: number): TopoJson;
export function quantile(topology: TopoJson, p: number): number;
