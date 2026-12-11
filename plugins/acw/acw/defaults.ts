// Sensible first-draft settings for `acw new`, inferred from what the workspace already knows: the
// source from the analysis script's header (here, since it reads the workspace's files). Number
// formats, hidden columns, value labels and map settings come from the toolkit's drafts.ts, shared
// with the connector's build_chart. Every guess is reported, so it can be checked and corrected.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";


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
