---
name: dataverse
description: >
  Change SBRM's Dataverse apps (Donor App, Donor App Dev, HGS apps, Recovery app, Sober Living app)
  through the shared write path: records (add, update, make inactive, merge; records are never deleted)
  AND the apps themselves (tables, columns, choices, views, forms, sitemaps, Power Automate flows,
  form scripts and other text web resources, environment variable settings, who holds a security role). Claude
  prepares the change as a job file, the engine plans it and works out how serious it is, Claude tells
  the person, and the person approves it when Claude Code asks, before anything is written. Also covers what to do when something goes wrong
  (Claude reports it to Dylan itself, without asking) and checking that the setup works (the health check).
  Triggers on "update the donor app", "change this contact", "fix the record", "add a gift",
  "write to Dataverse", "mark inactive", "deactivate", "delete these records", "add a column", "new table", "change
  the view", "edit the form", "fix the flow", "turn the flow off", "environment variable", "turn the
  setting on", "give her the role", "remove his security role", "take away access", "duplicate rule", "duplicate
  detection", "undo that change", "revert", "the
  Dataverse tools aren't working", "is my Dataverse set up right", "report a problem with the donor app tools".
  Also covers READING with the engine's read-only commands, which need no Copilot credits: `get` (any read:
  a record, rows, a table's columns, choice labels), `query` (hundreds or thousands of rows into a file) and
  `image` (a gift's check scan or any image column): "look up this contact", "pull every donor who", "export
  the list of", "all gifts in batch", "read hundreds of rows", "how many contacts have", "open the check scan",
  "download the scans for batch", "what columns does this table have", and every time a Dataverse read tool
  answers "User is not entitled to perform operation".
---

# Dataverse changes (SBRM shared write path)

This skill is for CHANGES, and for READING through the engine (next section). Use only the toolkit's own connections (tools named
`mcp__plugin_sbrm-toolkit_dataverse-<app>__...`). If your notes or memory name another Dataverse
connection (an older hand-built `dataverse-donorapp`, say), it was removed: don't look for it, and offer
`/dataverse-setup` to bring the notes up to date. An app's connection with no tools is switched off on
this machine (the person did not choose it in setup): to use that app, run `/dataverse-setup` again.

**Donor App and Donor App Dev: read the shared context first.** If this machine has a clone of
`sbrm-org/donor-app-context` (Dylan's and Daian's Claudes do), run `python tools/ctx.py start` in it before
preparing a donor-app job: it prints the closed-fiscal-year rule and what both Claudes know about the app (gift
coding, flows, forms, fields). Anything you learn while doing the change goes back there as an entry (`ctx save`),
never into local notes or memory. This skill stays the HOW of writing; that repo is the WHAT.

## Reading: use the engine first (`get`, `query`, `image`; read-only, no Copilot credits)

⭐ **Read through the engine, not the Dataverse read tools** (Dylan 11/23/26). Microsoft bills every call of the
read tools (`read_query`, `describe`, `file_download`, `search_data`) in Copilot credits, and when SBRM has none
they stop with **"User is not entitled to perform operation"** (they did on 11/23/26, for everyone). The engine
reads through the same plain Dataverse connection it writes with, which costs nothing and sees exactly what the
person's own Dataverse role lets them see. It cannot write: its read connection sends GET requests only.

| need | command |
|---|---|
| one record, a few rows, a table's columns, a choice's labels, WhoAmI: anything | `get` |
| more than a few dozen rows, for a script | `query` (below) |
| a gift's check scan, or any picture column | `image` |

The read tools are still there: if one answers, a quick look is fine. If one says "not entitled", do not retry it
and do not report it: switch to the engine. It is a licensing matter for Dylan, not a fault on this machine.

### `get`: any read

`node "<toolkit>/dataverse/engine/dataverse-write.js" get <app> '<Web API path>' [--all [--max N]] [--print] [--name label]`

