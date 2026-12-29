# Job files (`sbrm-dv-job/1`)

What a Claude session writes before `plan`. A job file is a REQUEST: the engine trusts nothing in it,
reads everything live, and refuses (never repairs) anything not exactly right. Save job files in
`~/.sbrm-dataverse/jobs/`, never in a git folder. Every job has:

- `contract`: `"sbrm-dv-job/1"`
- `kind`: `rows`, `merge`, `schema`, `component`, `setting`, `role`, `appuser`, `securityrole`, `duperule` or `command`
- `env`: the app's key (`donorapp`, `fedev` = Donor App Dev, `hgs`, `recovery`, `soberliving`, and `default` = the Default
  environment, where flows that belong to no one app live; toolkit admins only)
- `source`: `"claude-session"` (or the script that made it)
- `reason`: one plain sentence on why, one line, at most 500 characters
- `intent`: what you say the job does; the engine checks it against the job and refuses the plan on any
  difference, so the sentence you tell the person and the file always agree

Who may run which kind is the person's level in that app (`whoami <env>`): write for `rows` (and `merge`
with a merge grant), develop for `schema` and `component`, admin for `setting`, `role`, `securityrole`, `appuser`,
`duperule`, `command` and for deleting an app part (records are never deleted).

## Records: `kind: "rows"`

```json
{ "contract": "sbrm-dv-job/1", "kind": "rows", "env": "donorapp", "table": "contacts", "mode": "update",
  "source": "claude-session", "reason": "Fix the mailing address from returned mail.",
  "intent": { "verb": "update", "count": 1, "table": "contacts", "fields": ["address1_city", "address1_line1"] },
  "rows": [
    { "name": "Jane Example", "id": "<contact guid>", "body": { "address1_line1": "123 Main St", "address1_city": "Santa Barbara" } }
  ] }
```

- `table` is the entity SET name (plural, lowercase). `mode`: `create` or `update`.
- Each row: `name` (the record's human name), `id` (update), `body` (create and update): plain
  columns by logical name, lookups as `"<NavigationProperty>@odata.bind": "/<set>(<guid>)"` (null clears).
- `intent.fields` lists every column the rows set. A lookup may be named by its column (`msnfp_appealid`)
  or its key (`msnfp_AppealId@odata.bind`); either agrees (1.11.7).
- The record's owner (on some tables labelled Case Manager): `"ownerid@odata.bind": "/systemusers(<guid>)"`
  for a person or `"/teams(<guid>)"` for a team, never `/owners(...)` (1.11.14). A disabled user is refused
  at plan time, since Dataverse will not assign a record to one.
- Optional: `verify` (columns to read back; every written column is read back anyway), `amount_field`
  (+ `intent.amount_total`), per create row `dup_filter` (one OData filter; a match leaves the row out).
- **Records are never deleted, only made inactive** (ruled 10/8): an `update` with `"statecode": 1` and the
  table's inactive `"statuscode"` (read its status options first; the engine does not check that the two belong together,
  and Dataverse refuses the row if they do not, so nothing wrong is written). The plan headline says "Mark N ...
  inactive"; undo makes them active again. A `delete` mode is refused at `check`.

## Merges: `kind: "merge"` (donor app accounts and contacts)

```json
{ "contract": "sbrm-dv-job/1", "kind": "merge", "env": "donorapp", "table": "accounts",
  "source": "claude-session", "reason": "The intake made a copy of this foundation.",
  "intent": { "verb": "merge", "pairs": 1, "table": "accounts" },
  "pairs": [ { "keep": { "id": "<guid>", "name": "Example Foundation" },
               "duplicate": { "id": "<guid>", "name": "Example Foundation, Inc." },
               "fill_blank": ["telephone1"], "name_override": null } ] }
```

`fill_blank`: columns copied from the duplicate where the kept record is blank. `name_override`: who
confirmed two differently named records are the same, and why. Needs the merge grant (or admin).

## App changes: `kind: "schema"` (develop)

Tables, columns, relationships, alternate keys and choice options, in a named unmanaged SBRM solution.
Describe the OBJECTS; the engine works out the steps, waits for a new table, publishes, reads back.

```json
{ "contract": "sbrm-dv-job/1", "kind": "schema", "env": "fedev",
  "solution": { "uniquename": "SBRMInterviews", "friendlyname": "SBRM Interviews" },
  "source": "claude-session", "reason": "Track interview dates on the new Interviews table.",
  "intent": { "verb": "develop", "solution": "SBRMInterviews", "objects": { "tables": 1, "columns": 1 } },
  "objects": {
    "tables": [ { "schema_name": "sbrm_Interview", "display": "Interview", "plural": "Interviews",
                  "description": "One row per intake interview.",
                  "primary": { "schema_name": "sbrm_Name", "display": "Name" } } ],
    "columns": [ { "table": "sbrm_interview", "type": "date", "schema_name": "sbrm_InterviewDate", "display": "Interview Date" } ]
  } }
```

- Every object has an `action`: `create` (the default), `update` or `delete` (admin). Schema names carry
  the `sbrm_` prefix; `table` / `column` name existing ones by logical name (lowercase).
- **tables**: create `schema_name, display, plural, description, primary {schema_name, display,
  max_length?}, audit?, change_tracking?, quick_create?`; update `table, set {display, plural,
  description, audit, change_tracking, quick_create}`; delete `table`.
