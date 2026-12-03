// The only way the toolkit publishes or unpublishes. Publishing creates a permanent version,
// triggers the webhook snapshot and updates Word documents, so callers must pass the chart id
// again as `confirm`. That forces a deliberate second step (in the MCP connector: a separate
// "confirm publish" call after the person has said yes) and makes accidental publishes of the
// wrong chart fail.

import type { DwApi } from "./api.ts";

export class PublishNotConfirmed extends Error {}

export async function publishChart(api: DwApi, id: string, o: { confirm: string }): Promise<{ version: number; url: string }> {
  if (o.confirm !== id) throw new PublishNotConfirmed(`Publishing ${id} needs confirm: "${id}"`);
  const res = await api._publish(id);
  return { version: Number(res.version ?? res.data?.publicVersion ?? 0), url: res.url ?? res.data?.publicUrl ?? "" };
}

export async function unpublishChart(api: DwApi, id: string, o: { confirm: string }): Promise<void> {
  if (o.confirm !== id) throw new PublishNotConfirmed(`Unpublishing ${id} needs confirm: "${id}"`);
  await api._unpublish(id);
}
