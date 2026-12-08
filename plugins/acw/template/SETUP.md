# Setup (about 10 minutes, once)

1. **Install** [Node.js](https://nodejs.org) (version 22.6 or later; the "LTS" download is fine), and Git if you don't have it. R or Python as you already use them.
2. **Open this folder in Claude Code**: Claude Desktop → Code → open this folder (or run `claude` in a terminal here, or open it in VS Code with the Claude Code extension).
3. **Install the acw plugin** if Claude doesn't offer to when you open the folder. In Claude Code, run:
   ```
   /plugin install acw --marketplace trevaveras/acw-plugin
   ```
   It brings `acw`, the Datawrapper skill and the publish safety check. Updates: `/plugin update acw`.
4. **Add your Datawrapper token** (Datawrapper → Settings → API tokens; needs chart read and write, and publish if you'll publish). Create `.claude/settings.local.json` here (it's never committed):
   ```json
   { "env": { "DATAWRAPPER_ACCESS_TOKEN": "paste-your-token-here" } }
   ```
5. **Connect Word**: sign in to auto-chart wrapper, connect the same Datawrapper account, and follow its *Turn on Word sync* step (one switch in Datawrapper's settings, for the workspace or team your charts are in; the page confirms when it works). Charts you publish from here then appear in the Word add-in with their version history (acw also reports each publish to the app itself, so Word sync is a backup for charts published from here, and needed for charts published in Datawrapper). `acw doctor` checks the connection.
6. **Check**: ask Claude to "run acw doctor". You should see the acw version, Node ok and "Datawrapper ok".

That's it. Ask for a chart in plain English, e.g. *"Make a line chart of median income from data/clean/income.csv with a title stating the trend"*, or *"Bring in Datawrapper chart dNDMe and add a note on Dover"*.