- **columns**: create `table, type, schema_name, display, description?, required?` plus by type:
  `text` / `memo` (`max_length`), `whole_number` (`min_value, max_value`), `decimal` / `money` (`min_value,
  max_value, precision`),
  `yes_no` (`default`), `date`, `datetime`, `choice` / `multi_choice` (`options` [labels], or
  `global_choice`), `autonumber` (`format` with `{SEQNUM:n}`). Update `table, column, set {display,
  description, required, max_length}` (length only UP; a type never changes). Delete `table, column`
  (destroys every value in it). Raising `required` on a column with blank rows, or creating a required column on a table that has rows, is
  admin.
- **relationships**: `type: "one_to_many"` (a lookup: `schema_name, display, referenced, referencing,
  required?, show_on_parent?`) or `"many_to_many"` (`schema_name, entity1, entity2, menu1?, menu2?`);
  delete by `schema_name` (admin).
- **keys** (admin): create `table, schema_name, display, columns`; delete `table, key`.
- **options**: `target` is `{table, column}` for a column's own choice or `{global}` for a global choice;
  `create` (`label`, `value?`), `update` (`value`, `label`), `reorder` (`order`: every value), `delete`
  (`value`, admin).
- `intent.objects` counts each kind the job lists. Optional `proven_in`: the Donor App Dev plan id of the
  same change, for an update to something live in the Donor App.
- A re-plan of a finished job plans nothing. Managed objects, Microsoft's `msnfp_` columns, and solutions
  under another publisher are refused.
  One exception (1.11.45): F&E's global Gift type choice `msnfp_paymenttypecode` may take a NEW option (`create`;
  relabel, reorder and delete stay refused), matched by its name and metadata id. The toolkit never removes it.

## App changes: `kind: "component"` (develop)

A view (`savedqueries`), form (`systemforms`), sitemap (`sitemaps`), Power Automate cloud flow
(`workflows`) or text web resource (`webresourceset`: a form script, HTML, CSS or XML). Read the live component first:

`node "<toolkit>/dataverse/engine/dataverse-write.js" snapshot <env> <set> <id>`

It prints the `snapshot_hash` and saves the current definition to `~/.sbrm-dataverse/jobs/` to edit.

```json
{ "contract": "sbrm-dv-job/1", "kind": "component", "env": "donorapp",
  "component": { "set": "savedqueries", "id": "<view guid>", "name": "Active Donors" },
  "mode": "update", "definition": { "layoutxml": "<grid name=\"resultset\" object=\"2\" jump=\"fullname\" select=\"1\" icon=\"1\" preview=\"1\"><row name=\"result\" id=\"contactid\"><cell name=\"emailaddress1\" width=\"150\" /><cell name=\"fullname\" width=\"300\" /></row></grid>" },
  "snapshot_hash": "<64 hex from snapshot>", "proven_in": null,
  "source": "claude-session", "reason": "Show the email column first.",
  "intent": { "verb": "update", "component": "view", "name": "Active Donors", "changed": ["columns"] } }
```

- A create's `solution` (from 1.11.41) may also be `{ "uniquename": "SBRMRecoveryBedBoard", "friendlyname": "SBRM
  Recovery Bed Board" }`: an existing SBRM solution of that name is used; a missing one is MADE by this change under the
  environment's SBRM publisher, just before the component (the plan says "a new solution, made by this change"). A bare
  string names an existing solution only. If the component then fails, the empty solution stays and the outcome says so.
- `mode`: `update`, `create` (with `solution` = an unmanaged SBRM solution's unique name; a new view needs
  `returnedtypecode`, `fetchxml` and `layoutxml`, a new form `objecttypecode` and `formxml`, a new flow
  `clientdata`, a new web resource `content` and `webresourcetype`, see below), and for flows only `on`, `off` and `own` (with `owner` = the new owner's systemuser id;
  admin, since a flow acts as its owner; a NEW flow on App Admin's connections is handed over only AFTER its first
  turn-on, see the order under `"act_as": "flow_writer"` below); `delete` is admin, and never a flow that is On.
  Every mode except `create` needs the `snapshot_hash` from `snapshot`.
- `definition` holds only what changes: flows `clientdata` (+ `description`), views `fetchxml` /
  `layoutxml`, forms `formxml`, sitemaps `sitemapxml`. Every field a form names must exist on the table (a
  dashboard, a form with no table, has none to check).
- **Renaming** (from 1.11.30): a flow, view or form (a dashboard is a form) takes `definition.name`, the NEW name,
  one line, at most 100 characters (a view 200). `component.name` and `intent.name` stay the CURRENT name, and
  `intent.changed` lists `name`. It may ride with a definition change or stand alone. The plan shows
  `Name: 'old' -> 'new'` first and refuses a name another component of that kind already has on the same table
  (a form also of the same type). Revert renames it back. A sitemap and a web resource are renamed in the maker
  portal. Example, a dashboard:
  `{ ..., "component": { "set": "systemforms", "id": "<form guid>", "name": "Board Dashboard" }, "mode": "update",
  "definition": { "name": "Development Dashboard" }, "snapshot_hash": "<from snapshot>",
  "intent": { "verb": "update", "component": "form", "name": "Board Dashboard", "changed": ["name"] } }`
