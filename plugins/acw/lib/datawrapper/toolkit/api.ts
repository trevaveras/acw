// Datawrapper API v3, everything the chart editor does, as plain typed calls.
// https://developer.datawrapper.de/reference
//
// Rules built in:
// - No delete functions (CLAUDE.md: never delete charts). Folders and charts can be moved, not removed.
// - Publishing is only reachable through publish.ts, which requires an explicit confirmation.
// - fetch is injectable so every call can be unit-tested without the network.
// Plain relative imports with .ts extensions so the same files run in the app, in tests and in
// Node scripts (node --experimental-strip-types).

export const DW_API = "https://api.datawrapper.de/v3";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Metadata = { [section: string]: { [key: string]: Json } };

export class DwApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: string;
  constructor(message: string, status: number, path: string, body: string) {
    super(message);
    this.status = status;
    this.path = path;
    this.body = body;
  }
}

export interface DwChartInfo {
  id: string;
  type: string;
  title: string;
  theme: string;
  language: string;
  folderId: number | null;
  organizationId: string | null;
  publicVersion: number;
  publicUrl: string | null;
  publishedAt: string | null;
  lastModifiedAt: string | null;
  externalData: string | null;
  forkable: boolean;
  metadata: Metadata;
}

export interface ChartCreate {
  type: string;
  title?: string;
  theme?: string;
  language?: string;
  folderId?: number;
  organizationId?: string;
  externalData?: string;
  forkable?: boolean;
  metadata?: Metadata;
}

export type ChartUpdate = Partial<Omit<ChartCreate, "type">> & { type?: string };

export interface ExportOptions {
  /** chart width in `unit`s; the chart is re-laid out at this width */
  width?: number;
  /** "auto" (default) or a height in `unit`s */
  height?: number | "auto";
  unit?: "px" | "mm" | "inch";
  /** pixel multiplier for PNG (default 2, like the export dialog's 2x) */
  zoom?: number;
  /** margin around the chart in chart pixels (export dialog "Margin", default 10) */
  margin?: number;
  borderColor?: string;
  /** chart only, without title, description and footer */
  plain?: boolean;
  transparent?: boolean;
  dark?: boolean;
  /** PDF/SVG: "rgb" or "cmyk" */
  mode?: "rgb" | "cmyk";
  /** PDF/SVG: keep text as vector outlines */
  fullVector?: boolean;
  ligatures?: boolean;
  logo?: "auto" | "on" | "off";
  logoId?: string;
}

export interface ListChartsOptions {
  search?: string;
  folderId?: number;
  teamId?: string;
  published?: boolean;
  orderBy?: "id" | "email" | "name" | "createdAt" | "lastModifiedAt" | "publishedAt";
  order?: "ASC" | "DESC";
  limit?: number;
  offset?: number;
}

type Fetch = typeof fetch;