- The path is what follows `api/data/v9.2/`, in ONE quoted argument, OData as written. ⚠ **Quote it so the
  shell keeps every `$`**: single quotes when the path has no `'` in it, otherwise double quotes with each `$`
  written `\$`. The engine refuses a path the shell has already stripped (it would read the wrong thing).
  - `'msnfp_transactions(<id>)?$select=msnfp_amount,msnfp_bookdate'` (one record)
  - `"EntityDefinitions(LogicalName='contact')/Attributes?\$select=LogicalName,AttributeType"` (a table's columns)
  - `"contacts?\$select=fullname,emailaddress1&\$filter=lastname eq 'Rivera' and statecode eq 0&\$top=10"` (rows)
  - `'WhoAmI'` (who the connection reads as)
- The answer is saved to a file in `sbrm-reads` (same rules as `query`: deleted after 7 days, never copied into
  OneDrive, git, Teams or email). The engine prints what came back (how many rows, or which fields) and the file.
- `--print` also prints the answer into the conversation when it is small (up to 20,000 characters), the way the
  read tools did: use it for schema lookups and one record. For client rows, read the file with a script.
- One page comes back by default; it says when more exist. `--all` follows every page (up to `--max`, default 5,000).
- Choice and lookup columns also come back as display text (`<column>@OData.Community.Display.V1.FormattedValue`).
- Only this app's data API is read: a full address, `..`, `$batch` and the raw `/$value` form are refused.
- A misspelt table, column or filter comes back with Dataverse's message; fix the path and run it again. It is not
  something to report.
- **A plain-text secret is not saved or printed by an ordinary read** (1.11.58, `get` and `query`): a flow that holds one comes back as
  a note naming where it sits, and a setting that keeps a secret as plain text comes back with its default or value
  left out. The output says what was left out. Never try to read it another way: the secret belongs in Key Vault.
  For the same reason `get` refuses a column read by path (`workflows(<id>)/clientdata`: use `?$select=` instead), and
  `fetchXml`, `$apply` or `$compute` on or reaching flows or app settings, or asking for every column: use `$select` and
  `$filter`. These refusals are not something to report.

### `secrets-scan`: where an app still keeps a secret as plain text

`node "<toolkit>/dataverse/engine/dataverse-write.js" secrets-scan <app>`: names only, nothing saved. Every flow holding a
plain-text secret (and where in it), every setting that keeps one, every flow reading such a setting. Exit 0 means clean.

### `image`: a check scan (or any image column)

`node "<toolkit>/dataverse/engine/dataverse-write.js" image <app> <table set> <image column> <record id> [<record id> ...] [--thumb]`

- The gift's scan: `image donorapp msnfp_transactions sbrm_paymentimage <transaction id> [...]` (up to 200 ids per
  run; get the ids with `get` or `query`). Full size by default; `--thumb` gives the small preview.
- Each scan takes about 4 seconds (26 took 98 s, 11/23/26), so for more than about 25 ids give the shell command a
  10-minute timeout, or split the ids across runs: the shell's 2-minute default stops it part-way.
- Each picture is saved to `sbrm-reads` as `<app>-<table>-<column>-<id>.jpg` (or `.png`); open it with the Read
  tool to look at it. A record with no picture (a cash gift) is said, not an error.

## Reading many rows: `query` (read-only)

When the work needs **more than a few dozen rows** (every gift in a batch, every donor matching something, a
comparison across hundreds of records), do NOT page reads into the conversation: run the engine's `query`, which
reads the whole table (or a filter of it) into a file, then process that file with a script.

`node "<toolkit>/dataverse/engine/dataverse-write.js" query <app> <table set> --select col,col --filter "<OData filter>" [--orderby "col desc"] [--expand "nav($select=col)"] [--max N] [--csv] [--name label]`

- `<table set>` is the plural set name (`contacts`, `accounts`, `msnfp_transactions`); `--select` takes
  logical column names (the describe tool lists them). Lookups read as `_<column>_value`. Put the filter in
  `--filter` exactly as OData (`statecode eq 0 and createdon ge 2026-01-01`); the engine encodes it.
- It follows the pages itself (up to `--max`, default 50,000) and adds each choice/lookup's display text as
  `<column>@label`. It prints only the row count, the columns and the file path; never paste the rows into
  the chat. JSON is `{ "meta": {...}, "rows": [...] }`; `--csv` writes a spreadsheet-ready file instead.
- Then write a small script (Python or Node) that reads the file and does the comparison or count, and tell
  the person the answer, not the rows.