- A dashboard (objecttypecode `none`) is published by its own id, never as a table.
- `intent.changed` (updates only; leave it out for every other mode) lists every section that changes; the
  engine computes the same list from its own diff and refuses on any difference. Flows: `name, trigger,
  concurrency, actions, notes, connections, description, other`. Views: `name, columns, filters, sort,
  description, other` (`columns` is the cells and the fetched attributes; anything else in the layout, such as
  the grid's `jump` column (the one a row's link opens), `select`, `icon` or `preview`, or the row's `name`/`id`,
  is `other`: changing a view's jump column with its cells is `["columns", "other"]`). Forms: `name, tabs, sections, fields, events, description, other`. Sitemaps: `areas,
  groups, subareas, other`. A refusal names the sections it found.
- Admin, not develop: a flow step that reaches beyond its connection (an HTTP step, a child flow, a table
  named at run time, a step on someone else's connection), anything in a flow's "other" section, a
  changed trigger or connection on a live flow, a script or web content in a view or form, handing a
  flow to a new owner. A flow that holds a secret in plain text is refused: move it to a Secret
  environment variable first.
- A flow plan prints who the flow RUNS AS (its connections' owner): say it to the person. Adding or
  swapping a connection, or changing the trigger of a flow that is On, is admin. Turning a flow On fails
  unless the person owns its connections; the engine says who must do it (where the app lists a flow writer, an admin
  sends the turn-on with `"act_as": "flow_writer"`, below).
- **Admin only: `"act_as": "flow_writer"`** on a flow `update`, `on` or `off` (an existing cloud flow, category 5;
  never a classic workflow, business rule or action). Power Automate lets only the owner of a flow's connections save
  it or turn it on, so with this key the ONE write is sent with the "SBRM Toolkit Flow Writer" app's own sign-in, on
  SBRM App Admin's connections (`flow_writer/PLAN.md`; the flow's connection must be shared with the app, "Can use":
  live tests T4/T5, 11/30/26, refused the app without the share and passed with it; setup shares each of App Admin's
  connections once per app). The job never names anyone: the engine reads
  who owns the flow's connection references (ONE account, not the person, enabled, on the app's Write Access list with
  level `service` and not also as a person) and which app is the flow writer (ONE Write Access row with level
  `flowwriter` naming the app's client id; its application user must be enabled), and refuses unless this computer is
  set up to sign for that same app (`flowwriter setup`, the person's own terminal; on Windows the key is a
  non-exportable certificate in Cert:\CurrentUser\My, on a Mac (1.11.50) a non-extractable key in the login keychain,
  signed through the toolkit's Swift helper; Mac setup refuses a key the keychain would let out (any export allowed,
  or no clear answer), then copies the helper into the store's `bin` folder and pins it by its hash; `doctor` checks
  the helper and has the keychain sign a fixed test text, so a key the keychain will not use shows there first). The headline ends "written as # SBRM
  Toolkit Flow Writer (runs as SBRM App Admin)" and the plan says Dataverse will show the flow modified by the app:
  say both. Everything else (plan, the re-checks, the read-back, the Write Log row) stays on the person's own sign-in,
  and the Write Log names the person as the approver. If the flow does not read back modified by the flow writer, the
  outcome is a read-back mismatch, printed; if Power Automate refuses, its own words follow ours: say so. Undo (revert)
  goes the same way only, from a computer with the flow writer set up and its certificate valid. `create` and `own` with `act_as` are
  not built yet and are refused. The 11/19 value `"connection_owner"` (Dataverse's on-behalf-of header) is retired:
  Power Automate judged the signed-in token, so a job carrying it is refused with a line naming `"flow_writer"`.
  Set up in all four production apps and the Donor App Dev since 12/4/26 (`flow_writer/ROLLOUT.md`); where an app
  lists no flow writer the plan says so.
  **A NEW flow on App Admin's connections, where the flow writer is set up, goes in THIS order** (proven 11/30 and
  12/1/26): (1) `create` it Off as the person (no `act_as`); (2) `on` with `"act_as": "flow_writer"`, its first
  turn-on, sent as the app; (3) `own` to SBRM App Admin as the person (`owner` = App Admin's systemuser id). Never
  `own` first: Power Automate refuses the hand-over of a flow that has never been turned on (12/1/26, test B,
  ConnectionAuthorizationFailed), judging it like a turn-on by the person's own sign-in. Once App Admin owns it, later
  update / on / off go with `act_as` (test B: an `off` as the flow writer on a flow App Admin owns landed). Where the
  app lists no flow writer, the old way stands: create Off, App Admin turns it on once in the browser, then the toolkit.
  `whoami <env> --as flowwriter` checks
  the setup (one fixed read as the app) and prints the verdict plan and apply would reach on the app user's security
  roles. Those roles (held directly or through a team) are read at plan and again at apply: never System
  Administrator anywhere; in a dev copy (Donor App Dev) anything else passes, System Customizer included; in every
  other app EVERY role must be SBRM's own (unmanaged, named "#_ ..."), except, in the Default environment, the three
  Microsoft Project roles every user there gets through the built-in team (by id, `envs.json`, 1.11.63); a refusal names the role and the team. `doctor`
  shows an admin one "Flow writer" line per app that lists one, and the certificate's days left (a note from 30
  days, a failure in the last 7).

### A web resource (a form script or a page)

`mode` is `update` or, from 1.11.40, `create` (below); a web resource is removed, and any image is made, in the maker
portal. Only a text one: JavaScript, HTML, CSS or XML. `snapshot <env> webresourceset <id>` saves the definition AND the decoded
file beside it (`snapshot-<env>-webresourceset-<id>.content.js`), exactly as stored, line endings included. Edit
that file; `definition.content` is its bytes as canonical base64 (one line, no spaces), e.g.
`fs.readFileSync(file).toString('base64')` in node. `component.name` is the web resource's name
(`sbrm_/Transaction/Form.js`), not its display name.

```json
{ "contract": "sbrm-dv-job/1", "kind": "component", "env": "soberliving",
  "component": { "set": "webresourceset", "id": "<webresource guid>", "name": "sbrm_/Transaction/Form.js" },
  "mode": "update", "definition": { "content": "<the edited file, base64>" },
  "snapshot_hash": "<64 hex from snapshot>", "source": "claude-session",
  "reason": "Receipt Number only for Cash and Check.",
  "intent": { "verb": "update", "component": "web resource", "name": "sbrm_/Transaction/Form.js", "changed": ["content"] } }
