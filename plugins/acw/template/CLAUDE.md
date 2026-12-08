# Chart workspace

Datawrapper charts built from data and code in this folder, with Claude. Analysts describe what they want; you do the data work, write the chart file, apply it, look at the result, and fix what's off. The analyst judges the preview and decides when to publish.

## Folder

- `analysis/`: R or Python scripts. Each reads `data/raw/` (or downloads its source) and writes chart-ready CSVs to `data/clean/`. Header docstring: what it does, inputs, outputs, how to run.
- `data/raw/`: downloads (not committed; the script that fetches them is). `data/clean/`: chart-ready CSVs (committed).
- `charts/<name>.chart.json`: one file per chart, the chart's source of truth. `charts/<name>.log`: what acw did (written by acw).
- `acw`: the only way to change charts in Datawrapper. It comes from the acw Claude Code plugin (with its toolkit, catalog, this folder's datawrapper skill and the publish safety hook), so it's on the path here; `acw.json` marks this folder as a chart workspace.

## Fast path: a new chart from a ready CSV

When the analyst names a CSV in `data/clean/` (or one clearly fits), the data is ready: **don't rerun its script or re-inspect the data** unless asked. Glance at the header (`head -3`), pick the type, write a finding-style title, then put the draft up at once:

```sh
acw new <name> <type> data/clean/<file>.csv "<title>"        # maps: --basemap=<id> --key=<attr>, or your own: --boundaries=<file> --key=<property>; locator-map: data is a .geojson (or CSV of points)
```

That writes `charts/<name>.chart.json` and creates the draft in Datawrapper (editor link in the output) in a few seconds, with the **source** (from the script's "Source:" header), **number formats** (%, $, thousands), **value labels** and hidden uncertainty columns already filled in. It prints each guess: fix only what's wrong or missing (e.g. a description, a highlight, a sort), using the Edit tool on the chart file (not Python), then one `acw apply` (which saves the preview; look at it for layout). After the preview, fix only real problems (overlapping or cut-off text, wrong data, an unreadable legend); further polish (tooltips, annotations, highlights) only when the analyst asks. Aim for: draft in your first two or three steps, finished in one more apply.

## How to make or change a chart

1. **Data:** write or update the script in `analysis/` (header: what it does, and a `Source:` line with the link, which `acw new` reads), run it (`Rscript analysis/x.R` or `python3 analysis/x.py`), and sanity-check the CSV (rows, ranges, missing values, odd names). Tell the analyst what you found.
2. **Chart file:** edit `charts/<name>.chart.json` (fields: `name`, `id` (null for new), `type`, `title`, `data`, `script` (the analysis/ file that writes `data`), `inputs` (raw files the script reads that git doesn't keep, e.g. `data/raw/...`), `settings`, optional `notes`, `ranges`). For an existing Datawrapper chart that isn't here yet: `acw pull <id> <name>`.
3. **Check, then apply:** `acw check charts/<name>.chart.json`, then `acw apply charts/<name>.chart.json`.
4. **Look at the preview** it saves (`.acw/previews/<name>.png`) whenever the change involves placement or layout (notes, labels, legends, maps, titles): overlaps, cut-off text, notes in the wrong place. Fix and re-apply. Routine changes (data, colours, formats) don't need a look.
5. Tell the analyst what changed, the checks, and the preview path or editor link. Commit the script, data and chart file with a clear message (git).
6. **Publish only when the analyst says to,** for that chart. Publishing records the script, commit, data and input fingerprints in the published version (the Word add-in shows them), so: apply, commit the chart file, data and script, push, check with `acw publish <name> --dry-run`, then `acw publish <name> --confirm`. The safety hook asks the analyst to approve. If acw says "commit first" or "apply first", do that; never work around it. acw then records the version in the history for Word; if it warns that it couldn't, tell the analyst and run `acw record <name>` before anything is published again.

Bulk or unusual work (many charts, a loop over regions) can be a small script in `analysis/` that imports the toolkit (`acw toolkit` prints its path), run with `node --experimental-strip-types`. Still never publish or delete from scripts.

## Rules

- This file is already loaded, and the datawrapper skill loads itself: don't `cat` them. `acw help` lists the commands; `acw settings` and `acw basemaps` look up names. Don't use claude.ai Datawrapper connector tools here (mcp__…Datawrapper…): this folder works only through `acw`.
- Change charts only through `acw` or the toolkit. Never call the Datawrapper API directly (curl, fetch) and never guess setting names: the datawrapper skill explains how to find them (`acw check` rejects wrong ones with suggestions).
- **Never type data by hand** into `data/clean/` or a chart. Data comes from a script in `analysis/` that you ran. If a script can't run (missing package, permission), stop and tell the analyst; don't work around it.
- If Datawrapper can't do what was asked, say so and offer its alternatives (see the skill) instead of improvising.
- If `acw apply` says the chart was changed outside this folder, don't use `--force` without asking: offer `acw pull` first.
- Never delete charts. Never publish without the analyst's yes for that specific chart.
- Keep the Datawrapper token out of files and messages.

## House style

- Titles state the finding ("Halifax has the most occupied homes of the top 10"), not the topic; under ~90 characters.
- Always fill in the source name and link; byline only if asked.
- Numbers: thousands separators, units in the description, axis or column header, at most 1 decimal unless asked.
- Datawrapper's default colours unless asked otherwise.
