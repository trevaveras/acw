---
description: Make a new chart workspace (a folder for Datawrapper charts built with acw)
argument-hint: "[folder]"
---

Make a new acw chart workspace.

1. Folder: use "$ARGUMENTS" if given; otherwise ask the user where (suggest `~/chart-workspace`). If the folder already has files, say that acw keeps existing files and only adds what's missing.
2. Run `acw init <folder>` and report what it printed.
3. Tell the user the remaining steps, from the new folder's SETUP.md:
   - add their Datawrapper token to `<folder>/.claude/settings.local.json` themselves (never ask them to paste the token into this chat, and don't read or write that file);
   - connect the same Datawrapper account in auto-chart wrapper so published charts reach Word;
   - open the new folder in Claude Code and ask it to "run acw doctor".