```

- Sections: `content`, `description`. Changing `content` is admin (code that runs for everyone who opens a form
  that loads it) and carries a "Can't be fully undone" line; a description alone is develop.
- The plan shows the changed lines (`-` / `+`, by line number, indentation kept; a line-ending change is one
  line, never the whole file) and **Loaded by**: the forms whose definition names it. Apply PATCHes the content,
  publishes that web resource only, and reads it back. Revert puts the logged content back.
- A form that calls a NEW function in the script: publish the script first, then change the form (two jobs, in
  that order), or the form calls a function that does not exist yet.

**A NEW web resource** (`mode: "create"`, admin, from 1.11.40): a new page, script, stylesheet or XML file, in a named
unmanaged SBRM solution. No `id` and no `snapshot_hash`.

```json
{ "contract": "sbrm-dv-job/1", "kind": "component", "env": "recovery",
  "component": { "set": "webresourceset", "name": "sbrm_/BedBoard/BedBoard.html" },
  "mode": "create", "solution": "SBRMAdHocChanges",
  "definition": { "content": "<the file, base64>", "webresourcetype": 1, "displayname": "Bed Board" },
  "source": "claude-session", "reason": "A page that shows every bed and who is in it.",
  "intent": { "verb": "create", "component": "web resource", "name": "sbrm_/BedBoard/BedBoard.html" } }
```

- `component.name` is the new web resource's name, which is its address in the app (`WebResources/<name>`): it starts
  `sbrm_`, uses only letters, numbers, periods, underscores and single forward slashes, and ends in the extension of
  its type. `webresourcetype` (required): 1 HTML (`.html`, `.htm`), 2 CSS (`.css`), 3 JavaScript (`.js`), 4 XML
  (`.xml`). `displayname` (optional): one line, at most 200 characters. `description` is optional too.
- Always admin: it is new code in the app. The plan shows the file's line count, size and SHA-256 (compare it with the
  file on disk), the first 200 lines in `show`, **Loaded by** (normally "no form names it"; a form that ALREADY names
  it runs the new code the moment it is published, and the plan says so), and refuses a name that already exists,
  published or only saved in the maker portal.
- Apply POSTs it into the solution, publishes that web resource only, and reads back the content, type and display
  name. Undo cannot remove it (the maker portal does); change it afterwards with `snapshot` and `mode: "update"`.
- A new page shows nowhere until something names it: a sitemap entry (`<SubArea ... Url="$webresource:<name>" />`, a
  separate sitemap job, admin) or a form. Create the web resource first, then the sitemap or form (two jobs, in that
  order).

## App settings: `kind: "setting"` (admin)

The current value of an environment variable (a setting a flow or app reads, like a Yes/No switch). Name it
by its schema name (the environment variable's Name in the maker portal) and give the new value as text,
exactly as the setting stores it.

```json
{ "contract": "sbrm-dv-job/1", "kind": "setting", "env": "hgs",
  "setting": "sbrm_SharePointDocumentsEnable", "value": "yes",
  "source": "claude-session", "reason": "Turn the guest documents folder button back on.",
  "intent": { "verb": "set", "setting": "sbrm_SharePointDocumentsEnable", "value": "yes" } }