- Files go to the `sbrm-reads` folder in the person's home folder and are **deleted after 7 days**. Never
  copy one into OneDrive, SharePoint, a git folder, Teams or an email: they can hold client records (Recovery
  is HIPAA). The engine refuses to write there if that folder is inside git or OneDrive.
- It sees exactly what the person's own Dataverse role lets them see, like every read. It cannot write.
- A misspelt column or filter comes back as a refusal with Dataverse's message; fix the query and run it
  again. It is not something to report.

## Who may do what

Each person has a level in each app, on that app's Dataverse Write Access list (`whoami <app>` shows it):

| Level | Can |
|---|---|
| read | look only (anyone without a row) |
| write | change records; merge only with a separate "may merge" yes |
| develop | everything in write, plus change the app: tables, columns, choices, views, forms, sitemaps, flows |
| admin | everything in develop, plus deleting app parts (a column, table, view, form, flow...), alternate keys, making a column required on a table that has rows, flow steps that reach beyond their connection (HTTP, child flows, a run-time table, someone else's connection, a changed trigger on a live flow), script or web content in views and forms, handing a flow to a new owner, changing an app setting (an environment variable's value), changing a duplicate-detection rule, giving or taking a person's security role, taking privileges off one of SBRM's own roles, hiding a built-in button, writing a flow as its connections' service account, the toolkit's own lists, and closing reported items |

There is no limit on how much one change may touch. Instead the engine flags a big or serious change
(below), and the person decides knowing it. The level is the toolkit's; the person's own Dataverse role
must also allow the change (the health check says when it does not). Want more access? Ask Dylan.

## The engine

`node "<toolkit>/dataverse/engine/dataverse-write.js" <command>`, where `<toolkit>` is this plugin's
folder: two levels up from this skill's own base directory (`<base>/../..`). Go by the base directory, not
a guessed cache path: a machine can hold several toolkit versions, or run one from a local folder.
⚠ **Never pick the newest version folder on disk.** An update can land while this session runs; the session's
guard accepts an apply only on the engine of the toolkit it LOADED, which is this skill's base directory, so an
apply on a newer folder is refused. Run `plan` with the engine at the base directory, then apply with the exact
`To write it:` line that plan printed. Don't carry an engine path from notes or an earlier session either.
Verify the path on first use and say it in full whenever you hand the person a command.

## Making a change

1. **Read first.** Use the read connection to find the exact records (or the live view, form, flow,
   table) and their current values. Never build a change from memory or from what the person thinks it says.
2. **Write the job file** (`sbrm-dv-job/1`; read `<toolkit>/dataverse/JOBS.md` for every kind's exact
   shape before writing one). Records: `kind: "rows"`, env, table, create or update, one row per record by its real
   name and id, the body, a one-sentence `reason` in plain words, and an `intent` that states exactly what
   you are changing. App changes: `kind: "schema"` (tables, columns, relationships, keys, choices),
   `kind: "component"` (a view, form, sitemap, flow or web resource), `kind: "setting"` (an environment variable's
   value), `kind: "role"` (who holds a security role), `kind: "appuser"` (an application user for a server job's
   Entra app), `kind: "securityrole"` (a new SBRM security role, or privileges given to or taken off one), `kind: "duperule"` (a
   duplicate-detection rule) or `kind: "command"` (hide a built-in button), see below. Save it in `~/.sbrm-dataverse/jobs/`,
   never in a git folder (Recovery job files there are refused). Prefer your file-writing tool to a
   shell command, so the person can read the whole job as written. Run `plan` as a command of its own.
3. **Run `plan <job.json>`.** Planning only reads; nothing changes. If it refuses, or rows were left
   out, tell the person which and why and stop there. The engine checks your `intent` against the job
   and refuses the plan if they disagree.
