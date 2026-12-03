# acw plugin for Claude Code

Build and revise Datawrapper charts from your data and code with Claude. Charts you publish are
recorded by auto-chart wrapper, with every version kept in sync with Word.

## Install

In Claude Code (2.1.275 or later):

```
/plugin install acw --marketplace trevaveras/acw-plugin
```

Then run `/acw:new-workspace` to make a folder for your charts, and follow its `SETUP.md`
(Datawrapper token, connecting Word). Updates: `/plugin update acw`.

See [plugins/acw/README.md](plugins/acw/README.md) for what the plugin includes.

This repository is generated from the auto-chart wrapper repo by `scripts/release-plugin.sh`;
don't edit it by hand.