```

- Admin only: a setting can switch live automation on or off for everyone.
- The value must fit the setting's type: a Yes/No setting takes `"yes"` or `"no"` (how every one in
  SBRM's apps stores it; `"true"` is refused), a Number a number, JSON valid JSON, Text anything up to
  2,000 characters.
- Refused: a Secret or Data source setting (maker portal), a setting with no current value of its own
  (its default applies; the first value is made in the maker portal for now), a managed value, and the
  value it already has.
- Refused by its name alone (1.11.58), before its default or value is read: a setting that is not of type Secret
  whose name or display name marks a credential (secret, password, API key, token, credential, ...). It keeps a
  secret as plain text; it is moved to a Secret setting in Key Vault and retired, never changed here.
  `secrets-scan <app>` lists them.
- The plan names every cloud flow that reads the setting (on or off) and every solution its value sits
  in. **Can't be fully undone** when a flow that is on reads it: the flow acts on the new value from its
  next run. A solution carrying the value can set it back when it is imported again (that is how HGS's
  documents switch went to "no" on 12/4/2024), so say so if the plan lists one.
- Undo: `revert` sets the old value back, only while the setting still holds what the plan wrote. From 1.11.58 the log
  keeps the value WRITTEN, never one read back: a change whose read-back did not match is not undone (read the setting,
  then set it with a new job), and a write that timed out is read again and logged "written" only if it holds the value.

## Security roles: `kind: "role"` (admin)

Give or take ONE security role for ONE person, several rows per job (at most 25). Name the person by their
work email (their sign-in) and the role by its name exactly as Dataverse shows it.

```json
{ "contract": "sbrm-dv-job/1", "kind": "role", "env": "hgs",
  "rows": [ { "user": "name@sbrm.org", "role": "#_ SBRM Normal", "action": "remove" } ],
  "source": "claude-session", "reason": "Their direct grant ends; the Homeless Program team gives the same role.",
  "intent": { "verb": "roles", "add": 0, "remove": 1 } }
```

- Admin only: a role decides what someone can see and change.
- Every role has one copy per business unit, and a person can hold only their own unit's copy; the plan
  picks it. Roles are compared by their root, so a team in another unit counts.
- **Never given here** (ruled 10/19/26): System Administrator and System Customizer (an admin gives them by
  hand in the Power Platform admin center), and any Microsoft (managed) role: only SBRM's own roles are given.
  Any role may be taken away, except System Administrator from the last enabled person who holds it (app
  users do not count).
- Always refused: your own roles, and a role added to a disabled account. Taking a role from a disabled
  account is allowed (tidy-up).
- A row that cannot go is left out with its reason; the rest go ahead. Every row left out refuses the plan.
- For every removal the plan says either **"Access continues through the team X"** or **"This ends their
  access"**, which is a warning on its own line (**Ends access**). Team membership in Dataverse can lag Entra,
  so check the Entra group before relying on a team. Entra team membership is out of scope here.
- Undo: `revert` makes the opposite change, only while each grant still is what the plan left. Undoing the
  removal of System Administrator or a Microsoft role is refused like any such add: an admin gives it back.
- **An application user** (from 1.11.31) is named by its Entra client id instead of an email:
  `{ "app_user": "<client id>", "role": "#_ sbrmapps Mail Guide (read)", "action": "add" }`. The row must find
  exactly one application user (access mode 4) carrying that id; a person's account is never named this way.

## Application users: `kind: "appuser"` (admin, from 1.11.31)

Each job on the SBRM server signs in as its OWN Entra app (ruled per-consumer 10/19 + 10/21/26), and Dataverse lets the
app in only through an application user. This makes one, or switches one off or back on.

```json
{ "contract": "sbrm-dv-job/1", "kind": "appuser", "env": "hgs", "action": "create",
  "client_id": "<Entra Application (client) ID>",
  "source": "claude-session", "reason": "The Mail Sorting Guide job signs in as its own Entra app.",
  "intent": { "verb": "appuser", "action": "create", "client_id": "<the same id>" } }
```

- `action`: `create`, `disable` (switch off) or `enable` (switch on). `business_unit` (create only, optional): the unit's
  name exactly; left out, the root business unit.
- Create is refused if any user already carries the client id. Dataverse names the user after the Entra app (`# <name>`);
  whether the client id is a real app in the tenant is Dataverse's answer at apply (a failed create writes nothing).
- Never switched off here: an application user holding a Microsoft (managed) role (a Microsoft or vendor integration).
  Disable warns **Ends access**; create warns **Lasting**.
- Undo: a create is undone by switching the user OFF (an application user is never deleted here); a switch by the
  opposite switch, only while it is still in the state the plan left.

## New SBRM security roles: `kind: "securityrole"` (admin, from 1.11.31)

One new role from an explicit privilege list: the narrow role a server job's application user holds.

```json
{ "contract": "sbrm-dv-job/1", "kind": "securityrole", "env": "hgs", "name": "#_ sbrmapps Mail Guide (read)",
  "description": "Read-only role for the Mail Sorting Guide job.",
  "privileges": [ { "table": "sbrm_guest", "access": ["read"], "depth": "organization" },
                  { "table": "sbrm_bednight", "access": ["read"], "depth": "organization" } ],
  "source": "claude-session", "reason": "The Mail Sorting Guide job reads guests and bed nights.",
  "intent": { "verb": "securityrole", "name": "#_ sbrmapps Mail Guide (read)", "privileges": 2, "writes": false } }
```