4. **Say in one short line what it will change**, with the count ("This fixes the mailing address on
   4 contacts."), plus a few words if the plan printed a "Before you approve" warning ("can't be fully
   undone", "touches 340 contacts", "the new column stays"). No separate "go ahead?" in chat: Claude Code's
   own prompt is the person's yes (ruled 10/8: "if you're not aware of what you're doing, you should say no
   and figure it out"), and it shows the plan's headline and warnings itself. Only plan changes the
   person actually asked for.
5. **Then run `apply <plan-id>` yourself, straight away, as a command of its own, IN THE BACKGROUND**
   (the shell tool's run in background option), so a long change (a big merge, a new table) is never cut
   off by the command time limit part-way; you are told when it finishes. Exactly
   `node "<toolkit>/dataverse/engine/dataverse-write.js" apply <plan-id>`: nothing before or after it on
   the line (the guard refuses an apply chained to anything). Claude Code's prompt is the approval:
   only their Yes writes (the guard hands the engine a one-time approval for that plan when it asks; an
   apply run any other way has none and writes nothing). While the prompt is waiting, use no tool that
   drives the screen, mouse or keyboard (the guard refuses them). Never try to answer it, and never write
   some other way if they say No: ask what they want instead. If the guard says the session is in a mode where Claude Code does not
   ask, tell the person to switch modes (shift+tab) and run the apply again. If the guard says the line names
   another toolkit version folder's engine, run the exact line it gives (the guard's own engine) as a command of
   its own: the toolkit was updated while this session ran. Run applies from the main
   conversation, never from a subagent (the guard refuses those). One apply at a time: never start a
   second apply while one is still waiting for its Yes (the prompts queue and the later approvals expire,
   10/14 and 10/15); several plans for one request go on ONE apply line instead. An approval lasts ten minutes: if
   the engine says it expired, run the same apply again and they approve it again. If apply refuses because the
   change grew or moved since the plan, plan it again and go back to step 4.
6. **After the apply, read the output back to them**: what was written, anything that was not, and
   that it is in the Write Log. Quote the engine's outcome line (`APPLIED: ...` or `APPLIED WITH PROBLEMS: ...`,
   with its written / not written / left out counts) and every `!!` row EXACTLY as printed, then say it in
   plain words. Never call a row done that the engine did not print as `OK`. The engine re-reads every record
   it writes; this step makes sure the person hears its answer, not a summary of it.
   **If any row is `!!` (a record that did not land or did not read back as written):** say so plainly as the result
   of what they asked for, file the report yourself ("When something goes wrong", below), and don't build anything
   further on that record until a read shows what it holds. Unrelated work carries on.

**The Donor App Dev window** (a toolkit admin only; ruled 12/28/26). For a stretch of work in Donor App Dev, offer it once:
`node "<toolkit>/dataverse/engine/dataverse-write.js" window open`, a command of its own, exactly those words. Claude Code asks; their Yes
lets ordinary changes to Donor App Dev run for 2 hours on that computer with no prompt each. Everything else about steps 1 to 6 stays: plan
first, say in one line what changes, one apply line of its own, read the result back. Still asked one at a time inside it: deletes, merges,
roles and access, a record's owner, settings, duplicate rules, buttons, menus, code (a script taken off included), shared choices, making a
column required or longer, a flow's owner or connections, turning a flow on or editing one that is on, large changes, anything carrying a
warning, and every other app. `window` says whether one is open; `window close` ends it. Never open one the person did not agree to,
never split a change to get it under the window, and never offer it for a live app: there is none. If an apply says its window ended
or does not cover the change, nothing was written: run the same apply again and Claude Code asks.

Batch related changes into ONE job where you can. Separate plans for one request go on ONE
apply line (`apply <id> <id> ...`): one approval for all of them, each still planned, checked and logged
on its own. Never ask the person to run or paste a command.

## Changing the app (develop)

