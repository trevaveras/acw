#!/usr/bin/env node
// PreToolUse hook (Bash), part of the acw plugin: in a chart workspace (a folder with acw.json),
// Datawrapper publishing always needs the person's approval, and deleting charts is blocked,
// however the call is made (curl, Python, Node, the toolkit). Elsewhere it does nothing.
// Checks the command text and the source of any script file the command runs.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function inWorkspace(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, "acw.json"))) return true;
    if (dirname(d) === d) return false;
  }
}

let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let cmd = "";
  let cwd = process.cwd();
  try {
    const j = JSON.parse(input);
    cmd = String(j.tool_input?.command ?? "");
    cwd = j.cwd || cwd;
  } catch {
    return;
  }
  if (!inWorkspace(process.env.CLAUDE_PROJECT_DIR || cwd) && !inWorkspace(cwd)) return;
  // include the source of scripts the command *runs* (node x.ts, python3 x.py, bash x.sh, …),
  // not files merely named in it (git add, cat, …); this hook's own folder is skipped
  let text = cmd;
  const runs = [...cmd.matchAll(/\b(?:node|tsx|ts-node|bun|python3?|bash|sh|zsh)\b((?:\s+-[-\w=]+)*)\s+["']?([^\s'";|&]+\.(?:m?[jt]s|py|sh))/g)].map((m) => m[2]);
  for (const tok of runs) {
    if (tok.includes(".claude/hooks/")) continue;
    const p = resolve(cwd, tok);
    try {
      if (existsSync(p) && statSync(p).size < 2_000_000) text += "\n" + readFileSync(p, "utf8");
    } catch {
      /* unreadable: judge the command text only */
    }
  }
  // "acw publish" always asks (it needs --confirm too); other publishing paths are caught below
  // (a dry run without --confirm can't publish: acw refuses to publish without --confirm)
  if (/\bacw\b[^|;&]*\bpublish\b/.test(cmd) && !(/--dry-run\b/.test(cmd) && !/--confirm\b/.test(cmd))) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "This publishes a Datawrapper chart: a permanent public version that also updates Word documents. Approve only if you meant to publish this chart." } }));
    return;
  }
  const dw = /datawrapper|dwApi|\bdw\(|publishChart|publish_chart/i.test(text);
  const del = dw && (/(-X|--request)\s*DELETE|method\s*[:=]\s*["'`]DELETE|"DELETE"\s*,\s*f?["'`]\/charts|delete_chart|deleteChart/i.test(text));
  const pub = dw && /\/(un)?publish\b|\b(un)?publishChart\s*\(|\b_?(un)?publish\s*\(|publish_chart|\(\s*["'`]POST["'`]\s*,\s*f?["'`][^"'`]*\/publish/i.test(text);
  const out = (decision, reason) =>
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  if (del) out("deny", "Deleting Datawrapper charts is not allowed in this project (CLAUDE.md). Delete it in Datawrapper yourself if needed.");
  else if (pub) out("ask", "This command can publish or unpublish a Datawrapper chart, which creates a permanent version and updates Word documents. Approve only if you meant to publish.");
});