- `name` starts with `#_ ` (SBRM's own roles), at most 100 characters, and no role of that name may exist.
- `privileges`: one entry per table (logical name), `access` from read, create, write, delete, append, appendto, assign,
  share; `depth` from user, businessunit, parentchild, organization. The plan resolves each from the table's metadata and
  refuses a depth the table cannot take (an organization-owned table takes organization only).
- **Read unless the job says `"writes": true`** (and `"writes": true` with only reads is refused). Never here: create,
  write, delete, assign or share at organization depth; anything but read on the security and code tables (roles, users,
  teams, business units, field security, solutions, flows, plug-ins, web resources, environment variables, connection
  references, the Write Log; from 1.11.48 also callback registrations, process triggers, flow binaries and process
  stages).
- `intent.privileges` counts every access on every table (2 tables with read = 2).
- The role is made in the root business unit (Dataverse copies it to every unit). Dataverse also gives every new role a
  baseline (read on plug-ins and SDK messages, read/create/write on SharePoint data, 9 privileges as read live 11/9/26);
  the read-back allows exactly the asked-for privileges at their depth plus that baseline, and lists both in the log.
- Undo: `revert` deletes the role, only while nobody holds it (any person, application user or team, through any
  unit's copy) and its privileges are what the apply left. A delete is not undone; re-create it with a new job.
- Giving the role: `kind: "role"` with `app_user`. A server job's identity is three jobs: securityrole, appuser, role.

### The one-role exception: `#_ toolkit Flow Writer` (from 1.11.48)

Dylan, 12/1/26: "I rule a one role exception so the toolkit can create the role". The role the SBRM Toolkit Flow
Writer app holds to turn on and edit flows (production apps refuse a Microsoft role on it, from 1.11.47). Only a role
named exactly `#_ toolkit Flow Writer` (case included) may also hold:

- write, append and appendto on flows (`workflow`) at user or businessunit depth, never wider; read as for any table.
  Every person who makes flows and SBRM App Admin sit in the root business unit in every app (read 12/1/26).
- the two privileges that belong to no table, named in the job as `{ "privilege": "prvFlow", "depth": "organization" }`
  and `{ "privilege": "prvWorkflowExecution", "depth": "organization" }` (Dataverse gives them at organization only).
  Each counts as one in `intent.privileges` and needs `"writes": true`.

Nothing else is lifted: no create, delete, assign or share on flows, nothing but read on the other security and code
tables, nothing for any other name, and every other rule above still holds. The prompt says "ONE-ROLE EXCEPTION" and
names each privilege it uses, first in the guard's one-line headline. `remove` cannot take these off; to change the
role, `revert` it (it is deleted while nobody holds it) and make it again.

**Who may hold it:** kind `role` gives `#_ toolkit Flow Writer` ONLY to the application user (`app_user`) whose client
id the environment's Write Access list names as its `flowwriter`, checked at plan and again at apply. So the order in
a new environment is: the application user (`appuser`), the `flowwriter` row, the role (`securityrole`), then the
grant (`role`). The list must name exactly ONE flow writer. This rule never refuses taking the role off (the kind's
other rules still hold: your own roles are changed by another admin).

**More limits on it:** the role holds anything but read ONLY on flows (read on any other table is fine). A plan using
the exception is applied on its own line: the guard refuses it inside a batch apply, so its prompt is never shared and
the 900-character cut never reaches it. For every role made here (not only this one), anything but read is refused
when the privilege a table's metadata hands back belongs to a protected table, or when the table is on the toolkit's
app-definition list (forms, views, sitemaps, apps, connectors, custom APIs and the rest; access.js), checked at plan
and again at apply.

```json
{ "contract": "sbrm-dv-job/1", "kind": "securityrole", "env": "fedev", "name": "#_ toolkit Flow Writer", "writes": true,
  "privileges": [ { "table": "workflow", "access": ["read", "write", "append", "appendto"], "depth": "businessunit" },
                  { "table": "solution", "access": ["read"], "depth": "organization" },
                  { "table": "connectionreference", "access": ["read"], "depth": "organization" },
                  { "privilege": "prvFlow", "depth": "organization" },
                  { "privilege": "prvWorkflowExecution", "depth": "organization" } ],
  "source": "claude-session", "reason": "The Flow Writer app turns on and edits flows on App Admin's connections.",
  "intent": { "verb": "securityrole", "name": "#_ toolkit Flow Writer", "privileges": 8, "writes": true } }
```

### Taking privileges off an existing SBRM role (admin, from 1.11.43)

The same kind with `role` and `remove` instead of `name` and `privileges`: e.g. take Create on one table off a role so
its New button disappears for everyone who holds that role.

```json
{ "contract": "sbrm-dv-job/1", "kind": "securityrole", "env": "hgs", "role": "#_ SBRM Normal",
  "remove": [ { "table": "sbrm_waitlistcount", "access": ["create"] } ],
  "source": "claude-session", "reason": "The nightly flow makes these rows; nobody makes one by hand.",
  "intent": { "verb": "securityrole", "role": "#_ SBRM Normal", "action": "remove", "privileges": 1 } }
```

- `role` is one of SBRM's own roles, by its exact name (starts with `#_ `). Never a Microsoft (managed) role, System
  Administrator or System Customizer: those are changed by hand in the admin center.
- `remove`: one entry per table, `access` as above, NO `depth` (a privilege comes off at whatever depth the role holds
  it). The role must give each one now, or the plan is refused. The security and code tables are refused.
- `intent.privileges` counts every access on every table. The new-role keys (`name`, `privileges`, `writes`,
  `description`) are refused in the same job.
- **Read the plan to the person before they approve.** It names who holds the role (enabled people, application users
  by name, teams; disabled accounts are counted apart and are unaffected) and every OTHER role that gives each
  privilege, held or not, with the depth it gives it at: anyone holding one of those keeps it at that depth, because
  privileges add up across roles. An application user that loses a privilege its integration uses stops working.
- Apply reads the holders and the other roles again: any change from what the plan showed (the person approved on
  Claude Code's prompt, which shows the plan) is refused, so make a new plan. Apply also works out each privilege again
  from the table and the role as it is now.
- People already signed in may keep the privilege until they sign out and back in.
- The plan takes about a minute on a widely held role (it reads every role that gives the privilege), and apply reads it
  all again before it writes: run the apply line with a 10-minute timeout (`timeout: 600000`), never the 2-minute
  default, so the run is never cut off between taking one privilege off and the next.
- A privilege shared by several tables (activities share one) is refused; it comes off in the admin center.
- Undo: `revert` gives back exactly what the read-back showed gone, at the depth it was held, only while the role is
  still as that apply left it. Its prompt names who holds the role and the other roles, like the removal's, since giving
  back adds access for every holder. Giving back is not itself undone: take them off again with a new job.
- Notes (table `annotation`) can be named from 1.11.52: Dataverse calls their privileges `prv*Note`.

### Giving privileges to an existing SBRM role (admin, from 1.11.52)

The same kind with `role` and `add`: e.g. give case managers what a guest merge needs (Dylan 12/8/26).

```json
{ "contract": "sbrm-dv-job/1", "kind": "securityrole", "env": "hgs", "role": "#_ SBRM Case Management",
  "add": [ { "table": "sbrm_hmisenrollment", "access": ["read", "write", "append"], "depth": "organization" },
           { "table": "annotation", "access": ["create", "write", "append"], "depth": "businessunit" },
           { "table": "sharepointdocumentlocation", "access": ["write", "append"], "depth": "organization" } ],
  "source": "claude-session", "reason": "Case managers merge duplicate guests themselves.",
  "intent": { "verb": "securityrole", "role": "#_ SBRM Case Management", "action": "add", "privileges": 8, "organization_writes": 4 } }
```

- `role` as for a removal (SBRM's own `#_ ` roles only), and never `#_ toolkit Flow Writer` (that one is made again,
  not added to).
- `add`: one entry per table, `access` as above and one `depth` for the entry. Only privileges the role does NOT hold
  now: a privilege it already gives, at any depth, is refused (changing a depth is not built).
- **The depth rule for an existing role (Dylan 12/8/26):** create, write and append at `organization` only on an
  organization-owned table that takes no narrower depth (the plan checks the table's metadata, and apply checks it
  again); on every other table they go at `businessunit` or narrower. **One named exception (Dylan 12/8/26):**
  write and append on Document Locations (`sharepointdocumentlocation`) may go at `organization`, because that
  user-owned table offers only `user` or `organization` and a guest merge must re-point every guest's rows (a row is a
  pointer to a SharePoint folder, not the files). Only while the table still offers nothing between; create stays
  refused there. Delete, assign and share never wider than `businessunit`. Read and appendto at any depth the table takes. The security and code tables, a table on the
  app-definition list, and a privilege shared by several tables (activities) are refused.
- `intent.privileges` counts every access on every table; `intent.organization_writes` counts the create, write and
  append at `organization` depth, so the sentence told to the person names them.
- **Read the plan to the person before they approve.** It names who gains the privileges: people holding the role
  directly, and for a role held through a team, that team's members by name (disabled accounts counted apart). Each
  table given organization-wide create/write/append gets its own line, and the guard's prompt puts them first.
- Apply works out every privilege again from the table and the role as they are now, and reads who holds the role and
  the team members again: any change from the plan is refused, so make a new plan. The read-back must show the role as
  it was plus exactly the privileges given. People already signed in may need to sign out and back in.
- Undo: `revert` takes off exactly what the add gave (its read-back minus what the role held before), only while the
  role is still as that apply left it. It plans and applies as a removal, so that undo is itself undone by giving them
  back.

## Hiding a built-in button: `kind: "command"` (admin, from 1.11.43)

Hides Microsoft's own Deactivate, Activate or New button for ONE of SBRM's own tables in ONE model-driven app, e.g.
so nobody deactivates a nightly row from the list. A security role cannot do this for Deactivate (it rides on Write).

```json
{ "contract": "sbrm-dv-job/1", "kind": "command", "env": "hgs", "app": "sbrm_Homeless", "table": "sbrm_waitlistcount",
  "hide": ["deactivate"], "where": ["list", "form"], "solution": "SBRMWaitlistCount",
  "source": "claude-session", "reason": "Nightly rows are made by the flow; nobody hides one by hand.",
  "intent": { "verb": "command", "action": "hide", "app": "sbrm_Homeless", "table": "sbrm_waitlistcount", "buttons": 2 } }
```

- `app` is the app's UNIQUE name (`get <env> 'appmodules?$select=name,uniquename'` lists them). `table` is an
  unmanaged `sbrm_` table; Microsoft's tables are changed in the maker portal. `solution` is an existing unmanaged
  solution under the SBRM publisher (never Default) that the new rows go in.
- `hide`: one or more of `deactivate`, `activate`, `new`. `where` (optional): `list` (the main grid), `form`,
  `subgrid`, `associated`; left out = all four. `intent.buttons` = buttons x places.
- **Tell the person before they approve: the button disappears for EVERYONE who uses that app, admins included.**
  A role does not bring it back. Other apps that show the table keep it.
- The plan refuses a button that is not Microsoft's plain, live definition, and a place where rows already override
  it twice or a managed row does. A row an earlier hide left showing is flipped; one already hidden is skipped.
- After the apply the row reads hidden; that proves the ROW. Say to open the app and look. No publish is needed
  (first live use, HGS 11/23/26: the list and form in a fresh page showed no button at once), but a browser that already
  had the list open can keep showing the old bar for a few minutes, even after a hard reload: look again later before
  calling it a failure.
- Undo: `revert` shows the button again (the rows stay), including a row a failed apply made or flipped. A row a hide
  left with fewer rules than the button (it stopped part-way) is named in the undo's prompt. Showing is not itself
  undone: hide it again with a new job.

## Duplicate rules: `kind: "duperule"` (admin, from 11/16/26)

A duplicate-detection rule (Settings > Data management > Duplicate detection rules). Read the rule and its conditions
first (`read_query` on `duplicaterule` joined to `duplicaterulecondition` on `regardingobjectid`).

```json
{ "contract": "sbrm-dv-job/1", "kind": "duperule", "env": "fedev", "mode": "update",
  "rule": { "id": "<duplicaterule guid>", "name": "Contacts with the same first name and last name" },
  "definition": { "conditions": [
    { "attribute": "firstname", "operatorcode": 0, "ignoreblankvalues": true },
    { "attribute": "lastname", "operatorcode": 0, "ignoreblankvalues": true },
    { "attribute": "address1_postalcode", "operatorcode": 1, "operatorparam": 5, "ignoreblankvalues": true } ] },
  "source": "claude-session", "reason": "Match same-name donors only when the ZIP matches too (Fundraise Up go-live).",
  "intent": { "verb": "update", "rule": "Contacts with the same first name and last name", "changed": ["conditions"] } }
```

- `mode`: `update`, `create` (`rule` = `{name, table}` with the table's singular logical name, e.g. `contact`; the
  new rule is published), `off` (unpublish) or `on` (publish). `off` and `on` take no `definition`. A rule is never
  deleted: undo of a create turns it off.
- `definition` (update: only what changes): `name`, `description`, `iscasesensitive`, `excludeinactiverecords`
  (true = inactive records are ignored), `conditions`. **`conditions` is the WHOLE list** and replaces the rule's. A rule
  holds ONE condition per column + match type (Dataverse enforces it): a condition the rule already has on that column
  and match type is changed in place, a new one is added, and the ones left out are removed.
- A condition: `attribute` (one column, same table on both sides), `operatorcode` 0 Exact Match, 1 Same First
  Characters, 2 Same Last Characters (both need `operatorparam`, 1 to 100 characters), 3 Same Date, 4 Same Date and
  Time, 5 / 6 Exact Match (Pick List Label / Value); `ignoreblankvalues` true means a blank never counts as a match.
  The plan checks the column exists and the match type fits its type.
- `intent.changed` (update only): `name`, `description`, `case`, `inactive`, `conditions`; the engine works out the
  same list and refuses on any difference.
- Apply unpublishes the rule (if it is published), changes it, replaces the conditions and publishes it again, then
  reads everything back. Publishing rebuilds the rule's match codes over the whole table (minutes on contacts);
  a publish still running after 10 minutes is reported as "still publishing", and the platform finishes it. While a
  rule is unpublished nobody gets its warning, and in the donor app the Fundraise Up connector does not match on it:
  say so. A failure part-way says the rule is UNPUBLISHED; `revert` puts the before back. **Run the apply in the
  background**: with the publish wait it can take over 10 minutes, longer than a foreground command may run.
  A rule that reads "publishing" is refused at plan and apply; plan again in a few minutes.
- Refused: a managed rule, a rule matching one table against another, a name another rule has, and no change.
- Dataverse keeps no version on a duplicate rule or its conditions (measured 11/16/26), so the engine reads the rule and
  its condition rows before the approval and again after it, and refuses if anything moved in between.
- Undo: `revert` puts back the logged before (conditions, settings, on or off), only while the rule still reads what
  the apply left.

## What the plan prints first

`Before you approve:` lines, when there are any: **Large change** (over 50 rows, pairs or objects),
**Can't be fully undone** (merges, deletes, a live flow's steps, turning a flow On, a setting a live flow reads), **Lasting** (a new
table, column, view, form or flow stays until an admin deletes it), **Not tried in Donor App Dev first**
(a change to something live in the Donor App without `proven_in`). Mention each in a few words before
the apply; Claude Code's prompt shows them again. If the change grows between plan and apply, apply refuses.

Inside an open Donor App Dev window (`window open`, a toolkit admin's one Yes, 2 hours, 1.11.61) an apply to Donor App Dev runs without a
prompt only when the plan prints none of those lines except **Lasting**, takes no admin access, and the whole apply line stays within the
large-change limit. Kinds: `rows` (create, update), `component` (create, update, a flow Off; never a flow that is on, except to turn it
off) and `schema` without an admin step. Any other plan asks, and one that asks makes its whole line ask. The Write Log's approval then
reads `window W-...` instead of `prompt`.