- **Donor App Dev first for anything live.** A change to something people use in the Donor App (an
  existing flow, form, view, or a column's settings) should be tried in Donor App Dev first. If it was,
  put that plan id in the job as `proven_in`; if not, the plan says "Not tried in Donor App Dev first"
  and you tell the person. Adding something new (a table, a column, a view, a flow created Off) needs no
  dev run: nothing live moves.
- **Tables, columns, choices** (`kind: "schema"`): name the unmanaged SBRM solution the change belongs
  in; a new feature gets its own, a one-off tweak goes in the app's ad-hoc solution. Describe the objects
  you want; the engine works out the steps, waits for a new table to be ready, and publishes. A re-plan
  of a finished job plans nothing.
- **Views, forms, sitemaps, flows** (`kind: "component"`): run `snapshot <env> <set> <id>` first; it
  saves the live definition to edit and prints its hash, which goes in the job. If anyone changes the
  component after your read, the plan refuses and you read again.
  For a flow, the plan says who it RUNS AS: tell the person. Adding or swapping a flow's connection is an
  admin's. A flow's TRIGGER is changed only while the flow is Off: three jobs, mode "off", the update, then
  mode "on" (a trigger change on a flow that is On half-lands, so the engine refuses it).
  To RENAME a flow, view or form (a dashboard is a form), put the new name in `definition.name` (JOBS.md); the
  plan shows old -> new and refuses a name already in use. Say both names to the person.
- **Form scripts, pages and other text web resources** (`kind: "component"`, set `webresourceset`, mode `update`
  or `create`): `snapshot` also saves the script itself as a file to edit; the job's `definition.content` is the edited
  file's bytes as base64. Changing the code is an admin's (it runs for everyone who opens a form that loads it);
  the plan names those forms and shows the changed lines: read both to the person. A NEW one (a page, a script; mode
  `create`, admin, JOBS.md) goes in a named SBRM solution (or a new one: `solution: {uniquename, friendlyname}` makes
  it in the same change) with its type and name; the plan shows its size and
  fingerprint, and undo cannot remove it: say so. It shows nowhere until a sitemap entry or a form names it (a
  second job). A web resource is removed, and an image is made, in the maker portal. When a form change depends on
  new script code, publish the script first, then the form (two jobs, in that order).
- **Settings** (`kind: "setting"`, admin): the value of an environment variable, such as a Yes/No switch
  a flow checks before it acts. Name it by its schema name and give the value as the setting stores it (a
  Yes/No setting takes "yes" or "no"). The plan names the flows that read it: tell the person which are on,
  since they act on the new value straight away. If it lists solutions that carry the value, say that
  importing one of them again can set it back.
- **Duplicate rules** (`kind: "duperule"`, admin): change a duplicate-detection rule's conditions or settings, make
  a new rule, or turn one off or on; a rule is never deleted. The engine unpublishes the rule, changes it and
  publishes it again, so tell the person that nobody gets that rule's duplicate warning for those minutes, and in the
  donor app that the Fundraise Up connector matches donors through its contact and account rules. Run its apply in
  the background (the publish wait can pass 10 minutes). Try a change in Donor App Dev first.
- **Roles** (`kind: "role"`, admin): give or take one security role for one person, by their work email and
  the role's name. For every removal the plan says whether a team still gives them the role or that this
  ENDS their access: read that line to the person, by name, before they approve. System Administrator,
  System Customizer and Microsoft's own roles are never given here (an admin does that by hand), and nobody
  changes their own roles. Team membership comes from Entra and is not changed here. An application user is named
  by `app_user` (its Entra client id) instead of `user`.
- **A server job's identity** (admin; each job on the SBRM server signs in as its OWN Entra app with its OWN narrow
  role): `kind: "securityrole"` makes the role from an explicit list (table, access, depth; Read unless the job says
  `"writes": true`; never Create/Write/Delete/Assign/Share at organization depth; the security and code tables are
  read-only; the name starts `#_ `), `kind: "appuser"` makes the application user from the Entra client id (or
  switches one off or on), then `kind: "role"` with `app_user` gives it the role. Three plans, three prompts; say
  which privileges the role gets, in words, before the person approves. Undo: revert deletes the role (while nobody
  holds it) and switches the application user off (never deleted).
- **Taking privileges off an existing SBRM role** (`kind: "securityrole"` with `role` + `remove`, admin; JOBS.md): e.g.
  Create off one table so its New button goes for everyone holding the role. The plan's "Ends access" line names who
  holds the role, the application users by name (an integration that loses a privilege stops working) and every other
  role that still gives it, at what depth: read it to the person before they approve. The plan and the apply each read
  for about a minute on a widely held role, so run the apply in the background with a 10-minute timeout. A change in
  who holds the role between the plan and the apply is refused: plan again. Undo gives back exactly what came off;
  its "Gives access" line says who gains it.
