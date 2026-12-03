# acw plugin

Claude Code plugin for building Datawrapper charts from data and code, with every published version
recorded by auto-chart wrapper and kept in sync with Word.

Install (Claude Code 2.1.275 or later):

```
/plugin install acw --marketplace trevaveras/acw-plugin
```

Then run `/acw:new-workspace` to make a folder for your charts.

It provides:
- `acw` on Claude's path: creates, checks, applies, previews and publishes charts from chart files;
- the `datawrapper` skill: setting names, chart types and Datawrapper's limits;
- a safety hook: in a chart workspace, publishing always asks first and deleting charts is blocked;
- `/acw:new-workspace`: makes a chart workspace (starter files from `template/`).

A chart workspace is any folder with `acw.json`. The user's charts, data and scripts live there;
everything here updates with `/plugin update acw`.

## Source

Built from the auto-chart wrapper repo: `plugin/` there, plus the toolkit and catalog copied from
`src/lib/datawrapper/` by `scripts/build-plugin.sh`. Don't edit a released copy.
