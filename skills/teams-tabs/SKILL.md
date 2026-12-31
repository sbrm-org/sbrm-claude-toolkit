---
name: teams-tabs
description: Change Microsoft Teams channel tabs for SBRM staff through Microsoft Graph instead of clicking through Teams: list a team's channels and tabs, add a tab (including an SBRM Wiki tab on one Department or Notebook), rename a tab, remove a tab, install the app a tab needs. Works as the signed-in person, only for people Dylan has given access. Triggers on "Teams tab", "add a tab", "remove the tab", "rename the tab", "clean up the tabs in my team", "add the wiki to the channel", "what tabs are in this channel", "Teams tabs tool".
---

# Teams tabs

A small command in this toolkit that changes Teams channel tabs as the person you work for. It is for people who
own or manage Teams channels at SBRM. It never touches what a tab points to: removing a Planner, Loop, website or
wiki tab leaves the plan, page or site exactly as it was.

## Who can use it

Only people Dylan Gross has given access. If sign-in says the account "is not assigned to the SBRM Teams Tabs app",
the person asks Dylan for access; nothing on their machine can fix it. Even with access, the person can only change
tabs where Teams already lets them (a team whose members cannot manage tabs needs a team owner).

## Running it

The command is `node "<this plugin>/teams-tabs/teams-tabs.js" <verb> ...`, where `<this plugin>` is the folder
this skill sits two levels under. Always quote the path. Use the Bash tool.

First time on a machine, sign in (two steps, so nothing hangs):
1. `login start`: prints a web address and a code. Give both to the person: they open the address, enter the
   code and sign in with their SBRM work account.
2. `login finish`: run it in the background right after step 1; it waits until they have signed in and prints who.
The sign-in is kept on their machine (`~/.sbrm-teams/`) and renews itself. `logout` removes it.

## Reading (no approval needed)

- `whoami`: who it is signed in as.
- `teams`: the teams the person belongs to, with ids.
- `channels "<team>"`: a team's channels.
- `tabs "<team>" "<channel>"`: every tab in a channel: name, tab id, the app, and where it points.
- `apps "<team>"`: the apps installed in a team.

**Archived teams and channels are left alone.** `teams`, `channels` and `tabs` mark them ARCHIVED, and every change in one
is refused. They are read-only and nobody keeps them up to date, so never list an old tab in one as something to fix, never
ask anyone to change it, and never suggest unarchiving a channel just to change a tab. When you look for tabs to clean up,
skip them.

A team or channel is given by its exact name (capitals do not matter) or its id. If two have the same name, the
command says so and lists the ids: use the id.

## Changing (Claude Code asks the person first, every time)

A wiki tab opens only for people who can already see that Department or Notebook in the SBRM Wiki. Before adding one,
tell the person that; someone in the channel without that access needs it from Dylan.

- `add-tab "<team>" "<channel>" --wiki shelf:<id> --name "<tab name>"`: an SBRM Wiki tab on one Department
  (`shelf:<id>`), one Notebook (`book:<id>`) or the wiki home (`home`). The id is the number in the wiki. Read
  shelf and book ids with the SBRM Wiki skill (BookStack API) rather than guessing.
- `add-tab "<team>" "<channel>" --app <catalog app id> --name "<tab name>" --content-url <url> [--website-url <url>] [--entity-id <id>]`:
  any other app's tab, when you know its settings (copy them from an existing tab with `tabs`).
- `rename-tab "<team>" "<channel>" <tab id> "<new name>"`
- `remove-tab "<team>" "<channel>" <tab id>`: prints the tab's settings and saves them before removing, so it
  can be put back with `add-tab --app ...`.
- `install-app "<team>" <catalog app id>`: `add-tab` does this itself when the app is missing.
- `update-app "<team>" <catalog app id>`: moves a team to the version of an app now published at SBRM. A team keeps the
  version it installed; `apps "<team>"` shows which one it has.

How to change something:
1. Read first (`tabs`), and tell the person in plain words exactly what will change: which team, channel and tab.
2. Run ONE change per command, on its own line. Claude Code shows the person a prompt; their Yes is the approval.
   Never chain changes with `&&` or put them in a script: each change gets its own prompt.
3. Each change reads itself back and prints the result. Report that result, not your expectation.

## When something fails

- "Not signed in" or a sign-in error: run `login start` again.
- "not assigned to the SBRM Teams Tabs app": the person needs access from Dylan.
- A Graph error with 403: the person's Teams role does not allow that change in that team (ask a team owner).
- "The tab Teams made is NOT the one asked for": Teams put in a different tab from the same app. Remove it with the
  `remove-tab` line it prints. For the SBRM Wiki, check the version with `apps "<team>"`: older than 1.5.1 needs
  `update-app` first, then add the tab again.
- "... is archived": nothing was changed and nothing needs to be. Leave it.
- Anything else: show the person the error text as printed, and suggest they send it to Dylan.