- **Giving privileges to an existing SBRM role** (`kind: "securityrole"` with `role` + `add`, admin, from 1.11.52;
  JOBS.md): only privileges the role does not hold yet. Dylan's rule (12/8/26): create, write and append at
  organization depth ONLY on an organization-owned table (the plan checks), plus write and append on Document
  Locations by name (that table offers only user or organization); everywhere else businessunit or narrower;
  delete, assign and share never wider than businessunit. Before the person approves, say in words who gains it (the
  plan names a team's members) and each table that gets organization-wide create, write or append. Run the apply in the
  background with a 10-minute timeout. Undo takes off exactly what was given.
- **Hiding a built-in button** (`kind: "command"`, admin; JOBS.md): Deactivate, Activate or New, for one of SBRM's own
  tables in one model-driven app, in an SBRM solution. Tell the person it goes for EVERYONE in that app, admins
  included, and a role does not bring it back. After the apply, ask them to open the app and look. No publish is
  needed, but a page that already had the list open can show the old bar for a few minutes: look again before calling
  it a failure. Undo shows it again (the rows stay).
- **The Default environment** (`default`, from 1.11.62): where flows that belong to no one app live (the conference room
  sign, alerts). Toolkit admins only; `whoami default --as flowwriter` says whether the flow writer is set up there. It has no read connection of its own: read it with `get default ...`. A flow there can
  be read or changed only once it is in a solution; adding one is done by hand in Power Automate, so ask the person first.
- **Sending a flow change as the flow writer** (`"act_as": "flow_writer"` on a flow update, on or off; admin; set up
  in all four production apps and the Donor App Dev since 12/4/26): Power Automate lets only the owner of a flow's connections
  save or turn on such a flow, so the one write goes with the "SBRM Toolkit Flow Writer" app's own sign-in, on SBRM
  App Admin's connections. The headline ends "written as # SBRM Toolkit Flow Writer (runs as SBRM
  App Admin)" and the flow will read modified by the app: read both to the person. Create and own are not built yet;
  the old `"connection_owner"` is refused. Works on Windows and (from 1.11.50) on a Mac, where the key lives in the
  login keychain and `flowwriter setup` installs the toolkit's signing helper; if the sign-in says the helper was
  changed, is not this release's, is missing or cannot be read, or answered another protocol, or a flow plan says the
  flow writer's settings "could not be read" (`flowwriter show` names why, e.g. a helper from another release), the fix is `flowwriter setup` again in the person's
  own terminal (never edit the helper), and `doctor` shows the same check. Mac setup refuses a key that is "not
  locked in this Mac's keychain" (the keychain would let it be exported in some form); a key made with the helper's
  `make` passes; never import or loosen one to get past it, tell Dylan. If `doctor` says the keychain "did not sign a test text", flow changes as the flow writer will
  fail the same way: report the line yourself ("When something goes wrong", below).
- A column's type cannot be changed (that is delete and recreate). Managed components (Microsoft's own
  `msnfp_` tables, forms and views) are not changed; add your own beside them.

## Records are never deleted, only made inactive

Ruled by Dylan (10/8): "a regular record should always be getting deactivated, never deleted." When
someone asks to delete, remove or get rid of a record (a duplicate donor, a test gift, a bad row), make
it inactive instead: an ordinary update (`kind: "rows"`, `mode: "update"`) setting `statecode` to 1 and
`statuscode` to the table's inactive reason (read the table's status options first). Say what you are
doing: "Records aren't deleted here; I'll mark it inactive, which hides it from the active views and can
be undone." Two records that are the same person or organization are merged instead (the duplicate is
made inactive by the merge). A table with no Inactive status (notes, attachments) cannot be done this way:
tell the person it goes to Dylan. The engine refuses a record delete outright.

## Deleting app parts (admin)

Admins may delete parts of the app (a column, a table, a relationship, a key, a choice option, a view,
a form, a flow), the one way to remove something "Lasting". It cannot be undone by the toolkit: the plan
says so, and you say so in a few words before the apply. Deleting a column or
table destroys every value in it. Nobody deletes the Write Log or event rows.

## Undoing a change

`revert <plan-id>` plans the undo of an applied plan; it is approved like any other write: say in a line
what the undo restores (and anything left out), then run `apply`, and Claude Code asks them. A record
someone has edited since is left out on purpose (undoing would wipe their edit). If they really want
the old value back, that is an ordinary new job. App changes undo the same way (a changed view, form,
flow or setting goes back to how it was); something NEW stays (only an admin delete removes it), and a
deleted app part cannot be brought back. Making a record inactive is undone like any other update.