export function dwApi(token: string, fetchImpl: Fetch = fetch) {
  async function request(
    method: string,
    path: string,
    opts: { json?: unknown; body?: string; contentType?: string; accept?: string } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: opts.accept ?? "application/json" };
    let body: string | undefined;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers["content-type"] = "application/json";
    } else if (opts.body !== undefined) {
      body = opts.body;
      headers["content-type"] = opts.contentType ?? "text/csv";
    }
    const res = await fetchImpl(`${DW_API}${path}`, { method, headers, body, cache: "no-store" });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new DwApiError(`Datawrapper ${method} ${path} failed (${res.status})${text ? `: ${text.slice(0, 300)}` : ""}`, res.status, path, text);
    }
    return res;
  }
  const json = async <T = unknown>(method: string, path: string, opts?: Parameters<typeof request>[2]): Promise<T> => {
    const res = await request(method, path, opts);
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  };
  const c = (id: string) => `/charts/${encodeURIComponent(id)}`;
  const qs = (o: Record<string, unknown>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) q.set(k, String(v));
    const s = q.toString();
    return s ? `?${s}` : "";
  };

  return {
    request,

    // ---- account ----
    me: () => json<{ id: number; name: string | null; role: string; language: string }>("GET", "/me"),
    teams: () => json<{ list: { id: string; name: string }[] }>("GET", "/teams").then((b) => b.list ?? []),

    // ---- chart types, themes, basemaps (what this account can use) ----
    visualizations: () =>
      json<{ list: { id: string; title: string; axes?: Record<string, unknown>; namespace?: string }[] } | { id: string }[]>(
        "GET",
        "/visualizations",
      ).then((b) => (Array.isArray(b) ? b : b.list)),
    themes: () => json<{ list: { id: string; title: string }[] }>("GET", "/themes").then((b) => b.list ?? []),
    theme: (id: string) => json<Record<string, Json>>("GET", `/themes/${encodeURIComponent(id)}`),
    basemaps: () => json<{ id: string; title: string; keys?: unknown }[]>("GET", "/basemaps"),
    basemap: (id: string) => json<Record<string, Json>>("GET", `/basemaps/${encodeURIComponent(id)}`),
    /** The region keys a basemap accepts for one key attribute (e.g. TOWN names). */
    basemapKeys: (id: string, key: string) =>
      json<{ values?: string[] } | string[]>("GET", `/basemaps/${encodeURIComponent(id)}/${encodeURIComponent(key)}`).then((b) =>
        Array.isArray(b) ? b : (b.values ?? []),
      ),

    // ---- charts ----
    listCharts: (o: ListChartsOptions = {}) =>
      json<{ list: DwChartInfo[]; total: number }>("GET", `/charts${qs({ ...o })}`),
    getChart: (id: string) => json<DwChartInfo>("GET", c(id)),
    createChart: (body: ChartCreate) => json<DwChartInfo>("POST", "/charts", { json: body }),
    /** PATCH deep-merges `metadata` into the chart's settings; other fields replace. */
    updateChart: (id: string, body: ChartUpdate) => json<DwChartInfo>("PATCH", c(id), { json: body }),
    copyChart: (id: string) => json<DwChartInfo>("POST", `${c(id)}/copy`),
    /** Fork a published, forkable chart (e.g. from the Datawrapper River) into this account. */
    forkChart: (id: string) => json<DwChartInfo>("POST", `${c(id)}/fork`),
    moveChart: (id: string, folderId: number | null) => json<DwChartInfo>("PATCH", c(id), { json: { folderId } }),

    // ---- data ----
    getData: (id: string) => request("GET", `${c(id)}/data`, { accept: "text/csv" }).then((r) => r.text()),
    /** CSV (or TSV) for charts, tables and data maps. */
    setData: (id: string, csv: string) => request("PUT", `${c(id)}/data`, { body: csv, contentType: "text/csv" }).then(() => undefined),
    /** JSON data: locator maps keep their markers this way. */
    setJsonData: (id: string, data: unknown) => request("PUT", `${c(id)}/data`, { json: data }).then(() => undefined),
    /** Re-fetch data from the chart's external source (URL or Google Sheet). */
    refreshExternalData: (id: string) => request("POST", `${c(id)}/data/refresh`).then(() => undefined),

    // ---- chart assets (e.g. an uploaded basemap: <id>.map.json) ----
    getAsset: (id: string, name: string) => request("GET", `${c(id)}/assets/${encodeURIComponent(name)}`).then((r) => r.text()),
    putAsset: (id: string, name: string, body: unknown) =>
      request("PUT", `${c(id)}/assets/${encodeURIComponent(name)}`, typeof body === "string" ? { body, contentType: "application/json" } : { json: body }).then(() => undefined),

    // ---- export (free on all plans: PNG; PDF/SVG depend on plan) ----
    export: async (id: string, format: "png" | "pdf" | "svg", o: ExportOptions = {}): Promise<Uint8Array> => {
      const zoom = o.zoom ?? 2;
      const margin = o.margin ?? 10;
      const q: Record<string, unknown> = {
        unit: o.unit ?? "px",
        mode: o.mode ?? "rgb",
        plain: o.plain ?? false,
        width: o.width,
        height: o.height,
        transparent: o.transparent,
        dark: o.dark,
        fullVector: o.fullVector,
        ligatures: o.ligatures,
        logo: o.logo,
        logoId: o.logoId,
      };
      if (format === "png") q.zoom = zoom;
      // The API's borderWidth counts output pixels and isn't multiplied by zoom (checked against the dialog).
      if (margin > 0) {
        q.borderWidth = format === "png" ? margin * zoom : margin;
        q.borderColor = o.borderColor ?? (o.transparent ? undefined : "#ffffff");
      }
      const accept = format === "png" ? "image/png" : format === "pdf" ? "application/pdf" : "image/svg+xml";
      const res = await request("GET", `${c(id)}/export/${format}${qs(q)}`, { accept });
      return new Uint8Array(await res.arrayBuffer());
    },

    // ---- publishing (call through publish.ts) ----
    _publish: (id: string) => json<{ data: DwChartInfo; version: number; url: string }>("POST", `${c(id)}/publish`),
    _unpublish: (id: string) => request("POST", `${c(id)}/unpublish`).then(() => undefined),
    publishStatus: (id: string, version: number) => json<{ progress: string[] }>("GET", `${c(id)}/publish/status/${version}`),
    embedCodes: (id: string) => json<{ id: string; title: string; template: string }[]>("GET", `${c(id)}/embed-codes`),
    displayUrls: (id: string) => json<{ id: string; name: string; url: string }[]>("GET", `${c(id)}/display-urls`),

    // ---- folders ----
    folders: () => json<{ list: DwFolderTree[] }>("GET", "/folders").then((b) => b.list ?? []),
    folder: (id: number) => json<DwFolder>("GET", `/folders/${id}`),
    createFolder: (name: string, parentId?: number, teamId?: string) =>
      json<DwFolder>("POST", "/folders", { json: { name, parentId, teamId } }),
    updateFolder: (id: number, body: { name?: string; parentId?: number | null; teamId?: string | null }) =>
      json<DwFolder>("PATCH", `/folders/${id}`, { json: body }),
  };
}

export interface DwFolder {
  id: number;
  name: string;
  parentId: number | null;
  teamId: string | null;
}
export interface DwFolderTree {
  type: string;
  id: number | null;
  name?: string;
  teamId?: string | null;
  folders?: DwFolderTree[];
  charts?: { id: string; title: string }[];
}

export type DwApi = ReturnType<typeof dwApi>;
