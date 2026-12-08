# Chart workspace

AI-assisted chart building and revision in Datawrapper. Describe the chart; Claude does the data work, writes the chart file, applies it, checks it and shows you a preview. You decide when it's published.

- **Setup:** [SETUP.md](SETUP.md)
- **How Claude works here:** [CLAUDE.md](CLAUDE.md), plus the acw plugin's datawrapper skill

## The pieces

| | |
|---|---|
| `analysis/` | your R or Python scripts: raw data → `data/clean/*.csv` |
| `charts/<name>.chart.json` | one file per chart: type, title, data file, settings, notes |
| `acw` | builds and updates charts in Datawrapper from those files (from the acw Claude Code plugin) |

## acw

```
acw apply  charts/<name>.chart.json   create or update the chart: checks every setting, reads it back,
                                          runs rule checks, saves a preview to .acw/previews/
acw check  charts/<name>.chart.json   validate without changing anything
acw pull   <chart id> [name]          bring an existing Datawrapper chart into this folder
acw preview <name>                    save a fresh preview
acw publish <name> --confirm          publish (you're asked to approve); records it for Word
acw record <name>                     record the published version for Word, if publish couldn't
acw list | doctor
```

Nothing is ever deleted. `apply` refuses to overwrite a chart that was edited elsewhere (in Datawrapper or Claude chat) until you `pull` it or say so. Every chart records the git commit it was applied from, and `charts/<name>.log` keeps a line per apply and publish.

Published charts flow on as before: version history in auto-chart wrapper, and into Word.