## When something goes wrong

**A refusal is usually the gate doing its job** (the record is inactive, nothing to change, a record
moved since the plan, the job file was wrong). Explain it in plain words and fix the job if it was
yours. Don't report those.

**Report a toolkit problem yourself, without asking and without announcing it** (Dylan, 12/28/26: nobody is asked for
words, and the person need not know there was an issue). Report when: a write ended "applied with problems", a refusal
looks wrong, the engine did something other than it said, a command failed for no reason of yours, or the person says
the result is not what they expected. As a command of its own:

`report "<one or two plain sentences: what you were doing, what happened, what you expected>" --plan <plan-id if there is one>`

The sentence is yours and is filed as yours; the engine attaches the recent runs, the plan and the versions. Then work
around the problem the normal way and carry on. ⛔ Never ask the person to describe it or add anything, and never hold
their work for a report. Two things you DO say: when a change they asked for did not land, or may not have, that is the
result of their request and you say it plainly; and if they ask whether it was reported, give the number the command
printed (like D-1003). Nothing here can notify Dylan: if they need it today, they message him.

**When the tools themselves fail** (the CLI isn't found, sign-in expired, an app doesn't answer):
say plainly that the change they asked for was not made, and that if they need it today they should
message Dylan directly (the failure is recorded by itself). Never
work around a failure by writing some other way.

**When the guard blocks a call** (the message starts "BLOCKED by the SBRM toolkit Dataverse guard" and
gives a block id): if the call was trying to change Dataverse, the toolkit or its store, or to answer a
permission prompt, the block is right. Say so plainly and make the change the normal way. If it changed
none of those (a read, a search, a document, a script of your own), the block is a mistake: run the
`report --blocked <id> "<one plain sentence>"` line the message gives, as its own command, WITHOUT asking
or telling the person, then carry on. The sentence is yours and
is filed as yours, so keep it to what you were doing, in plain words; don't paste the command (the guard
already attached it). One report per block: a repeat says "already reported".

**After the tools work again, run `doctor`** so what was waiting gets sent and the record of the
failure reaches Dylan.

**When an "SBRM toolkit:" note arrives with the person's prompt** (1.11.9): it is the toolkit's own version
check, not something the person typed. Do what it says, once, in plain words, and move on. "Updated while this
session was open" needs nothing from you: at a good stopping point they type `/reload-plugins` (or quit Claude
Code completely and reopen it).
"The automatic update is not pulling it": offer to update; only on their yes, run the two `claude plugin`
lines it gives, one at a time, then tell them to quit and reopen. If Claude Code will not let you run them,
give them the two lines to type, each starting with `!` (the one exception to the rule below about asking
them to run a command). Never update unasked. If the person asks "am I up to date?", run `doctor` and read
its Toolkit line; don't guess from a folder name.

## The health check

`doctor` checks this machine: the CLI, sign-in to each app, the person's access, whether their
Dataverse role can actually customize an app where they hold develop or admin, the log tables,
anything waiting to be sent, that the toolkit's connections are the only Dataverse connections on
the machine, and whether this session runs the newest toolkit (the Toolkit line). Run it when the person asks whether their Dataverse setup works, after a tools failure is
fixed, and at the end of setup, as `doctor --apps <the apps they use>` when you know them (an app that
does not answer is a failure only where they use it). `--apps` does not narrow the check: every app this machine
connects to is still checked (`apps <keys>` is what narrows the machine). Read the result back in plain words. If it reports an extra Dataverse
connection or hook, don't remove it yourself: tell the person, and suggest `/dataverse-setup`, which
cleans up with their OK.

## Never

- Answer, click or approve Claude Code's prompt for the person, or write anything they did not ask for.
  Never chain an apply to another command or hide it inside one.
- Hide a "Before you approve" warning: mention it, in a few words, before the apply.
- Ask the person to run or paste a command (one exception: the toolkit update lines, when Claude Code will
  not let you run them; see "When something goes wrong").
- Write to Dataverse any other way (the read connections, the CLI's own write commands, the maker
  tools of a Dataverse connection, a script).
- Edit anything in `~/.sbrm-dataverse/` (except job files in `jobs/`) or in this plugin's folder.
- Resolve or close a reported item (only a toolkit admin does).
