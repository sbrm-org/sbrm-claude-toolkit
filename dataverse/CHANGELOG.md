# Dataverse write path: changelog

One line per release from 1.11.5. Earlier releases are described in their pull requests and squash commits
(`git log -- dataverse hooks`).

- **1.11.65** (staged 2026-12-31: the Teams tabs tool leaves archived channels alone, asked for by Dylan 12/31/26)
  - `teams`, `channels` and `tabs` mark an archived team or channel, and every change in one is refused before anything is sent.
    Teams' own refusal is a bare 403 that reads like missing rights; it had us ask someone to fix a tab in a channel archived since 2023.
  - The skill tells Claude not to raise old tabs in archived channels. Nothing under `dataverse/` changes but this file.
- **1.11.64** (staged 2026-12-31: the Teams tabs tool, outside the Dataverse path; nothing under `dataverse/` changes but this file)
  - **New: `teams-tabs/` and the `teams-tabs` skill.** Lists, adds, renames and removes Teams channel tabs, and installs or updates
    the app a tab needs, through Microsoft Graph as the signed-in person. Only people Dylan has assigned can sign in.
  - **A second PreToolUse hook**, `teams-tabs/ask.sh`, beside the Dataverse guard: a command that would change a tab is answered with
    Claude Code's "ask"; everything else passes in silence. The guard's own entry is unchanged.
- **1.11.63** (staged 2026-12-29: one exception for the flow writer in the Default environment, Dylan's yes 12/29/26)
  - **This loosens a check, in one place.** Outside a dev copy the flow writer may hold only SBRM's own roles, held directly or
    through a team. In Default every user is put in one built-in team that holds three Microsoft roles (Project Common, Project
    User, Roadmap User), so the check always refused. Those three are now accepted there: by id, only as Microsoft's own roles,
    only through that one team (`envs.json` `flow_writer_team_roles`). Measured 12/29: they give no reach over other people's flows.
  - Still refused, there and everywhere: one of them held directly or through another team, any other role, System
    Administrator, System Customizer, and an app user that holds none of SBRM's own roles. The other apps are unchanged.
- **1.11.62** (staged 2026-12-29: the Default environment, asked for by Dylan 12/29/26)
  - **The Default environment is the sixth app** (`default`, #6j4Wm9hr444Cj6hr): flows that belong to no one app live there, and
    the toolkit could not reach them. Same rules as every live app: the access list, the plan, the prompt, the Write Log.
    Its event numbers start with E, known to the engine, the approval ticket and the guard. Dylan is its only admin at first.
  - **Nothing new for staff**: it is not in `.mcp.json` (`get default ...` reads it), and it is marked `opt_in`: a health check, an
    undo that names no app, the review and the event queue leave it alone on a computer that does not use it, and say so where
    it matters. A computer uses it once `apps` lists it or an apply is logged for it there. Found by blind review: without this
    an undo or a health check could sign in there, and a blocked call naming it would have sat unsent and failed every later check.
  - Its three toolkit tables were brought in by hand from the Sober Living app's (the toolkit cannot write to an app that has no
    access list yet), and checked column by column against them.
- **1.11.61** (staged 2026-12-28: the weekly pool, and the Donor App Dev window, the one thing here that loosens the guard)
  - **An update of a flow that is on lands when the platform's own trigger registration got in its way** (D-3770, D-3774, pool
    #L3Rj9WQwwHVW3G5v): on 12/21, 10 of 25 definition updates of flows with a Dataverse trigger came back PARTLY WRITTEN. Power
    Automate had registered the flow's own trigger again during the save, which moved the version, and then refused our
    version check. When two fresh reads 10 seconds apart show that registration is ALL that moved (same name, definition, state
    and owner; same trigger table, filters, event, scope and run-as), the same change is sent ONCE more without the version
    check and read back, with a note on the row. A designer save, one still in progress included, a rename, a turn-off, a new
    owner, another trigger or a read that fails still refuses. What a refused flow update says, and what the log
    keeps as the state after it, now come from a fresh read (name, definition, on or off, owner); not read = not known.
  - **An event or Write Log row holding a character Dataverse refuses now lands** (pool #6j9Rj7hJVr5JgFrr): a control character
    from a program's own output made Dataverse refuse the whole row, on every retry. Such characters (all controls but tab
    and line breaks, half an emoji, U+FFFE/FFFF) are taken out of the toolkit's own two tables' text at the send
    (`lib/sendable.js`). Never out of a person's data, and undo
    still reads the logged values whole. Text a person typed can no longer be read as the log's own JSON block. An event set aside whose one retry was spent on that gets one more.
  - **Undoing a merge whose moved record pointed at the duplicate through two columns** (pool #LxWG4QHcpGW9cVXc) puts both back:
    the record is read again before the second move (it went out on a stale version and was refused). A column moved by
    someone since, or a record that cannot be read again, is left alone, and when the first move is refused the second
    is not made.
  - **A flow that uses one step name twice is refused at plan**, naming every place (pool #LphwwVvwHMxgxvc8): one of the two was
    missing from the change summary and from the length check.
  - **A request that ends with no answer is read again, never called failed and never sent twice** (pool #LXjJP5jhV6qFjFfH,
    #LmH2RmgChJ5mcR34): a dropped connection is treated like a timeout everywhere a change is sent (records, flows, tables and
    columns, settings, merges). The outcome says it landed, that it may still land, or that it is not known. A merge or an undo
    step is looked for every 10 seconds for 2 minutes; a merge that landed that way can be undone. After three such requests in one change the rest are not sent. The kept
    record is read again right before each merge, so an edit made meanwhile stops it.
  - **A new record its maker may create but not read is reported as made** (pool #LpQ8gjRcgQQf36wj), with its id, not as
    failed. A Write Log row is sent without asking for a copy back.
  - **One key written twice in the same place is refused** (pool #LgcJqM9G9wwvf4qr), in a job file and in a flow definition given
    as text: the first of the two used to vanish without a word.
  - **The weekly review counts computers, not network names** (pool #L2jg9f3Q96QRFmW8): a Mac takes a new name on each network,
    and each read as another machine. A check-in now carries a random id for the computer.
  - **A problem with the tool is reported by Claude, without asking the person** (#6j55jww323HCJFfJ, ruled 12/28/26): no question, no
    stop, and the report is labelled as Claude's. A change the person asked for that did not land is still said plainly.
  - **The Donor App Dev window** (#6j25g28HpRPH9Xqr, ruled 12/28/26): a toolkit admin says Yes once (`window open`) and ordinary changes to
    Donor App Dev run without a prompt each for 2 hours on that computer. Records, views, forms, flows that are off, tables, columns and
    choices. Deletes, merges, roles, a record's owner, settings, menus, code, shared choices, making a column required or longer, a flow's
    owner or connections, turning a flow on or editing a live one, large changes and every live app still ask, each time. The guard
    decides from the signed plan; the engine judges the same line again with the person's access read live, and once more on
    what the change is just before it is written (a flow turned on since the plan is not edited). The Write Log names the window as
    the approval. `window close` ends it.
  - **Someone else's unpublished edits are named in two more cases**: a view or form change now names pending table and column labels
    it would publish, and a table change names a pending rename or description of a form or view. A record job on button rules
    (`appactionrules`) is refused, as one on buttons is.
  - **Guard, tightening** (pool #LcVWq9f5Qcqcrrp5): record data fed to a program that would run it is caught when the
    program's options sit in a variable, and a folder set by a command that may not run is judged with both values.

- **1.11.60** (2026-12-23): no change to the write path. `sbrmapps-operator`, `documenso` and the README name Dylan Gross instead of Tim
  Molloy as the person to ask; the packaged `documenso.zip` is made again from the current skill.
- **1.11.59** (2026-12-23): no change to the write path. The skills `sbrmapps-platform` and `decision-gate` name Dylan Gross instead of
  Tim Molloy as the person to ask.
- **1.11.58** (staged 2026-12-21: tightenings only, the first half of the Key Vault card #6hhgrG96Mm4PpFRJ; no guard change)
  - **A setting that keeps a secret as plain text is never read here.** A setting that is not of type Secret, whose name or
    display name marks a credential (secret, password, API key, token, ...), is refused by its name before its default or
    value is read, at plan and again at apply. Before, a plan read it and its "no current value" refusal printed the start of
    the default, which is recorded as an event. Across all five apps the only settings that match are real secrets.
  - **An ordinary `get` or `query` does not save or print a plain-text secret.** A flow definition that holds one is replaced by a note
    naming where (never what); a clean flow is saved as read. A plain secret setting's default or value is not shown, nor one
    whose setting cannot be told (the names are looked up, never the value); a Secret setting's value is a Key Vault
    reference and is shown. The output names what was left out. The check reads column names, so `get` refuses the reads
    that would rename one: `RetrieveEnvironmentVariableValue` and `RetrieveEnvironmentVariableSecretValue`, a single column
    read by path, also through a navigation (`workflows(<id>)/clientdata`, `.../defaultvalue`, `.../value`: use `$select`),
    and `$apply`, `$compute` or `fetchXml` on or reaching flows or app settings, or asking for every column
    (`all-attributes`), character references decoded (use `$select` and `$filter`; a mention only inside a filter value
    is refused too). A flow definition under any other key (an alias) is still judged by its content. An intent that
    disagrees with a setting job no longer echoes either value, and a setting renamed like a secret during the approval
    is not read back. Residual: a secret copied into some
    other text column is not recognised (none is known).
  - **Error text keeps only the CLI's own log lines** (each cut at a quote or brace) and says whether it timed out; the
    rest of a non-JSON answer is never echoed (error text is recorded as an event).
  - **A setting change's read-back logs the value written, never a value read live**: a read-back that differs says so
    without showing either (and such a change is not undone automatically: read it, then set it with a new job); a write
    that timed out is read again and logged "written" only when it holds the value written; an intent that disagrees with
    the job no longer echoes the values (any setting).
  - **What this is and is not:** it keeps an ordinary read or write from saving, printing or logging a plain-text secret,
    and fails closed where it cannot tell (an answer nested too deeply is not saved; an undecodable `fetchXml` is
    refused). It is not a boundary: the Dataverse read tools and the maker portal show the same values to the same
    person. The boundary is moving the secrets into Key Vault (Release 2).
  - **New read: `secrets-scan <app>`** lists, by name only, every flow holding a plain-text secret, every plain secret
    setting and every flow that reads one at run time. Exit 0 when clean. The done-test for the Key Vault move.

- **1.11.57** (2026-12-21: a guard LOOSENING, its own release; cards #6j9RmqMqXvjcM6fr and #L58Jxcprqv2Vh63f)
  - **Reading the engine's read output** (F-1512): the output of `get`, `query` or `image` fed to a plain reader (grep, head,
    tail, cut, sort, uniq, wc, tr, jq, cat, less, more, column) is allowed. Under `xargs` only cat, head, tail, wc and grep, and
    only when the engine ran without `--print`. `show`, a verb the guard cannot read and every delete still block.
  - **Loops over plain words** (D-3174, F-1415): `for NAME in w1 w2 ...` is judged once per word, so a target built from the
    variable is a known place, judged as if typed out. Not expanded (decides as before): globs, variables, command output,
    braces, more than 32 words or 64 checks a line, a folder change, `read`/`eval`/`source`/`printf -v`, `break`/`continue`,
    an assignment that may not run, and any state carried from one pass to the next.
  - **`NAME+=value` is unknown** everywhere (it was read as `NAME=value`): a small tightening outside loops too.
  - **`$LOCALAPPDATA` and `$APPDATA` in a Bash line** resolve from the hook's environment (R-1495); a value set on the line wins,
    and the store and the plugin reached through them still block.
  - Ported 12/21 onto 1.11.56 by a three-way merge (base = staging's guard when the copy was taken 12/14). 1.11.55 already
    carried the `cond`/`frames` marks; this release adds the loop keyword, `+=` and the read-verb allowlist, which reads the
    engine path with its variables filled in.
  - Port review (Codex, 2 rounds, 12/21) found lines the port let through; fixed with tests: a loop after `&&` / `||` over a
    name the line had already set is not expanded (a skipped loop leaves the earlier value); `eval` and `source` also make
    `$LOCALAPPDATA` and `$APPDATA` unknown; `export P+=...` and a quoted `export "NAME=..."` make the name unknown. Three
    allows already in 1.11.56 (a variable holding `--print` or a shell option; a conditional assignment over `$HOME`) went
    to the fix pool, card #LcVWq9f5Qcqcrrp5.

- **1.11.56** (2026-12-21: the pooled fixes, staged 2026-12-16; no guard change)
  - **Two duplicates merged into one record can be undone together** (pool #L7vQmRwq7j8qppx8). Each merge's filled fields were
    compared with the live record, so the later merge made the earlier one look edited and its old values were left out. The
    newest merge is now undone first, and the earlier one is compared with what that undo leaves. Before the second restore of
    one record it is read again: a field edited in between, or a record that cannot be read, stops that restore and says so. A field
    a person changed is left alone by both, even when they put back exactly what the first merge had written. A later merge
    that cannot be undone because its log entry is damaged still protects the fields it may have written (all of them, when
    the entry lost the list).
  - **A flow expression over 8,192 characters is refused at plan** (pool #LQ95fJj8vxJm37Wv, F-1854). Power Automate refused it
    only after the approval. The refusal names the step, the place and the length. Known limit: a long text holding several
    shorter expressions is not refused, since Microsoft documents the limit per expression.
  - **A lookup moved between an account and a person can be undone** (pool #L3xCvHWGjfRJfFh3). The undo looked for the old record
    only on the side the change wrote; it now looks on the other side, only when the first says it does not exist. On a
    closed-year gift that side must be on the donor list too. This ends 1.11.55's known limit.
  - **Four small gaps** (pool #LXP7ffX3mfc69gvv): a damaged merge entry naming one moved record twice is refused; a group labelled
    like a JavaScript built-in no longer crashes the undo summary; an empty answer after deleting a role reads "not known",
    not "still there"; the count line says how many rows landed only part-way.
  - **Skill wording on job files** (pool #6j9XjgqGjgRvw3XJ, Dylan 12/21): the skill said the guard blocks any shell line that
    writes into the jobs folder; it does not (only the plans folder is protected). It now says the file-writing tool is preferred.

- **1.11.55** (2026-12-16: the pooled fixes, two guard tightenings and the closed-year donor exception)
  - **A closed-year gift or soft credit may have its donor changed** (Dylan 12/16/26; asked by Daian on TRN-00293188). Who a
    gift is credited to moves no money. The donor must be the ONLY thing in the row, one lookup listed in envs.json's new
    `closed_year_donor` (donorapp + fedev), and never blank; anything else is still refused. The plan says it is only for
    fixing a mistake, and to check the 990 donor lists first when it is the main donor and not a soft credit. Apply honours
    it only from the signed plan, so a plan made before this release gets no exception. Same rule in `Donor App
    Reference\audited_fy.py` (`donor_fix`). Known limit, there before: the automatic undo refuses a donor moved from an
    account to a person (or back); the reverse donor-only job does it.
  - **An undo with no app named says which app it could not read** (pool #LfP397x6xXm9g2q9). A network or sign-in error was
    swallowed, so it said no applied entry exists "in any environment's log". An entry in another app still wins; with
    none, the refusal names each unread app, its error, and the command that names the app. Recorded as routine
    (`undo_app_unread`): most people cannot read all five apps.
  - **A merge too large for one log row can be undone** (pool #Ljg7PvQG57wp5cCF). The trimmed entry dropped the filled fields
    and their old values, and planning its undo crashed. They are kept now; an entry already trimmed (or damaged) is
    refused in plain words naming the local log that holds the full one.
  - **A change that went through is never called "failed" or "did not land"** (same card): an app setting whose read-back
    threw; the undo of a setting, an app part and a duplicate rule; a new security role whose privileges were not given
    ("part-way: the role was made, but ..."); a create answered without its new id; a role deletion that could not be
    read back is "not known", not "still there". None of these can be undone that could not be before.
  - Same card: a duplicate rule still publishing is "written" with a note, so the result, the log text and the log row
    count it the same, and an app change prints its note; a role undo refused as a whole names the rows it had left out
    too; `resolve` stopped on a number already closed as an item no longer also says it "was not changed".
  - **The merge-undo prompt lists only what will run** (pool #LRF2H7gr6CF7pPqF part 2). It was built from the plan, so a gift
    moved or a record edited since showed as undone and, below, as left out.
  - **A merge undo reads the duplicate again just before moving anything onto it** (pool #Lq8M29X4vvvgM79c), for every pair:
    one made inactive or merged elsewhere in between, or that cannot be read, gets nothing, and each step says so. The
    seconds between that read and the writes remain.
  - **The second try after a moved version stamp is held to the approved year lock** (pool #LX64QCfjVW4RpMXp). It read the lock
    on its own; a changed or unreadable one now leaves that record unwritten and stops the rows after it.
  - **A plan whose "already applied" marker cannot be looked up is refused** (pool #LJFGChxhxWxWgg98); it counted as no marker, so
    a plan whose file was never removed could run twice.
  - **Role changes read every page** (pool #L2hGxHxQr4g3MxW2): users by email and by Entra app, role copies, direct roles, teams,
    team roles and administrators took only the first page (5,000 rows; none of SBRM's lists comes near).
  - **Guard: engine output is never run as a program** (pool #6j9XCM62qMx5QWRr). With `--print` it is record data, so text typed into
    Dataverse could reach a shell. Blocked: a bare shell or interpreter, `-`, `-s`, `iex`, awk's `system()` and pipes, sed's
    `e`. A program with its own code (`python3 x.py`, `python3 -c`, `-m json.tool`, a heredoc, plain sed and awk) still reads
    it as data. An engine run through a variable path (`node "$E" ...`) is now seen by this rule; the older
    pipe rule sees it only for a removal, a shell, or `xargs` fed `--print` output. A saved read's path handed to a reader
    (`... | grep sbrm-reads | xargs -I{} python -c ...`) still runs.
  - **Guard: a name set another way is no longer judged at its old value** (pool #6j9Xf6x6cP6Wr56r). `printf -v`, `mapfile`,
    `readarray`, `getopts` and `let` make their name unknown; `eval`, `source` and `iex` make every name unknown. An
    assignment that may not run (after `&&` or `||`, inside `if`, `while`, `case`) cannot hide an earlier value that names the
    store or the plugin. Still taken as run: a `break` before it, and a `for` over an empty list. Checked on real calls:
    none of the recorded allowed ones is newly stopped, and over 14 days of transcripts (`guard_review/compare_guards.js`,
    23,496 different calls) this guard and 1.11.54's answer every one the same.
  - **Guard: code that starts a shell holding code of its own gets an answer** (found by that comparison, in every release
    so far). `subprocess.run(['powershell', '-Command', ...])` inside `python -c` sent the reader round the same call for
    ever: Claude Code waited out the hook, then blocked the command. Nothing got past the guard; ordinary work stalled (a
    read on 12/3/26 stood for 10 minutes). What the inner shell runs is judged as before.
  - Fixed in this release's own C1 review (`reviews/2026-12-15_toolkit_1_11_55`, round 1): a merge entry damaged INSIDE its
    parts (a moved-records group without its ids, an empty row) is refused, never a crash (F1), and so is one that lost the
    old value of a field, which the undo would have cleared (F2); a new app part (F3), duplicate rule (F4), security role
    (F5) or hidden button (found with them) that Dataverse answered without its id is "read-back failed", never "failed",
    and its undo says it went through; an undo lookup that finds a refused log row still names the apps it could not read
    (F8). Guard: sed's `e` is found after any address and in any way a script is given (F6); `read`, `mapfile` and
    `readarray` with no name, `read -aNAME` and `getopts`' OPTARG make the name Bash fills unknown (F7); an awk comment is
    not read as code, and a division is not read as a pattern (F9).
  - Round 2 of the same review (`reviews/2026-12-15_toolkit_1_11_55_r2`): a hidden button whose row is found only on the
    second look is "read-back failed" too (F1); a merge entry without its description stamp is refused, since every merge
    writes one (F5); a security role looked up by its name is looked for on every page (F6); the guard knows the options of
    node, perl, ruby, a shell and PowerShell that take a separate value, so `node --input-type module` fed from a pipe is
    seen to run it, and `python3 -I x.py` is still a script (F7).
  - Round 3 (`..._r3`): the engine is still seen as the pipe's source behind a node option with its own value (F1); gawk reads
    every `-e` and `--source` (F2); a slash inside `[...]` is text to sed, so `sed 's/[/]/x/e'` blocks and
    `sed 's/[/]/hello/g'` runs (F3); a merge entry whose list of moved records is empty is refused (F5); the roles that also
    give a privilege are read on every page (F6); `let ++P` and a second name in one `let` word make those names unknown (F7).
  - Round 4 (`..._r4`): the donor exception holds at apply only when the approved plan showed its 990 reminder, so a year
    declared closed after the plan needs a new one (F1); a merge entry with fewer moved records than it says it moved is
    refused (F2); a new role Dataverse refused because someone else had just made it is "failed", and theirs is never
    taken for ours (F3); a gift with no book date is refused, not a crash (F4); `perl -W x.pl`, `perl -X x.pl` and
    `ruby -W x.rb` are scripts to the guard (F5).
  - Round 5 (`..._r5`): a record read back at apply without its book date is refused, never let through an exception (F1). Not in
    this release (pooled): a merge entry damaged so one moved id stands twice (F2) or a group is named like a JavaScript
    built-in (F5); an empty answer after deleting a role reads "still there" (F3); the log's count line calls a part-way role
    "not written", though its row says it was made (F4).
    Also not in it: undoing two duplicates merged into one record leaves the stamps in its description (F4, there before;
    pooled).
- **1.11.54** (2026-12-15: the pooled fixes, staged 2026-12-14)
  - The 1.11.53 review's round-4 gaps and the 12/14 event-table review's P1 to P6. Fixed in this release's own C1 review
    (`reviews/2026-12-15_toolkit_1_11_54`, round 1): the merge undo took only merges logged "written" and left the rest
    out without a word: one that went through but was not read back as planned is undone when the duplicate reads merged
    into that kept record now, and any other is named with the reason (F3); the merge and app result lines say how many
    "went through but could not be verified", as the rows line did (F2); a removal or restore read the team members twice
    before the prompt and compared only the first read with the plan, so it now reads once (F1); a `resolve` stopped on a
    health check's earlier run names that run and the ones not reached, never the item just closed (F5); an unpublish
    sent but never seen to land says the rule "may be" UNPUBLISHED (F6); a JSON array or a joined payload that is not an
    object is damaged, not "another plan" (F7); a health check recorded as "drift" that also lists set-aside events
    counts for the check-ins warning (F9). Round 2: a merge undo leaves alone a duplicate since merged into another
    record, at plan and at apply (reactivating it would undo the newer merge); `resolve` stops when a health check's
    earlier run does not read back closed, and lists the ones found already closed; the undo of an application user or
    role change that went through unread no longer says it "did not land", and a role undo that is
    planned names the rows it leaves out; a split entry refused for its numbering or a mismatched part names the local log.
    Round 3 found older gaps only, pooled for the next release, except the two below.
    Round 4 found two gaps in those two fixes, closed test-first; round 5 found nothing that writes wrongly, and its five
    narrow points are pooled.
  - **One plan cannot run twice at the same moment** (review r2 F7, ruled in by Dylan 12/15). The spent marker is written
    after the writes, so a second approved apply started while the first was running could create the records twice.
    The in-flight marker is now an exclusive claim taken before the plan is loaded to apply (`already_running`); if it
    cannot be made, nothing is written. A plan whose apply was cut off is never applied again: the refusal says to read
    what it changed and plan again. Five cases in `cli.test.js`.
  - **A merge undo stops for a pair whose duplicate was not put back** (r3 F1, same ruling). The gifts and the kept
    record's fields were still written after a refused reactivation, onto a record still inactive and merged. They are
    now "not attempted" unless the duplicate reads back active (or was
    active at plan and still is); other pairs go on. Three cases in `merge.test.js`.
  - **An undo from a damaged Write Log entry says the entry is damaged** (1.11.53 review r4, pool `#6j9W5qMqqcG9QQ9r`).
    An entry with no readable JSON block, bad JSON, or a split payload that does not join read as "no entry for this
    plan"; `revert.findEntry` now refuses it as damaged and points at the writer's local log. Case in `cli.test.js`.
  - **`resolve` that fails part-way says what it closed** (r4, pool `#6j9W5pqQ2h2VmF2r`). Any error once updates began
    printed "Nothing was written". The batch now stops with "Closed before the failure", "<n> may have closed: its update
    was sent, but ...", "Not attempted" and "Skipped (already closed)", printed as STOPPED (a `Refusal` takes a `written`
    line). Two cases in `commands.test.js`.
  - **A role's holders, its copies and its teams' members are read whole** (r4, pool `#6j9W5mRGM2wrHfxr`). Those reads
    took the first page only, so the after-the-Yes re-check of a removal or restore could miss a change on page 2. They
    follow `@odata.nextLink` now (200-page runaway guard). Case in `securityrole_remove.test.js`.
  - **A removal's or restore's plan carries the holding teams' members** (pool `#6j9Rc7wgQhx4qFqr`). Only an add's plan
    did, so a person added to a holding team between plan and apply was never compared. Plan and apply now compare them
    for every action (refused as `snapshot_moved` before the prompt); a plan from 1.11.53 or earlier, without members,
    is refused as `stale_plan`. The prompt and severity are unchanged. Case in `securityrole_remove.test.js`.
  - **The fiscal-year lock is read again before each later row of a rows apply** (r4, pool `#6j9W5p6r3HXQj2RJ`). It was
    read once after the Yes, so a lock declared mid-loop let the later rows land in the newly closed year. A changed or
    unreadable lock now stops the rest, each logged "not attempted: the fiscal-year lock ...". Case in
    `closedyear_engine.test.js` (declared and unreadable).
  - **A plan whose file could not be removed is never applied twice** (r2 F2, pool `#6j9VrPHr55mpfJrJ`). The 1.11.53
    warning only named the file; a rows CREATE applied again wrote its records twice. Spending a plan now writes a
    marker (`<store>/spent/<id>`, kept two days) before the removal, and `loadPlan` refuses a marked plan whose file is
    still there. Two cases in `plan_file_removal.test.js`.
  - **Text longer than its column is refused at plan** (pool `#6j9Rj59j4qjcjgwr`; D-3039 wrote 1 of 2, S-1202 6 of 7).
    `planJob` reads each written text column's MaxLength (`meta.textLimits`, the String/Memo metadata casts, only when
    the job writes text) and refuses that row: "<column> is N characters long; the column holds at most M". Checked
    live read-only 12/14 (donorapp contact: city 80, description 2,000). Two cases in `resolve.test.js`.
  - **A write that landed is not logged as not written** (pool `#6j9Rj4C4HjCPM3GJ`; D-3283, S-1203). A merge (and a
    merge undo step) whose read-back threw after the call was answered was logged "failed"; it is now "read-back failed:
    the ... went through but could not be read back", counted as went-through-unverified. A rows read-back that
    disagrees is re-read once, strong, 15 s later (an app flow can still be working on the record); clean then =
    written, with a note. At most three such waits per apply (past them a mismatch stands as read), so a job where
    something rewrites every row cannot stall with nothing logged. Never a second write. Cases in `apply.test.js` (4)
    and `merge.test.js` (2).
  - **A parked event gets one more try** (pool `#6j9Rj7hJVr5JgFrr`; D-2402, D-3152). An event set aside after three
    failures was never sent again, and the health check said "tell Dylan". `events.flush` now tries each parked event of
    that app once more, a day after it was set aside, IN PLACE: after the queue, and only in a flush that sent something
    (so an outage does not spend the retry). Sent = removed; failed = stays parked, marked retried. Never moved back into
    the queue, where several still failing would read as an outage and hold every later check-in again (caught in the
    12/14 advisor review before release). A `.meta` sidecar holds when, whether retried and the last error (older files
    use their own time). The health line names up to ten (kind, date, retry state), a count of the rest, and up to three distinct last errors. Cases in
    `events_flush.test.js` (6) and `health.test.js` (2, one a source check of the CLI wiring).
  - **The review's Toolkit block stops two false alarms** (pool `#6j9Rj8qJ4Gg9Hrwr`). "Check-ins not arriving" fired for a
    machine that simply stayed current (a check-in is sent only when its state changes); it now needs a release out
    after the last check-in with the person active since, or a health check of theirs listing events set aside. The
    NOT UPDATED line no longer says "ask them to update by hand" (ruled 10/19/26: never nudge staff). `review.test.js`.
  - **The same landed-but-logged-failed fix in five more kinds** (pool `#6j9WcPGC4QJ4w96r`, found while fixing merge):
    application users, roles, command-bar hides and shows, duplicate rules and security roles (new, add, take off, give
    back, delete) logged "failed" when the write was answered and only its read-back threw. Each now says "read-back
    failed: the write went through but could not be read back ... Read it before doing anything else" (counted as went
    through, unverified). Duplicate rules: a read that throws in the publish wait or a turn-off's wait, or in the final
    read, is the read-back's (it used to read "failed" or "read-back mismatch"), and a rule whose publish was sent, or a
    turn-off, is never called UNPUBLISHED; an update whose unpublish wait could not be read still stops as "failed" and
    now warns the rule may be unpublished. A security-role removal that failed part-way still says how far it got. The
    role and command undo planners accept such a row when its second read came back (they skipped it). Older tests in
    `role_command_r1.test.js` that pinned "failed" for this case now expect the new wording. `test/reads_fail_after.js`
    (shared helper); cases in `appuser`, `role` (2), `command`, `duperule`, `securityrole`, `securityrole_add` and
    `securityrole_remove` tests.
  - **The skill says never to use the newest version folder on disk** (pool `#6j9RmH9c4WVR4fjr`). Measured 12/14: 6 of
    Daian's 7 "another toolkit version folder's engine" blocks (11/9 to 12/11) came from a session started before an
    update and never reloaded, whose Claude built the line on the NEWEST folder on disk rather than its skill's base
    directory; the seventh carried an older folder's path. `plan` already prints the exact apply line from the engine
    that made it, so the fix is the skill's "The engine" section: why the newest folder is refused, plan with the base
    directory's engine, apply with the line plan printed, never a path from notes. Text only; the next event-table
    reviews show whether the block stops.
  - **A read connection no longer says "nobody is signed in" on a misread** (pool `#6j9Rj68Jxw27X5cr`; R-1258, H-1277,
    D-2216, D-2231, H-1362, F-1521, D-2451, H-1405, H-1468, H-1469, H-1470, H-1496, H-1511, H-1515). The staff Macs
    logged 14 of these while signed in (each followed within 2 minutes by a signed-in check-in from the same machine):
    the launcher read ANY sign-in list answer without a profile row (an empty or error answer from one of five CLIs
    started together) as nobody signed in. Five at once did not reproduce on Windows (0 of 20 runs, 12/14), so
    `mcp/launch.js` `checkSignIn` tries the list up to three times, 2 s apart, says "nobody is signed in" only when the
    CLI itself said "No authentication profiles", and otherwise reports "could not read this machine's Dataverse
    sign-in list (it said: <its first line>)", so the next event names the real cause. A spawn error (the 11/30
    ETIMEDOUT burst) is not retried: each try can take its 30 s timeout. A retry that WORKED leaves a trace too (advisor
    12/14: otherwise a misread the retry hid could never be named): `recordRetry` files one quiet event per app per
    machine per day, reason `mcp_retried` (routine in the code table, counted in the review, never an open item),
    "The <app> read connection read the sign-in list on a second try; the first said: <its first line>".
    `mcp_launch.test.js` (3); `repro_auth_list_burst.js` (dev folder) is the repro.
  - Mutation pass `mutate_1_11_54_pool.js`: 109 mutants, all killed; it now exports its mutants, and `node
    check_unmutated.js mutate_1_11_54_pool.js` reads 109 clean (survivors on earlier runs closed with tests: a JSON
    entry that is not an object, the printed STOPPED line, a release with no activity after it, another app's parked
    event in a flush that sends, a duplicate rule whose publish was sent but did not take, which must still say
    UNPUBLISHED). Suite 1,478 / 1,477 pass / 1 skip; guard 265.
- **1.11.53** (2026-12-14: the pooled fixes, staged 2026-12-12)
  - **A plan file that cannot be removed after a write no longer hides the write** (1.11.51 C1 review F1, pool
    `#6j7vQgw2p7j4VHJr`). Every apply path removed its plan file with `fs.rmSync(file, { force: true })` after the
    write and outside its try/catch; `force` silences only a missing file, so a locked or read-only plans folder
    (EACCES, EPERM, EBUSY) threw after a completed write: no Write Log row, and the CLI said "Nothing was written". All
    25 removals in the ten apply modules now go through `store.spendPlanFile`, which never throws: the 16 after a
    write hand back a note (`plan_left`), and the rows, merge and app report paths print it as a WARNING naming the file
    to delete by hand and not to apply again. The warning says only that this apply has already run (its result is
    printed above it): it never claims the change was written or logged, since a row may have failed or its Write Log
    row parked (release review F2). The 9 on refusal paths (before any write) only call it. The rows path
    takes `deps.fs`, so a test can force the failure. `test/plan_file_removal.test.js` (7); mutation pass 15 mutants.
  - **A role removal's "also given by other roles" read is fast enough to use** (pool `#6j86r2GV4MwFjMHJ`). It read
    every role copy and its holders once per privilege, one CLI call each: the undo of the 14-privilege Case Management
    add (12/8/26) ran past 10 minutes. Now one memo per plan (and per apply-time re-read) reads each role and each
    root's holders once, and a prefetch reads every privilege's rows, the role rows they name and every root's copies
    in one read per 20 ids (`a or b`). A batched answer that pages falls back to one read per privilege. Measured live
    in HGS 12/12/26 on that undo: over 600 s before, 111 s with the memo, 59 s with the prefetch (106 GETs down to 60),
    and the plan's "still given by other roles" block reads byte for byte as before. The per-root holder reads (36 of
    the 60) are the next lever. Tests in `securityrole_remove.test.js` count the fake's calls; mutation pass 12 mutants.
  - **A rows apply writes the record whose app and server were checked** (pool `#6j3P6hpjQpwcCRCr`, the 1.11.39 F1
    sibling). The dispatcher read the plan file and checked its app and server against the toolkit's list, then the
    rows apply read the file again and wrote that copy, whose server was never checked. Now the rows apply takes the
    dispatcher's record (`loaded`), one read. New case in `dispatch_single_read.test.js` (the list moves the server
    after the plan; before the fix the signed original was written to the old server); mutation pass 3 mutants.
  - **Taking privileges off a role, or giving them back, checks everything again after the Yes** (pool
    `#6j86qx78rRx5P9QJ`, the add's 1.11.52 review F1 fix carried over). It re-read only the role's privileges, so a
    person or team member added while the prompt waited lost (or kept) access nobody approved seeing. Now, after the
    Yes: who holds the role, each holding team's members by account (read just before the prompt and compared), the
    role's business unit and, for a removal, each privilege against the table's live metadata; any change refuses as
    `snapshot_moved` with nothing written. The business unit is also checked against the plan before the prompt, and a
    removal plan must carry one, as an add's and a restore's do (a plan without it no longer skips the check; release
    review F6). Not
    re-read: the other roles giving each privilege (the slow read; it does not change what is written). ⚠ What this
    covers in practice: from the command line the person's Yes is Claude Code's prompt, given BEFORE the engine starts
    (the engine only spends the guard's ticket), so "after the Yes" is moments after the first read; the window that
    matters is plan to apply. There, holders and the business unit are compared with the plan, but a team's members are
    not, because a removal's plan and prompt name the teams, not their members (the add's plan carries them). Carrying
    members in a removal plan is a plan-shape change left for a later release. 4 tests in
    `securityrole_remove.test.js`; mutation pass 9 mutants.
  - **A role removal's prompt names the other roles per privilege when they differ** (pool `#6j4f9FMR4fFQG6fJ`). The
    "Ends access" (and an undo's "Gives access") line listed every other role giving ANY of the privileges as one
    list, so a role giving only one of two read as if its holders kept both (live HGS 11/23). Now privileges with the
    same other roles share a clause ("create on a and read on b: also given by X; write on c: no other role gives
    it"), and one list stays when they all match. The part keeps to 420 characters (three roles a clause, then one,
    then as many clauses as fit and "the other roles for N more privileges: see the plan's details"); the single list
    keeps to it too (five roles, then three, then one, the rest counted; release review F1). On a removal of
    a few privileges the whole line fits the guard's 900-character prompt; on a large one the cut falls before this
    part anyway (measured on the live 14-privilege Case Management undo: it would start near character 1,180, as it
    did before this change), so that prompt shows what is lost and the other roles stay in the plan's details. 4 tests
    in `securityrole_remove.test.js` (one existing expectation was the misleading line and changed); mutation pass 9
    mutants.
  - **An undo from the Write Log plans only from a row the engine wrote** (pool `#6j4f678wvGpHWGpJ`, blind review 11/23
    round-2 F1). Staff hold Create on the Write Log, and an undo trusted the row's entry as data alone. Now every row of
    the entry (each part of a split one too) must be created, as Dataverse stamps it, by the person the entry names, and
    not before the entry's time (10 minutes of clock skew); otherwise "nothing to undo". The key must be on one row only
    (two rows carrying it refuse), and the entry must name that plan, split or not (release review F4, and round 2 F1
    for a split entry: its first part and the reassembled entry are both checked; measured 12/14/26 over all five
    apps, 1,573 rows: no duplicate keys, no unsplit row naming another plan, and no split entry at all). An undo with
    no environment named now says why a row was refused (round 3 F1): the search across the apps swallowed every
    refusal and said "no applied entry for plan X", hiding the row; now, when no app has a good entry, the first
    refusal is what the person sees. New case in `cli.test.js`. Unchanged: a plan with NO Write Log row is still undone from
    the person's own local log on their computer, as before (so a parked row can be undone), which this check does not
    cover (release review F5). No upper bound: a parked row
    lands at a later apply. Measured over the 1,504 live Write Log rows in the five apps on 12/12/26: no row an undo
    can be asked for would be refused (the only creator mismatches are imported-history rows, whose `legacy-` ids the
    undo has always refused as not a plan id; none created early; rows land up to 37 minutes after their entry, one
    parked row 6 days). ⚠ What it does not stop: a person who types a row naming THEMSELVES. 4 tests in
    `revert.test.js` (with a check that the read selects the two columns, since the fake returns every column);
    mutation passes 11 + 7 mutants. Not covered, by measurement: an engine row edited in place after it was created
    (only System Administrators and service app users hold Write on the Write Log, and they can change any record
    directly; no row in the five apps has ever been modified after creation, 12/14/26; round 3 F2).
  - **Tests only: the fiscal-year lock is held at the setting kind, and the skipped 1.11.49 mutation pass is run** (pool
    `#6j7qf52xrXPQ95mJ`). The lock rule was tested inside `lib/closedyear.js`, but nothing failed if the setting kind
    stopped calling it. Two wiring tests in `setting.test.js`: at plan, a typed date, a stale moment and a history edit
    are refused and a fresh lock and a clean reopen pass; at apply, a lock gone stale since the plan and a plan
    carrying a typed date write nothing, and the good lock and reopen are written. The pass (21 mutants over the two
    call sites, `changeProblem` and `parse`) first killed 13: six rules had no test (a lock dated ahead, a lock adding
    two entries, a lock or a reopen moving an earlier entry, closed_through off Sep 30). Tests added in
    `closedyear.test.js`; now 19 of 21, the two left equivalent by design (noted in `mutate_fylock.js`). No code change.
  - **A contact's new No Mail code is no longer logged as a problem when the Donor App's flow renames it** (pool
    `#6j79CCwWWVFV53Fr`). A flow running as SBRM App Admin renames a contact's solicit-code row to "<Full Name> - No
    Mail " (trailing space) seconds after it is created, and the read-back reported that as a mismatch (12/4 plans
    20261204-135812-0723ed4b and 20261204-133648-2d4631df). The read-back now accepts exactly that: a create on
    `sbrm_donorsolicitcodes` bound to a contact whose link reads back right, the name column, that form, and a name
    WRITTEN as a No Mail code ("... - No Mail", release review F3); the row's note says so. An account row, an update,
    another table or column, another form, or another kind of code written is still a mismatch. The full name itself
    is not compared (the engine does not read the contact; the flow writes the contact's own name, middle name included). The card's
    second claim, that the mismatch stopped the remaining rows, does not match the code (each row is written and read
    back on its own, and a multi-plan apply runs every plan); the 12/4 log agrees: Ingram's code already existed. `test/flow_rename.test.js` (4); mutation
    pass 9 mutants.

- **1.11.52** (2026-12-08: giving privileges to an existing SBRM security role)
  `kind: "securityrole"` takes a third action, `add` (`role` + `add: [{table, access, depth}]`), the mirror of
  `remove` (1.11.43), so a role edit goes through the approval prompt and lands in the Write Log instead of the admin
  center (Dylan 12/8/26: "Can't we add this to be able to do this through the toolkit?"). First use: case managers
  given what a guest merge needs (HMIS tables, notes, document locations). Shipped the same day, on its own: a staff
  member was blocked, and it relaxes a rule.
  - **Rule (Dylan 12/8/26):** on an existing role, create, write and append at organization depth only on an
    organization-owned table that takes no narrower depth; businessunit or narrower on every other table; delete, assign
    and share never wider than businessunit. One named exception (Dylan 12/8/26): write and append on Document Locations
    at organization depth, because that user-owned table offers only user or organization and a merge must re-point
    every guest's rows; only while the table still offers nothing between. A NEW role's rule (no organization-wide create/write/delete/assign/share)
    is unchanged.
  - Only privileges the role does not hold (changing a depth is not built); the security and code tables, the
    app-definition list, shared activity privileges and the Flow Writer role are refused.
  - The plan and the prompt name who gains it, a team-held role's members by name; each organization-wide
    create/write/append gets its own line and comes first in the guard's headline. Apply proves every privilege again
    from live metadata and refuses any change in the role, its holders or the team members since the plan.
  - An add does not read which OTHER roles give each privilege (a removal still does): measured live 12/8/26, that read
    ran past 10 minutes for 12 privileges with notes among them; without it the same plan took 29 seconds.
  - After the Yes, apply checks everything again that it checked before the prompt (the role and its business unit,
    every privilege against live metadata and the rule, who holds it, the team members by account id), so a change
    made while the prompt waited is refused (review 12/8 F1, F3).
  - Undo takes off exactly what the add gave (planned as a removal, so that undo is itself undoable). The log row keeps
    `added` (log.js trimming keeps it too), and the undo takes off only privileges the add sent, so a partial add undoes
    what landed (review 12/8 F2, r2 F2). The undo's own prompt names every privilege it takes off.
  - A role's direct holders are compared by account with disabled ones marked, so two same-name accounts swapping which
    one is enabled is a change (removals too; review r2 F3). The prompt counts people by account too (r3 F3).
  - A role renamed only in case since the plan is a change, for every role edit (r3 F2), and a removal plan whose
    shown depth is not the depth it takes off is refused as edited (r3 F1). So is a restore plan (the undo of a removal)
    whose privilege is shown in other words than the privilege it gives back (r4 F1).
  - Notes (`annotation`, privileges `prv*Note`) can now be named in a removal too.
- **1.11.51** (2026-12-07: the pooled toolkit fixes after the Mac flow writer)
  Nine items from the toolkit fix pool (Daian's 12/7/26 pre-merge notes and the 1.11.50 review's deferred findings).
  - Mac `flowwriter setup` now prints the key check it passed, in the helper's own words ("Key checked in this Mac's
    login keychain: not exportable (extractable false, clear export refused, wrapped export refused ...)"), before
    the "Saved" line; it printed nothing on a pass. Mac only. (#6j7rQGp33v8xmxFJ)
  - `doctor --apps` names the apps the person uses (a no-answer there is a failure, not a note); it never narrowed the
    check, and is not changed to. Its refusal text, the engine's header and SKILL.md now say so, and that `apps <keys>`
    is what narrows the machine. (#6j7rQHRQjRJRgXxr)
  - **Windows wording change:** doctor's flow writer "settings could not be read" line now keeps up to 300 characters
    on Windows too (it was 160, which cut "Run flowwriter setup again." off a real settings path); the Windows twin of
    1.11.50's Mac fix. (#6j7r32JRxW4xj2HJ)
  - On a Mac, "the flow writer's helper was not found" and "could not be read" now end ": run flowwriter setup again",
    like the other helper errors, and SKILL.md lists a missing helper among the setup-fixable cases. (#6j7r333Px26rMc5J)
  - A Mac whose stored helper is not this release's is refused when the settings are read, so a flow plan refuses
    it before the approval (its general line: the flow writer's settings "could not be read ... run `flowwriter setup`
    (again)") and `flowwriter show` names the reason; before, the plan passed and the sign-in refused it only after
    the person had approved. `doctor` flagged it before too; its line now reads "settings could not be read (... not
    the one this toolkit release ships ... Run flowwriter setup again.)", with no client, and starts nothing.
    (#6j7r457rXPRV3R3J)
  - The settings save and the Mac helper copy remove their temporary file when the write or rename fails, and throw
    the original error unchanged (this also applies to the Windows settings save; its messages and exit codes are the
    same). A Mac helper copy that lands and then cannot be read back says it was copied, so the refusal ends "Nothing
    was saved to the settings", not "Nothing was saved"; that footer now has a test. (#6j7r463ppwVQ4p9r)
  - SKILL.md no longer says the flow writer is "Donor App Dev only": it is set up in all four production apps and the
    Donor App Dev since 12/4/26 (staged 12/7/26). JOBS.md's flow writer paragraph carried the same retired line and
    said the connection share was unsettled (live tests T4/T5 settled it 11/30/26: refused without a "Can use" share,
    passed with one); both are corrected. (#6j7v9w3CH3XjhQfJ)
  - JOBS.md gives the order for a NEW flow on App Admin's connections where the flow writer is set up: create it Off
    as the person, `on` with `"act_as": "flow_writer"`, then `own` to SBRM App Admin as the person; Power Automate
    refuses the hand-over before the first turn-on (12/1/26, test B). Docs only. (#6j6PQM99JJC24m9J)
  - A `securityrole` plan refuses two tables that resolve to the same privilege, naming both and the privilege, at
    any depths (12/1/26 Dev: solutioncomponent's read IS solution's prvReadSolution, and Dataverse refused the add as
    "duplicated" only after the role was made); a privilege Dataverse already gives every new role (its baseline,
    e.g. sdkmessagefilter's prvReadSdkMessage) plans with a note saying it can be left out. (#6j6RxHF6GvCxRvgr)
  Tests: `flowwriter_mac.test.js`, `flowwriter_darwin.test.js`, `flowwriter.test.js` (Windows setup output pinned
  line for line), `commands.test.js`, `securityrole.test.js`.
- **1.11.50** (2026-12-04: the flow writer on a Mac)
  Dylan, 12/4/26: "can we fix her signer so that she can write app admin flows?" Daian's Claude built and proved the
  Mac signer (flow-writer-mac-signer-handoff Part 5, PASSED on her Mac 12/4): a non-extractable RSA key made inside the
  login keychain, and a Swift SCRIPT (`engine/mac/flowwriter-keychain.swift`, protocol 1) run by Apple's own
  `/usr/bin/swift`, because ThreatLocker kills unapproved binaries on SBRM Macs (Dylan 12/3). This release fits it in:
  `lib/flowwriter.js` routes only the raw step (the public certificate, the RS256 signature) to her
  `lib/flowwriter_darwin.js` when the platform is darwin; the certificate checks, x5t, the JWT-shape refusal, the
  signature check before use and the scrubbing are the same code as Windows, and Windows behaviour and wording are
  unchanged. The helper ships byte-for-byte as tested (SHA-256 `ae0b2a16...`, pinned in the engine; `.gitattributes`
  keeps git from converting it). `flowwriter setup` on a Mac copies it into the store's `bin` folder and records its
  path, hash and protocol (Dylan's answer to her question 3); the helper is hashed before every run, and a stored hash
  that is not this release's pin is refused as "run flowwriter setup again". `doctor` runs the helper's `version` and
  then reads the certificate (question 5). No retire verb (question 4: the old key is deleted in Keychain Access at
  renewal). Not provable here: the Mac path itself (her `mac-check.js` proved the helper; her pre-merge `whoami fedev
  --as flowwriter` proves the whole chain) and Entra's acceptance of the certificate.
  From the C2 review (12/7/26, `reviews/2026-12-04_flowwriter_mac`): the signature check before use is now literally
  ONE check after the platform branch (it had been two equal copies; the Windows message is unchanged); Mac `flowwriter
  setup` (`setupMac`) checks the three values before anything is written (it had copied the helper first), then runs
  the helper's `export-check` through the SHIPPED copy and refuses a key whose keychain answer is not "extractable
  false, both exports refused" (Dylan 12/7/26, "Enforce at Mac setup"; fails closed on a missing or unknown answer and
  on no such key), and a failure after the copy no longer reports "Nothing was saved" but "Nothing was saved to the
  settings"; `doctor` on a Mac also has the keychain sign a fixed probe text (`sbrm-doctor-probe.not-an-assertion`, not
  usable as an assertion), verifies it and drops it (Dylan 12/7/26, "Add a local test sign"), and its "settings could
  not be read" line keeps up to 300 characters (160 cut "Run flowwriter setup again." off a real settings path).
  Windows setup and doctor run exactly as in 1.11.49 (its 160 twin is a toolkit fix pool item). Tests:
  `flowwriter_darwin.test.js` (15), `flowwriter_mac.test.js` (21).
- **1.11.49** (2026-12-01: a fiscal year locks when Dylan DECLARES it, not on Dec 1)
  Dylan, 12/1/26: "we're not locked until we say we are and send in all the materials for audit." Retires the 9/29/26
  rule of time (each FY locked itself on the Dec 1 after it ended), which went live at 12/1/26 00:00 PT and refused
  FY26 gift changes from then on. The closed-year guard (`lib/closedyear.js`) now reads ONE environment variable in
  the environment, `sbrm_ClosedFiscalYears` (JSON: `closed_through`, the last day of the last closed FY, and
  `locked_on`, the MOMENT each FY from FY26 on was declared locked), once per plan and again, fresh, at apply, and only
  when a guarded table (envs.json `closed_year`) is involved. Declaring a lock = one change of that value through the
  `setting` kind. A lock declared between plan and apply is caught at apply. **Fail closed:** a missing, unreadable or
  invalid value refuses the plan or apply (`closed_year_unavailable`), never falls back to a date. Late entry takes its
  lock moment from `locked_on` (an exact instant; a day-only value reads as the end of that day); FY25 and earlier keep Dec 1 08:00Z, fixed history. Same
  rule as `Donor App Reference\audited_fy.py` (case for case, `test_audited_fy.py`). The fake answers the variable
  (`dv.fyLock`, `fyLockMissing`, `fyLockUnreadable`). Tests in `closedyear.test.js` and `closedyear_engine.test.js`
  (new: the date alone never closes a year; a lock declared between plan and apply; fail closed at plan and apply; an
  unguarded table never reads the lock). ⚠ Ships only after `sbrm_ClosedFiscalYears` exists in donorapp and fedev
  (created 12/1/26, read back). **C2 review round 1** (`Shared Dataverse Write\reviews\2026-12-01_declared_fy_lock`, 30
  findings, plant refuted) and Dylan's two rulings (12/1/26: a declared year may be reopened by any toolkit admin (Dylan 12/1/26: "any admin could do it"), but the value
  must stay consistent; the lock moment is EXACT): `locked_on` takes an exact UTC instant (`YYYY-MM-DDTHH:MM:SSZ`) or a
  plain day read as the END of that day; it must be a real date, fall after the FY ended, and name only a year
  `closed_through` closes (a reopen removes the entry); the definition's default is never used; apply reads the lock
  AGAIN after the approval and refuses (`closed_year_changed`) if it moved while the prompt was open; merge planning
  refuses an unreadable lock as a PlanRefused; the fake answers only the lock's own schemaname. **Round 2** (13
  distinct findings): the **`setting` kind now checks every change to `sbrm_ClosedFiscalYears`** at plan and apply
  (`closedyear.changeProblem`): only a LOCK (closed_through up one year, one new locked_on entry that is an exact UTC
  instant within the last HOUR since round 3, earlier entries untouched) or a REOPEN (down one year, that year's entry removed;
  Dylan 12/1/26: allowed, by any admin) is written; a typed or mistyped date, a half change or a history edit is refused. An
  instant lock is compared to the FY end as an instant (Oct 1 00:00 PDT = 07:00Z), so the first PDT hour of Oct 1 no
  longer refuses. Ruled residual (Dylan 12/1/26, "Accept, declare when idle"): the sync and letter flows read the lock
  before their 1-8 minute waits, so declare when no soft-credit flow run is in progress. **Round 3** (15 distinct): an
  unreadable current value is never "repaired" through the toolkit (restore it in the maker portal from the Write
  Log); a new lock moment must be within the last hour at plan AND apply; the flows fail on two definitions or two
  value rows; an impossible instant time refuses cleanly; the late-entry note shows the Pacific date. Ruled 12/1/26:
  any toolkit admin may lock or reopen ("any admin could do it", replacing "by you only"); a System Administrator's
  maker-portal edit of the variable is a known limit ("admins are trusted").
- **1.11.48** (2026-12-01: the one-role exception, so the toolkit can make the Flow Writer's own role)
  Dylan, 12/1/26: "I rule a one role exception so the toolkit can create the role". Kind `securityrole` lets ONE role,
  named exactly `#_ toolkit Flow Writer`, also hold write, append and appendto on flows at user or businessunit depth
  (never wider; everyone who makes flows and SBRM App Admin sit in the root business unit in every app, read 12/1/26)
  and the two privileges that belong to no table, prvFlow and prvWorkflowExecution, named in the job as
  `{privilege, depth}` at organization depth (the only depth Dataverse has for them). Nothing else is lifted, for that
  role or any other. The same rules are checked when the job is read, again on the plan file before apply (a plan
  changed to another name, a third named privilege, a wider depth or a read-only flag is refused as tampered), and the
  named privileges are read again from Dataverse by name before the prompt. The prompt says "ONE-ROLE EXCEPTION" and
  names each privilege it uses; the guard's headline names them FIRST, so the prompt's 900-character cut cannot hide
  them. `remove` cannot take them off (revert the role and make it again). **Kind `role` gives the role only to the
  application user the environment's Write Access list names as its flow writer** (plan and apply; a person, another
  app user, the flow writer before its row, or a list naming two flow writers are refused; this rule never refuses
  taking it off). The role holds anything but read only on flows. **The guard refuses a batch apply that includes an
  exception plan** (both decision models), so its prompt is never shared and never cut. Round 2 (10 findings) also:
  for every role, anything but read is refused when the privilege a table hands back belongs to a protected table, or
  when the table is on the toolkit's app-definition list (by entity set name), at plan and apply.
  **Tightened for every role** (C2 review 12/1, 17 findings): a plan-file row that looks named (any `named` key, access
  "privilege", a null table) must be exactly a named row of the Flow Writer plan (`named: 1` had passed the plan-file
  check as a table row while apply read it as named); each row is re-read against ITS OWN row (table, access, name, id,
  depth), not any row; a plan-file table must be a lowercase logical name; callback registrations, process triggers,
  flow binaries and process stages join the read-only security and code tables. Tests in
  `securityrole_flowwriter.test.js`, `role_flowwriter.test.js` and `approval.test.js`;
  `mutate_2026_12_01_flowwriter_role.js` 42 of 42; C2 review `reviews/2026-12-01_flowwriter_role` (17), `_r2` (10),
  narrow `_r3` (1, a tightening kept); `replay_shadow.js --allowed` 579 rows, 0 newly stopped.
- **1.11.47** (2026-12-01: the flow writer build-out, piece 1: its roles are checked, doctor readiness, the log entry keeps its before-state, two guard sign-in rules)
  **The flow writer's own roles are checked** (C2 review 11/30 round 3 F8, the code check): the application user's
  security roles, held directly AND through every team it is in, are read where its row and user are read (plan,
  before the prompt, after the approval). Never System Administrator (by role template id or name) anywhere. In a dev
  copy (an environment ANOTHER one names as `dev` in envs.json) anything else passes. Everywhere else every role must
  be SBRM's own (unmanaged and named "#_ ..."), so Microsoft's System Customizer, any other Microsoft role and a role
  copied under another name are refused, naming the role and the team. No role at all, a list that cannot be read or
  runs past one page, and a row without its id, name or managed flag all refuse. Apply is handed `envs`; without it an
  environment is not a dev copy (fail closed). `whoami <env> --as flowwriter` prints the verdict from the SAME lookup.
  **`doctor`:** for an admin, one "Flow writer: <app>" line per app that lists a flow writer (that lookup; a read that
  throws is one failed line) and one "Flow writer certificate" line: a note from 30 days left (the run still passes),
  a failure in the last 7 days and once ended. A computer not set up is a note. New `flowwriter.status()` reads the
  settings and the public certificate only.
  **The log entry always keeps its before-state** (all component changes; replaces 1.11.46's fixed caps): an entry
  that fits one Write Log row is logged whole. One that does not gives up apply's own words first, cut from the middle
  so an outcome's last words survive, and then the AFTER definition, replaced by its hash (`definition_hash`); the
  before definition, the restore point, is never what is dropped. A revert accepts that hash.
  **Guard:** `dataverse auth select` (it switches the saved sign-in for the whole machine, in shell or list form) and
  `dataverse auth create` with an app's or a typed credential are refused, options judged word by word; the person's
  own browser or device-code sign-in passes. A blocked `auth` call is no longer described as "which writes to
  Dataverse". The list form also knows the Windows `.cmd` shim. 18 self-test cases; `replay_shadow.js --allowed` 573 rows, 0 newly stopped.
  Tests in `component_act_as.test.js`, `health.test.js`, `flowwriter.test.js`, `guard_next.test.js`; C2 review
  (`reviews/2026-11-30_flowwriter_buildout`, 22 findings) + a narrow round 2; `mutate_2026_11_30_flowwriter_buildout.js`
  42 of 42, `mutate_2026_11_30_flowwriter_r4.js` 37 of 37, `mutate_flowwriter_t3.js` 14 of 14.
- **1.11.46** (2026-11-30: the SBRM Toolkit Flow Writer, Donor App Dev only until its live tests pass)
  **The on-behalf-of act-as slice comes out** (`#6j4fhFCPRFRMRPrr`): Power Automate judged the signed-in token, not the
  `CallerObjectId` user (F-1572), so `write.js` `behalfHeader` and the `CallerObjectId` header are gone and a job still
  carrying `"act_as": "connection_owner"` is refused with a line naming `"flow_writer"`.
  **`"act_as": "flow_writer"`** on a flow `update`, `on` or `off` (cloud flows only; admin only): the ONE write is sent
  with the "SBRM Toolkit Flow Writer" app's own token, on SBRM App Admin's connections (whether Power Automate needs
  each shared with the app is what the live tests settle). New `lib/flowwriter.js`: the
  client assertion (RS256, `x5t` + `x5t#S256`), signed by Windows with a NON-EXPORTABLE certificate found by thumbprint
  (PowerShell 7 `pwsh.exe`, from standard input, no script file); a client-credentials token for `https://<host>/.default`
  whose tenant, client, audience and remaining life (five minutes or more) are checked; ONE sign-in per change (a token
  that runs out before the write refuses it, never a second sign-in after the last check); one HTTPS request. The token,
  assertion and signature live in memory only and are scrubbed from every error before any cut. Only `PATCH
  workflows(<guid>)` (one If-Match; a body that is a definition edit or one on / off state pair) and `GET WhoAmI` can go
  that way, checked in `write.js` after the approval AND in the transport. A write answered by a dropped connection,
  any 5xx with no Dataverse error in it, or a 2xx with an unreadable body is the unknown outcome (re-read, never sent
  twice). New Write Access level `flowwriter` (the app's client id; a paged access list is refused). The plan names the
  flow writer and the connection owner; the headline ends "written as # SBRM Toolkit Flow Writer (runs as SBRM App
  Admin)". After the approval: the WhoAmI sign-in first (its user must be the flow writer's application user), then ONE
  comparator (`flowDrift`: kind of flow, managed, state, owner, definition) on the flow re-read before AND after the
  identities are re-checked; the read-back runs the same comparator (a definition or owner that moved around the write
  is a read-back mismatch, printed, never "written") and requires `_modifiedby_value` = the flow writer. A connection
  refusal of an update compares the trigger subscription. Undo goes the same route only (Dylan 11/30/26, "Same route
  only"). New verbs: `flowwriter setup|show` and `whoami <env> --as flowwriter` (prints the certificate's days left).
  `create` / `own` with `act_as` are refused as not built yet.
  **All component plans:** the log-size check keeps 8,000 characters of room for what apply adds, apply cuts its own
  notes (600 characters, 6 at most) and outcome (2,000), then MEASURES the entry and shortens its words until it fits
  one Write Log row, so the before-state (the restore point) is never what gets dropped; revert refuses an entry that
  kept no before-state, in words. Tests `flowwriter.test.js` (new) and `component_act_as.test.js` (rewritten); C2
  review, five rounds; 39 + 14 mutants killed.
- **1.11.45** (2026-11-30: one managed choice may take a new option; three pooled fixes)
  **Gift type option** (Dylan 11/30/26, Daian's 11/18 ask): F&E's global Gift type choice (`msnfp_paymenttypecode`) may
  take a NEW option through the toolkit, so "Fundraise Up" can sit next to QGiv and Give Butter. Adding only: relabel,
  reorder and delete on it stay refused, and every other managed choice is refused as before. The choice is matched by
  its name AND its metadata id (the same in Donor App Dev and the Donor App) at plan, again at apply, and once more
  after the approval (a choice swapped or added to while the prompt was open is refused, nothing sent). An option
  request naming both a global choice and a column is refused. The plan says the option lands on a managed F&E choice
  and that the toolkit never removes it (it is removed by hand in the maker portal); undo says the same.
  **Pooled:** a plan dated more than 60 seconds in the future is refused like a stale one (#6j3P64WVG8X5pXMr). Power
  Automate's connection-owner refusal names the act tried ("save a change to this flow", not "turn this flow on";
  #6j3hfFph8GwX2Qjr). A new web resource or solution's Lasting line says it is removed in the maker portal, not "only an
  admin delete can" (#6j3QMf4JmpwGWCgJ).
- **1.11.44** (2026-11-23, what the first live uses of 1.11.43 taught)
  A hidden button needs no publish: in HGS 11/23/26 a fresh page showed neither Deactivate on the Waitlist and Meals
  lists and forms right after the apply. A browser that already had the list open kept the old bar for a few
  minutes, even after a hard reload. The plan, the undo and the outcome note now say that instead of "publish the app
  in the maker portal"; JOBS.md and the skill likewise.
  A flow write Power Automate refuses (ConnectionAuthorizationFailed) now keeps Power Automate's own words after the
  toolkit's ("Power Automate said: ..."): its message names the caller object id it judged. The act-as live test
  (Donor App Dev 11/23/26, F-1569) was refused on behalf of SBRM App Admin, and the replaced message hid whether the
  header reached that check.
- **1.11.43** (2026-11-23: privileges taken off an existing role; a built-in button hidden for one
  table in one app; TEST: an admin can write a flow as the owner of its connection references)
  **Role edit** (Dylan 11/20/26, "Build both into the toolkit", after an operator made a duplicate night by hand). Kind
  `securityrole` takes `role` + `remove: [{table, access}]`: privileges come OFF one of SBRM's own "#_ " roles, at
  whatever depth the role holds them. Admin only; never a Microsoft role, System Administrator / Customizer, or the
  security and code tables. The plan names who holds the role and every other role that still gives each privilege.
  Apply re-reads the role before the prompt and after the approval, sends one `RemovePrivilegeRole` per privilege, and
  reads back that exactly those are gone and every other privilege is where it was. Undo gives back exactly what the
  read-back showed gone, at the depth it was held, while the role is as the apply left it. A trimmed `securityrole`
  log row now keeps what undo reads (`action`, `role`, `before`, `after`; a trimmed create row could not be undone
  before). The plan counts the holders apart (enabled people, application users by name, teams) and says how many
  disabled accounts also hold the role: run read-only against HGS 11/23/26, "25 people" were 12 enabled people, 12
  disabled accounts and 1 application user. Tests `securityrole_remove.test.js` 13.
  **Hide a built-in button** (Dylan 11/20/26, after an operator deactivated three nights on the shelter waitlist).
  Kind `command`: `app` (unique name) + `table` (one of SBRM's own `sbrm_` tables) + `hide` (deactivate, activate,
  new) + optional `where` (list, form, subgrid, associated; default all four) + `solution`. Admin only. The row made is
  the one the maker portal's command designer sends for its own Hide (captured 11/23/26 in Donor App Dev): the global
  template's name, context Entity with the table, the app, hidden, origin 2, an empty uniquename the server fills,
  the template's label, icon and JavaScript action copied, and its classic visibility rules linked. A row an earlier
  hide left showing is flipped, one already hidden is skipped. Apply re-reads every template and row before the prompt
  and after the approval; each row is read back hidden with its rules. The read-back proves the ROW, not the screen:
  the outcome says to open the app (and publish it if the button still shows). Undo shows the button again; a row is
  never deleted. The button disappears for everyone using that app, admins included. Tests `command.test.js` 12.
  **C2 review** `reviews/2026-11-23_role_edit_command/` (Codex Sol + two Opus seats + reconciler; the planted false
  finding was caught). Fixed: who holds the role and the other roles are read again at apply (any change since the
  plan is refused: the person approved the plan's picture), and each privilege taken off is worked out again from the
  table and the live role; the undo of a removal names holders and other roles too; a hide re-reads the app and the
  table by name; other roles are listed held or not, with the depth they
  give it at; a root role read with no parent-root counts its own holders; the users table's privileges (`prvWriteUser`,
  read live) count as a security table for an undo. A button hide refuses a managed table, a solution not under the
  SBRM publisher (Default), and a template that is not a plain type-0 button; a row that lands but loses its answer (or
  a flip whose read-back fails) is logged so revert can show it; an undo names a row a stopped hide left short of rules.
  Round 2 (`reviews/2026-11-23_role_edit_command_r2/`, planted finding caught): Claude Code's prompt shows only the
  headline and the severity lines, so those now carry the disclosure: a removal's "Ends access" line names the
  application users and every other role with its depth, an undo of a removal gets a "Gives access" line in plain
  words, a button's undo gets a "Note" line for a row short of its rules (judged from the live row against the live
  template, never from an outcome line). Holders are compared by id; a privilege shared by several tables is refused; a
  role write that landed but lost its answer is judged by the read-back; the log row keeps who held the role; a hide
  re-checks its solution's publisher at apply; a button undo passes over rows already showing and never calls a read
  error "gone". Tests `role_command_r1.test.js` 20.
  **Act-as test slice** (Dylan 11/19/26, "do the test"). Power Automate lets only the owner of a flow's connections
  save it or turn it on, so a flow on a service account's connections could be created through the toolkit but not
  edited or switched on (R-1324, 11/16; reproduced in Donor App Dev 11/19). A flow `create`, `update`, `on` or `off` may
  now carry `"act_as": "connection_owner"`: the engine sends that one write on behalf of the account that owns the
  flow's connection references, using Dataverse's own on-behalf-of header. Admin only. The job never names the
  account: the engine reads it live at plan, at apply and again after the approval, and refuses unless it is one
  account, not the person, read as enabled, on that app's list of service accounts (a Write Access row with level
  `service`) and not also listed there as a person. No app has such a row yet, so the key is refused everywhere until
  an admin adds one; the test adds it in Donor App Dev only. The headline ends "written as <account>", the plan carries
  a "Can't be fully undone" line and its undo line says undo writes as the person. Dataverse keeps both names on the
  flow, and the engine reads them back into the log row (`written_as`); the entry keeps the request (`requested_as`).
  A flow that does not read created/modified by the account on behalf of the person, in any mode, a new flow the
  account does not own, or a read-back that fails, is a read-back mismatch. At apply the record must still be a cloud
  flow in the state and hands the plan read. The Write Log row is still written as the person. Nothing changes for a
  job without the key. If the test fails the slice comes out; the permanent design is a separate piece of work.
  C2 review `reviews/2026-11-19_act_as/` round 1 (Codex Sol + two Opus seats): F1 F2 F3 F4 F6 F8 F10 F11 F15 fixed,
  wording F5 F9 F13 F20. Round 2 (`reviews/2026-11-19_act_as_r2/`): after the approval the flow's definition must
  still match the snapshot (an on / off goes without a version check, so an edit saved while the prompt was open was
  otherwise turned on unseen); a read-back that fails still says whose name the flow carries; a refusal of a write sent
  on behalf of the account says so instead of "they do it themselves"; refusal and comment wording. Tests
  `component_act_as.test.js` 25.
- **1.11.42** (2026-11-23, reads that need no Copilot credits: `get` and `image`)
  Dylan 11/23/26 ("go on the general read command"; "everything that's like recurring that we can build into the
  toolkit, we should, particularly if it doesn't use copilot credits"). On 11/23 the Dataverse read tools
  (`read_query`, `describe`, `file_download`) answered "User is not entitled to perform operation" for every staff
  member: Microsoft bills each call in Copilot credits and SBRM had none, which stopped a mail batch review (the full
  check scans). The engine reads through the plain Dataverse Web API, which is not metered. Two read-only commands:
  `get <app> "<Web API path>" [--all [--max N]] [--print] [--name label]` (any GET: rows, one record, table and column
  definitions, choice labels, WhoAmI; the answer saved to `sbrm-reads`, `--print` shows a small one in the
  conversation; only this app's data API: a full address, `..`, `$batch`, the raw `/$value` form and a path the
  shell stripped of its `$` are refused before anything is read) and `image <app> <table set> <image column> <record
  id> ... [--thumb]` (a record's full-size picture as a file, e.g. `msnfp_transactions` `sbrm_paymentimage`; the JSON
  base64 form of the column, since the raw form is corrupted by the CLI's text output). Both use the read
  connection, which has no method but GET; files follow `query`'s rules (outside git and OneDrive, deleted after 7
  days); their usage and Dataverse refusals are not review items. The skill now sends Claude to the engine first and
  says what "not entitled" means.
  C1 review `reviews/2026-11-23_reads_1_11_42/` (Codex Sol), 8 findings + 1 found live, all fixed: F1 a prefixed path
  (`api/data/v9.2/api/mcp`) is checked after the prefix comes off; F2 `--all` holds Dataverse's next-page links to
  the same rules; F3 the reads folder is judged where it really is, past any symlink or junction (also for `query`);
  F4 `get` file names end in milliseconds + random hex; F5 every read command purges old scans; F6 half-written temp
  files older than a day are purged; F7 a misspelt image column is an error with Dataverse's words, never "no
  image"; F8 decodable text that is not a picture is refused; F9 an empty answer is "no image" only once the record is
  read (Dataverse answers a missing record the same way, measured).
  Round 2 (delta, same seat), 6 findings: fixed R2 the path is checked as Dataverse reads it, every %xx decoded
  (`.%2e`, `%24value`, an escaped `api`); R4 `query` file names end in milliseconds + random hex too; R5 a read's
  SETUP problem (no Dataverse CLI) is recorded for the review like any command's, only a refusal is left out (this
  also covers `check` and `query`); R6 a JPEG or PNG that is cut short is not saved. Not changed: R1 a read run still
  sends the toolkit's own queued event rows, as every command has since 10/7 (no record or app data changes); R3 a
  scan overwriting a file already committed under a git-ignored reads folder needs that file planted by name.
  Tests `get.test.js` 11, `image.test.js` 11, `query.test.js` +1.
- **1.11.41** (2026-11-18, a component create can make its own new solution)
  Dylan 11/18/26 (the Bed Board page goes in a new solution; "Another toolkit release"). A component create's `solution`
  may be `{uniquename, friendlyname}`: an existing SBRM solution is used as before; a missing one is made in the same
  apply under the environment's SBRM publisher (the body schema jobs use), read back (unmanaged, that publisher), and
  only then is the component created in it. A bare string still names an existing solution only. The plan says "a new
  solution, made by this change" and carries a Lasting line; apply refuses, before the prompt, a solution of that name
  made since the plan, and again after the approval. A component that then fails leaves the empty solution, said in the
  outcome. Level unchanged (making a solution is develop, as in schema jobs; a web resource is still admin).
  `planShapeProblems` holds a new solution to a create, a valid unique name, a one-line friendly name and a publisher
  GUID. Tests `component_new_solution.test.js` 10 (all red first); the fake models the solution POST
  (`solutionPublisherOnCreate`, `failCreateOf`; its timeout wrapper now covers the solution POST).
  C1 review `reviews/2026-11-18_new_solution/` (Codex Sol), 3 confirmed and fixed: F1 a timed-out solution POST adopts a
  same-named solution only if it reads back with the friendly name and description this POST sent; F2 an EXISTING
  solution is re-checked after the approval (same id, unmanaged; pre-existing for every create kind); F3 a solution POST
  whose read-back failed is said in the outcome ("was sent and may exist"). 14 tests; mutation 15 of 16, the survivor
  drops the "only on a create" plan-file check, which an update never reads.
- **1.11.40** (2026-11-18, a component job can CREATE a text web resource)
  Dylan 11/18/26: "let's put the feature in the toolkit now and release it" (first use: the recovery Bed Board page).
  `webresourceset` takes mode `create`: a new HTML, CSS, JavaScript or XML web resource in a named unmanaged SBRM
  solution, with `definition.content` (canonical base64 of UTF-8 text), `webresourcetype` (1-4, required) and
  optional `displayname` / `description`. Always admin ("it adds code that runs in the app"). The name starts `sbrm_`,
  uses only letters, numbers, periods, underscores and single slashes, and ends in its type's extension. The plan reads
  only, shows line count, bytes and SHA-256 (the detail shows the first 200 lines), refuses a name that exists
  published OR only in the unpublished layer, and warns "Can't be fully undone" when a form already names it (it runs
  at once). Apply re-checks the solution and the name, POSTs into the solution, publishes that web resource only, and
  reads back content, type and display name; a timeout is found by name, never re-sent. `planShapeProblems` holds a
  plan file to the same name, type, extension, display-name and content rules. Undo cannot remove it (the maker
  portal does). Delete, on, off and own stay refused for web resources. Tests: `component_webresource_create.test.js`
  18 (all red first); the fake's `readBackDrops` now applies to a create. JOBS.md + the dataverse skill updated.
  C1 review `reviews/2026-11-18_wr_create/` (Codex Sol): F2 fixed for EVERY create kind (a name taken while the
  approval waited is refused before the POST; pre-existing for views, forms and flows); F3 fixed (after a timeout, a
  web resource found by name is taken as this create only if its latest layer holds the content and type sent, so
  another writer's code is never published); F5 fixed (a new web resource's NAME is read back). F1 and F4 refuted (an
  edited plan file is refused by its signature before apply). 5 more tests (23); mutation
  `mutate_2026_11_18_wrcreate.js` 20 of 23 killed, the 3 survivors each drop a check a second one already covers.
- **1.11.39** (2026-11-18, weekly pool: every apply path refuses an undated plan)
  The 24-hour check in every apply path read a plan whose `created` is missing, empty or not a date as FRESH:
  `now - new Date(undefined)` is NaN and NaN > the limit is false. Found in the 1.11.36 duperule review (F8) and fixed
  there only. Now one check in `lib/store.js` (`planTooOld`) serves all ten paths (rows, schema, component, setting,
  role, appuser, duperule, securityrole, merge, unmerge) and refuses such a plan as `stale_plan`: "this plan is more
  than 24 hours old, or says nothing about when it was made". Reachability: `savePlan` always stamps `created` inside
  the signed hash, so an undated plan needs a forged signature; this is defence in depth, not a live hole. No
  staff-facing change. `test/undated_plan.test.js` (39 tests; 27 red before the fix), mutation pass 13 of 13.
  Review C1 (`reviews/2026-11-18_undated_plan`, Codex Sol) F1, fixed here: the apply dispatcher read the plan file
  once for the record it applied (merge, unmerge, the app kinds) and AGAIN for the signature check, so a file changed
  between the two reads was applied unsigned. One read now gives both (`dataverse-write.js` applyAny);
  `test/dispatch_single_read.test.js`, an app kind and a merge (the merge branch had no tampered-plan test before;
  red before: the changed copy reached apply), mutation pass 4 of 4. F2, ruled by Dylan 11/18: undoing a
  merge may move closed-year gifts back, the same attribution exception as the merge (comments in `lib/merge.js` and
  `lib/closedyear.js`; no behaviour change).
- **1.11.38** (2026-11-16, duperule: one condition per column + match type)
  1.11.37's Option 1 apply in Donor App Dev (plan 20261116-152306-14fbe523) added the ZIP condition, then was refused
  adding first name again: Dataverse holds ONE condition per rule + column + match type ("violates a database constraint
  ... uniquerulename, operatorcode, matchingattributename, baseattributename ... use update"). The rule was left
  unpublished with its first/last conditions intact and ZIP added (Dev only; the engine said UNPUBLISHED). Now a wanted
  condition whose column and match type the rule already has is CHANGED IN PLACE (PATCH, If-Match *), only a new column +
  match type is added, and the rows no longer wanted are removed after; Option 1 is one add and two in-place changes, no
  delete. A job file with two conditions on one column + match type is refused. The log adds `conditions_changed`. The
  fake now enforces the constraint. Tests `duperule.test.js` (25, incl. the Dev case: undo removes ZIP and republishes);
  mutation pass 26 of 27 (the survivor is equivalent).
- **1.11.37** (2026-11-16, duperule fix from the live Dev proof)
  1.11.36 refused every duplicate-rule update live ("a condition came back with no version tag"; plan
  20261116-150151-bcbbce00 in Donor App Dev, nothing written). Measured the same day (`probe_dupecond_etag.js`): Dataverse
  keeps NO version on `duplicaterules` or `duplicateruleconditions` (no @odata.etag in any read, no versionnumber column),
  so review F3's tag-only rule could never pass. Their PATCH and DELETE now go with If-Match *, and the protection is the
  engine's own read of the rule's settings, every condition's values and the condition row ids, before the prompt and
  again after it; any difference stops the apply before a write. The seconds between the second read and the writes are
  an ACCEPTED residual (Dylan 11/16/26: "Accept, ship today"). The test fake now hands out no version for these tables
  and accepts only *. Tests `duperule.test.js` (21); mutation pass 21 of 22 (the survivor is equivalent: the check refuses
  on any changed value or row id before the fingerprint compare).
- **1.11.36** (2026-11-16, duplicate-detection rules; Dylan: "lets do the duplicate-rule job")
  New kind `duperule` (admin): change a duplicate-detection rule's conditions or settings, make a new rule, or turn one
  off or on. Why: the Fundraise Up connector matches donors through the donor app's published duplicate rules and takes
  the first record returned, so the name-only contact rule could put a gift on another donor with the same name; Dylan
  ruled 11/16 to make it first + last + ZIP, and nothing could change a rule (a records job on `duplicaterules` is
  refused, and the 10/7 email-rule fix ran through the root write path switched off 10/14). Apply unpublishes the rule
  (Unpublish is an UNBOUND action), changes it, adds the new conditions BEFORE removing the old ones (a failed add never
  leaves a rule with none), publishes it again (bound, async; a publish still running after 10 minutes is reported, the
  platform finishes it) and reads everything back. A rule is never deleted: undo of a create turns it off. Condition
  rows ARE deleted when a list is replaced, by the ids and version tags read before the prompt, and logged by id
  (RULED Dylan 11/16/26, review F2: condition rows are the rule's definition, not records). A change while the prompt is
  open stops the apply before any write. An unpublish still pending after 5 minutes, or a read-back that fails after a
  part-way failure, says so and how to turn the rule back on. A rule reading "publishing" is refused at plan and apply.
  The guard's prompt names the rule and every condition it ends with. Plans proved live (reads only) in Donor App Dev
  and the Donor App on 11/16. Tests `duperule.test.js` (20), mutation pass 20 of 20; C1 review
  `reviews/2026-11-16_duperule/` (Codex seat empty, out of credits; confined Claude seat: 13 findings, 11 fixed or
  resolved, F2 ruled, F10 unverified).
- **1.11.35** (2026-11-16, task #6j2wwwQC67Cf9vcr, review item R-1309)
  A flow update that Dataverse refuses on its version check although nothing had moved is now written once more.
  Live 11/16 (Dylan, recovery flow f3fff7dc '[Function] Get Program Director ID', plans 20261116-104408-21ba32fd and
  20261116-105853-28a8a380): an actions-only change of an ON flow came back 0x80060882 twice while the flow's version,
  definition and modifiedon (8/22/2023) never moved, and the engine reported "the component changed between the check and
  the write", which was false (F-1032 on 10/22, Dev flow 0ff3b2e0, the same). A flow update still sends the exact tag
  first. On that refusal the engine re-reads the flow, and only when the tag it sent, the definition, the state, the owner
  and the trigger subscription are ALL unchanged does it send the same body once more with `If-Match: *`, through the same
  timeout handling, with a note on the row. A real save meanwhile moves one of them and stays a refusal; a re-registered
  trigger still reads PARTLY WRITTEN; a retry that is refused too gets its own outcome, never "the component changed".
  Views, forms, sitemaps, web resources, deletes and hand-overs are unchanged. Accepted residual (Dylan 11/16, review
  F1): the retry itself carries no version check, so a save landing in the one round trip between the no-move re-read and
  the retry would be overwritten, the same gap 1.11.33 accepted for on/off. The fake gains `refuseExactTag` (red first,
  as live); `component.test.js` +5 tests (one from the C1 review: a retry that times out, an unreadable re-read; the
  review also moved the row's note after the retry, F2); suite 1,030 pass / 0 fail (1 skip), guard self-test 247/247,
  real store unchanged; mutation pass `mutate_2026_11_16_flow_retry.js` 14 of 15 killed, the survivor equivalent (only a
  flow update reads the trigger subscription, so the no-move check already refuses a retry for any other component).
  Review: `Shared Dataverse Write/reviews/2026-11-16_r1309_flow_retry/` (internal).
- **1.11.33** (2026-11-11, task #6hxVMCcX9GMJP37J, review item R-1253)
  Turning an ON flow off no longer fails every time. The platform's own turn-off re-registers the flow's trigger
  subscription and moves its version before the version check, so the If-Match write came back 0x80060882 and the flow
  stayed on (Dylan 11/9, recovery flow 5be9e73d, plans 20261109-122421-8f962b9c and 20261109-122823-415ceda4), which also
  blocked the three-job trigger-change recipe (off, update, on). A state change (on / off) now writes with
  `If-Match: *` (the row must still exist, any version): it is idempotent, and its definition, state and owner are
  re-checked against the plan immediately before, as before. Definition updates, deletes and hand-overs (own) keep the
  exact tag. A revert that turns a flow back off or on goes the same way. The fake gains `offBumpsVersion` (red first:
  the off failed exactly as live); `component.test.js` +2 tests; suite 1,025 pass / 0 fail, real store unchanged;
  mutation pass `mutate_2026_11_11_flow_off.js` 4/4 killed.
- **1.11.34** (2026-11-11, guard loosening, its own PR; task #6hxVMF5f3wVv6wGJ, review items H-1258, H-1266)
  A shell redirect to a target the guard cannot read (a variable it cannot resolve, e.g. `> "$TEMP/plan_$f.txt"` in a
  plan loop), on a line that names the toolkit plugin or the engine's store, now ASKS instead of blocking: the inline-code
  ruling of 10/29 (an untraceable write asks) applied to the shell. It still BLOCKS when the target's own text names any
  piece of the store or the plugin (`.sbrm-dataverse`, `sbrm-toolkit`, `.claude/plugins`, `dataverse/guard|engine|config`)
  after the unreadable part, for any other write verb (cp, mv, tee) with an unreadable target, and for a redirect with no
  target. Both recorded commands (Dylan 11/9, installed 1.11.28) blocked on installed 1.11.32 and ask on staging; the
  parity row "a redirect to an unknown target on a line naming the plugin" is a named block-to-ask flip (`ASK_FLIPS`).
  `guard_next.test.js` +1 test (red first), suite 1,023 pass / 0 fail, guard self-test 247/247, real store unchanged;
  `replay_shadow --allowed`: 0 of 337 newly stopped; mutation pass `mutate_2026_11_11_redirect_ask.js` 6/6 killed.
- **1.11.32** (2026-11-10, guard loosening, its own PR; task #6hxGVRG4fchwX7Xr, review items H-1271, R-1238, R-1239)
  Three guard false positives fixed in `guard_next.js`, each red first in `guard_next.test.js`, each recorded command
  replayed through the installed 1.11.30 guard and bisected first (`guard_replays/2026-11-10_review/`). **D-1823**
  (Kayleen 11/3): a find of home whose every printed name passed a key-proof test (the recorded line: four `-name` tests
  in an OR, `-not -path`) may feed, through xargs or parallel, a command that only REPORTS on each path and prints no
  content (ls without -R, stat, file, wc, du, basename, dirname, realpath, readlink); the names it gets cannot be the
  key. A content reader (cat, grep, cp), a recursive ls, a word the guard cannot read, `-exec`, or a find that is not
  key-proof still block. **H-1271** (Kayleen 11/9, and the same shape twice in her line): BSD sed's in-place form puts an
  empty backup suffix before the script (`sed -i '' 's/a/b/' SKILL.md`); the guard read that empty word as the script and
  blocked a plain-word edit of her own skill file as a prompt-answering hook. The empty suffix is now skipped (the GNU
  form was already read right), for the safety check and for the write target alike; every unsafe sed shape (a hook
  word, `-e`, `y`, the e flag) still blocks. **R-1239** (Dylan 11/9; R-1238 is its shadow row): his two seds passed; the
  block was `cp` of a backup he had just made back over a skill file, content the guard cannot read. A copy or move
  (cp, mv, copy-item, move-item, install) of unreadable content into a skill file now ASKS, naming the file (the
  inline-code ruling of 10/29: an untraceable write asks); a redirect of unreadable content into one, and any copy into
  settings or a hooks file, still block. Not in it: H-1258 / H-1266 (a variable-named redirect on a line naming the
  plugin, pooled as #6hxVMF5f3wVv6wGJ).

- **1.11.31** (2026-11-10, pooled release; tasks #6hpqgr7QP88Pj9gr, #6hxFqHHhxvR2MCcr, #6hwc9wWg4RmF7J3J; Dylan 10/21/26: "Why cant we just do this through the toolkit?") **A server
  job's Dataverse identity through the write path.** Two new admin kinds, so the application user and the narrow role
  a job on the SBRM server signs in with land in the Write Log (on 10/21 the Mail Sorting Guide's were made by hand in
  the admin center). `kind: "appuser"` creates an application user from an Entra client id (root business unit unless
  one is named), or switches one off or on; never switched off here: one holding a Microsoft (managed) role; undo of a
  create switches it off, nothing is deleted. `kind: "securityrole"` creates a `#_ ` role from an explicit list (table,
  access, depth), each privilege resolved from the table's metadata with its depth checked; Read unless the job says
  `"writes": true`; never create/write/delete/assign/share at organization depth, never anything but read on the
  security and code tables (roles, users, teams, business units, field security, solutions, flows, plug-ins, web
  resources, environment variables, connection references, the Write Log); the read-back allows exactly the asked-for
  privileges plus the baseline Dataverse gives every new role (read before the add); undo deletes the role while nobody
  holds it (any copy, any person, application user or team) and its privileges are unchanged. `kind: "role"` rows may
  name an application user by `app_user` (its client id). Write connection: `createAppUser`, `setUserDisabled`,
  `createRole`, `addRolePrivileges`, `deleteRole`, each on a fixed path with a body built from checked values
  (`identityCall`). The approval prompt names the client id and business unit, or the role and every privilege. Facts
  read live 11/9/26 (`probe_appuser_role.py`, HGS, the 10/21 reference): the app user row's shape, the unbound
  `RetrieveRolePrivilegesRole(RoleId=)` (the bound form 404s), the 9-privilege baseline. Not yet seen live: an
  application user created through the API (the first apply is that test). **Review C1** (one Codex seat, run
  20261109-121738-2cdbf1, receipt `reviews/2026-11-09_toolkit_1_11_31/`): 12 findings, 9 fixed test-first (apply re-checks
  an app user's client id and a role's name; revert only undoes a switch that landed, and only on the user it made;
  Microsoft roles through teams protect too; holders, Microsoft roles and a taken name are read again AFTER the Yes;
  a fresh role's baseline must be in the known list, read live 11/9; a create whose answer is lost is found by name and
  logged), 2 refuted (a role is an app definition, not a record; an edited plan file never reaches the module), and F9
  RULED by Dylan 11/9: keep Dataverse's SharePoint Create/Write baseline and disclose it (plan summary and prompt).
  Tests: `appuser.test.js` 20, `securityrole.test.js` 20, role.test.js +5, approval.test.js +1, cli_app.test.js +2;
  fake `fake_identity.js`. Suite 1009 (1008 + 1 skip); `mutate_1_11_31.js` 85 of 85. **Also in this pool (11/10/26):**
  **Revert restores only the fields the plan sent** (task #6hxFqHHhxvR2MCcr, the 1.11.30 review's F4 in general,
  pre-existing for every component set): a component update's log row now carries `sent_fields`, and reverting it puts
  back those fields alone, so an unsent field another writer saved between the publish and the read-back (which sits in
  `row.after`, and which the whole-definition hash still matches) is kept; an entry logged before 1.11.31 has no
  `sent_fields` and restores every field as before; a field the set does not have is never sent. **Review C1** (one
  Codex seat, run 20261110-102244-2e8356, receipt `reviews/2026-11-10_toolkit_1_11_31_f4/`): 4 findings, 3 fixed
  test-first (a name goes back only when the change RENAMED, never on log evidence alone; a `sent_fields` that is there
  but not a list is refused, never read as the legacy full restore; logged sections cannot shrink a recorded restore), 1
  refuted by ruling (app-part deletes are admin). Test-first, `component_revert_fields.test.js` 11 (3 + 3 red first);
  `mutate_1_11_31b.js` 10 of 10. **The bookstack skill names the wiki's
  administrators** (task #6hwc9wWg4RmF7J3J; Dylan 11/6/26: "we administer the wiki"): server administration, roles,
  permissions and new departments or notebooks route to Dylan Gross and Daian Martinez, not to Tim, and the skill says how
  department access is wired (a department role is tied to Teams teams by Entra group id and granted on first sign-in).
  Release clone: suite 1015 (1014 + 1 skip), guard self-test 248, store unchanged.

- **1.11.30** (2026-11-09, pooled engine fixes; tasks #6hrx9hX48jvgWh9J,
  #6hxFVrXF6M24mVJJ, #6hwXVXHPvrvGcp7r) **Rename an app component.** A flow, view or form update takes
  `definition.name` (the new name; one line, 100 characters, a view 200, read live 11/9/26). It stays outside the hashed
  definition, so every earlier snapshot and log entry still matches. The plan shows `Name: 'old' -> 'new'` as its own
  section `name` (intent lists it), refuses a name another component of that kind already has on the same table (a form
  also of the same type; an unreadable check refuses), and apply re-checks the live name and the clash. The read-back
  compares the name; revert renames back only while it still has the name the plan gave; `proven_in` counts a dev
  rename only with the same new name. **Dashboards** (a form with objecttypecode `none`, read live 11/9/26) now plan at
  all: no table fields to check, no table-wide draft read, published by their own id (`publishXml` gains
  `dashboards`). **A timed-out component write is reconciled** (1.11.28 review F3): as for records, the write is never
  re-sent; it is re-read every 10 s for up to 2 minutes (a view, form, sitemap or web resource in its unpublished
  layer, a create by its name, a state change by its state, a delete by its absence). Landed = published and read back
  with a note; else failed (may still land) or not known, with no after-state logged, so revert refuses it. Tests
  first: `component_rename.test.js` 17, `component_timeout.test.js` 11; the fake gained `timeoutOnWrite` and
  `unpublishedUntilPublish`. **Review C1** (one Codex seat, run 20261109-085041-797262), six findings fixed test-first in
  `component_review_1_11_30.test.js`: a pending (unpublished) rename now counts as a draft (F1); the rename's clash is
  checked again after the approval (F2); edits saved on the table during a timeout's re-reads are not published along
  (the change is left saved, unpublished, and said so, F3); reverting a rename-only change sends the name alone (F4); a
  write that went through but could not be read back is `read-back failed`, never `failed` (F5); apply works out what to
  publish itself, never from the plan file (F6). Suite 963 (962 + 1 skip), self-test 247 staged / 248 on the release
  tree, store unchanged; `mutate_1_11_30.js` 41 of 41.

- **1.11.29** (2026-11-09, guard loosening, its own PR; tasks #6hrwWxvc2vpXWVRr, #6hvcqw8x8G3RGxHJ, #6hxFWFcCh7j86QGJ) Four guard
  false positives fixed, each red first in `guard_next.test.js`. **H-1182**: curl's body flags (`-d`, the data flags,
  the JSON flag, upload, form, the combined short form) count as a write only on a segment that runs an HTTP client
  (curl, wget, httpie, xh, curlie, wherever it sits in the segment: `xargs curl` still counts); a script's own JSON
  output flag beside a TDS read naming the host no longer reads as "a raw writing HTTP call at Dataverse". **H-1155**:
  an ANDed `-type` / `-xtype` admitting neither a regular file nor a link is key-proof in a find of home (the key is a
  regular file), so a directory listing narrowed by `-path` passes; `-type f`, `-type l` and a list holding either
  stay neutral. **R-1203**: `find` with `-maxdepth 0` on every `-maxdepth` given lists only its starting points and
  passes; an action (`-exec`) or a downstream reader still blocks. Not in it: a `-path` pattern judged against the
  key's real path (a bare `-path` find of home still blocks), and D-1823, whose exact recorded command must be
  replayed first. **R-1231** (added 11/9/26, task #6hxFWFcCh7j86QGJ): `claude plugin disable|uninstall|remove|rm` (and
  `marketplace remove|rm`) of a plugin that is NOT the toolkit passes; it still blocks when a named plugin or marketplace
  carries "sbrm" (any case, a renamed dev copy too), when no plugin is named, on `--all`, or when any name or `--scope`
  value is not a literal the guard can read. A passing name falls through to the rest of the `claude` checks
  (`--settings`, `--plugin-dir`). Evidence for the whole PR (11/9): suite 929 (928 + 1 skip), self-test 247, store
  unchanged; `mutate_1_11_29.js` 16 of 16 (the eight 11/8 mutants + eight R-1231); `replay_shadow.js --allowed` 0 of 307
  newly stopped; the recorded H-1155 / H-1182 / R-1203 commands replay `allow` (`guard_replays\replay_staged_2026-11-08.js`)
  and the recorded R-1231 command is a test case.

- **1.11.28** (2026-11-06, task #6hwP6PqfgwVp7gWr) **Form scripts: a component job can change a text web
  resource (Dylan 11/5/26: "add script support to the toolkit").** New set `webresourceset`, mode `update` only, for
  JavaScript, HTML, CSS and XML web resources (an image, or a new or deleted web resource, stays the maker portal's).
  `snapshot` saves the decoded file beside the definition to edit; the job carries the edited bytes as canonical
  base64. The plan shows the changed lines with their line numbers and indentation (a line-ending change is one line,
  never the whole file) and **Loaded by** (the forms whose definition names it); changing the content is admin with a
  "Can't be fully undone" line, a description alone is develop. Apply PATCHes with If-Match, publishes THAT web
  resource only (PublishXml `<webresources>`), re-reads until the publish shows through, and logs the full content
  before and after; revert puts it back. Drafts (unpublished maker-portal edits) refuse the plan as for forms.
  Shapes read live first in the Sober Living app (11/6: base64 of the file's exact bytes, CRLF kept,
  RetrieveUnpublishedMultiple and `contains(formxml, ...)` both answer). Tests first: 15 module tests
  (`component_webresource.test.js`) + 1 through the CLI; existing component hashes unchanged. Review C1 (one Codex
  seat, run 20261106-093509-293ab2): 6 findings; fixed test-first: changed lines are shown whole, never clipped (F1),
  an unpublished display-name edit counts as a draft (F2), binary content can never normalise equal to text (F5);
  refuted: a type change after the plan (F4: the type cannot be updated, read live) and per-column component revert
  (F6: that rule is the records revert); a timed-out component write that lands is not reconciled (F3) is pre-existing
  for every component set and pooled for the next release. Mutation pass 19 of 19.

- **1.11.27** (2026-11-05) **The `dataverse` skill points donor-app work at the
  shared context (DESIGN ⚖3 of `Donor App Shared Context`, cutover 11/3/26).** One paragraph: where a clone of
  `sbrm-org/donor-app-context` exists, run `ctx start` before a donor-app job and save what is learned as an entry.
  Text only; no engine change.
- **1.11.27** (2026-11-05) **A records job may bind a DIFFERENT arm of one
  polymorphic lookup on each row (D-1052, D-1054).** A donor batch with some gifts' donors as contacts and others as
  accounts was refused whole ("msnfp_customerid_contact@odata.bind and msnfp_customerid_account@odata.bind both set
  Donor") because `resolveColumns` checked the union of body keys across the job; both hits on 10/9 were split into a
  contact job and an account job (an extra plan and an extra approval each). Now two lookup keys for one column share
  it across the job, and the refusal is per ROW: a row that sets both arms is still refused, naming the row (CONTRACT.md
  "both arms of a polymorphic lookup in one body"). A plain column and a lookup never share a column. The consumers
  already work per row and per key: the plan's changes, apply's re-check and read-back (one read key,
  `_<attr>_value`, for every arm), and revert (the undo of a mixed job clears each row's own arm, itself a mixed job).
  Tests first (4 new: plan on msnfp_transactions, apply, revert, the same-row refusal inside a mixed job; the fake's
  gift table now carries its two Donor arms); both mutants (the old job-wide refusal; no per-row check) killed. Engine
  suite 886 (885 pass, 1 skipped), guard self-test 247.
  **Also in this release: an approval line on an OLDER toolkit version folder's engine is told the guard's own line
  (D-1444, D-1565, D-1637).** A long-lived session's skill folder lags the guard it runs under (1.11.13 path under a
  1.11.16 guard, 1.11.16 under 1.11.25), and the refusal printed "<this plugin>", so the person's Claude had to guess
  (each recovered within minutes by re-planning). Still refused, nothing newly allowed: when the line is exactly the
  approval form apart from the folder, the reason now names the folder as older than the guard and gives the same line
  on the guard's own engine (`guard_next.js` `otherFolderEngine`). A chained or otherwise malformed line, or an engine
  outside the toolkit's plugin folders, keeps the general reason. SKILL.md step 5: run the line the guard gives.
  Test-first in `guard_next.test.js` (apply and resolve on an old folder; the own engine still asks; chained and
  look-alike get no corrected line); mutant killed; `replay_shadow.js --allowed` 247 rows, 0 newly stopped.
  **Also: one event that can never send no longer holds a machine's queue, and the review says when check-ins stop
  (D-1255, D-1352, D-1482; Daian, 10/23-10/29).** Her check-ins stopped reaching the tables after 10/23 while her
  donor-app and HGS events kept arriving: `flush` sends in name order and stopped at the first failure, and
  `machine--` check-ins sort after `donorapp--` / `hgs--`, so one bad check-in at their head would hold every later one
  (the hypothesis; her machine was not read). Now a failure is probed against the NEXT file: if that one sends, the
  failure is the file's own, the queue goes on and a try is counted (`events/tries.json`); three such tries move it to
  `events/parked/`, kept on the machine and listed by the health check ("Set aside on this machine"); if the next one
  fails too, or there is none, the app is unreachable and the queue stops with nothing counted, as before. A run whose
  own event was skipped no longer says "Recorded". The review's Toolkit block now says how old a check-in is
  ("checked 10/8 9:00 AM (6 days ago)"), flags a person whose check-ins stopped while their other events arrive
  (`WARN check-ins not arriving`, brief: `CHECK-INS NOT ARRIVING`), and drops a host name with nothing at all in 7
  days while the person has another live machine (Mac.localdomain). Tests first: `events_flush.test.js` (4: not
  blocking, parking after 3, outage stops and counts nothing, a lone failure stops), 3 review cases; the outage-stop
  mutant killed. Engine suite 894 (893 pass, 1 skipped), guard self-test 247, real store unchanged.
- **1.11.27** (2026-11-05) **A date with a time sent into a date-only column is
  refused at plan, not by Dataverse after the approval (D-1874).** Daian's gift batch (11/4) sent its Batch Date as
  `2026-11-04T08:00:00Z`; Batch Date is a TRUE date-only column (no time zone), the plan passed it, and Dataverse
  refused the write ("Cannot convert ... to Edm.Date"): an approval spent and an "applied with problems" row for a
  write that could not land. Now a true date-only column takes a bare `YYYY-MM-DD`; midnight UTC names its day (no zone
  to shift it) and is sent as that bare date; any other time refuses the job, naming the row, the column and the form
  ("Batch Date takes a date only, like 2026-11-04"). A user-local date-only column (a gift's book date) still takes local
  midnight, unchanged. The closed-year tests used the fake's true date-only Birthday as their stand-in book date; they now
  use a user-local Book Date, as the real guarded column is. Tests first (4 in `resolve.test.js`).
  **Also: a published view, form or sitemap is read back once the publish shows through (F-1171, F-1173).** On Donor App
  Dev (11/5) a form relabel and its reverse both logged "read-back mismatch, 0 done" while the live form held exactly
  what was sent: the read right after PublishXml still returned the form as it was before, and the plan's stale
  after-state then made its own revert refuse. The read-back now re-reads a published component until it matches, up to
  6 tries 3 s apart; the settled read is the logged after-state; one that never matches is still a mismatch. Test with a
  publish-lag fake (lagging, no lag = no wait, never settling = a bounded wait then a mismatch).
  **Also: a trigger change on a flow that is ON is refused; a write that half-landed says so (10/31, recovery flow
  5be9e73d).** Dataverse re-registers the live trigger as part of the save, which moves the flow's version, so the
  definition write was refused while the NEW trigger was already live, and the apply said "nothing was written". Plan and
  apply (the flow may be turned on since the plan) now refuse a trigger change on an ON flow: turn it off, update, turn it
  on, three jobs. As a backstop, a refused flow write whose trigger subscription was re-registered after the write started
  reports "PARTLY WRITTEN: the live trigger changed, the saved definition did not". An actions-only change on an ON flow
  is unchanged. Tests: plan refusal, apply refusal after the flow was turned on, the off-flow change still applies, the
  backstop and its control; the stale-subscription test now uses an actions change and scope drift.
  **Review fixes (C1, one Codex seat, `reviews/2026-11-05_toolkit_1_11_27`; 9 findings: 5 confirmed and fixed, 3
  refuted on rulings, 1 ruled by Dylan).** (F1) a lookup's target check is cached per column and bind, so a second row
  pointing the account arm at the same `/contacts(...)` the first row's contact arm used is refused at plan, not at the
  write. (F2) a failing event is probed against up to 5 later files, so two bad files in a row no longer stop the queue;
  each failure before the first send counts a try. (F6) CHECK-INS NOT ARRIVING is checked before the 14-day machine window,
  so the flag no longer vanishes once a stoppage outlasts it. (F7, F8) the flow backstop reads the trigger subscription
  just before the write and again after the refusal and compares the two (no clock): changed = PARTLY WRITTEN; either read
  failing = "NOT KNOWN whether the live trigger changed", never "nothing was written". (F5, ruled 11/5) midnight UTC on a
  true date-only column is converted to its day, as above. Each test-first.
  Mutation pass: `mutate_1_11_27.js`, 19 of 19 killed. Engine suite 906 (905 pass, 1 skipped), guard self-test 247, real
  store unchanged.
- **1.11.26** (2026-10-29) **Inline code (python -c, node -e, a heredoc into python) is read the way the code builds
  its paths, and a write the guard cannot trace ASKS instead of blocking (H-1086, H-1102; inline-code review, ruled
  10/29/26).** The reader now follows a name bound once (`p = '<path>'`, `const a = ..., p = ...`), the home and temp
  folders (`os.path.expanduser('~')`, `os.homedir()`, `Path.home()`, `os.environ['TEMP']`), the path and os modules
  under another name (`p = require('path')`, `import os.path as osp`), and a join whose every part is known
  (`os.path.join`, `path.join`, `Path / 'x'`, `a + b`, an f-string or template), joined as the language joins it (an
  absolute later part wins). Text joined after a known folder (`f"{D}/{k}.txt"`) is judged by that folder; a
  `path.join` with an unknown part is not. A list's `.remove`, a dict's `.copy` and a string's `.replace` are text work,
  not file calls, unless called on a file module or a pathlib object. Opening a file in the store's settings folder,
  even to read, is the signing key whether the path is a literal or joined. **Dylan's ruling ("ask"):** a write whose
  target the guard cannot trace, in code that names the store or the plugin, now gets Claude Code's prompt saying the
  guard could not tell where it writes (before: blocked, C2); a literal or resolved write into a protected place still
  blocks, and an ask never hides a later block. C2 is unchanged for shell lines. **Accepted residual:** a path built
  at run time to get past the guard passes; the reader catches honest mistakes, not evasion. Replays: the 32 review
  cases (every false-positive shape allows, every literal threat blocks, 11 threat shapes that passed now block);
  H-1086's recorded call allows; `replay_shadow.js --allowed` 227 rows, 0 newly stopped. Checks: engine suite 882,
  guard self-test 247, `mutate_1_11_26.js`.
- **1.11.25** (2026-10-28) **A form change that landed is no longer reported "not written" over one label (H-1016).**
  Live 10/18 (plan 20261018-092942-6cd38bd9, HGS guest form): the form saved and published with its new field, but the
  new cell's label read back as the field's display name ("Monthly Income", sent "Income (Monthly)"), and the whole
  formxml compare logged "0 written, 1 not written". Now, when the read-back formxml differs from what was sent ONLY
  in label texts and the save landed (the read-back is not the form as it was before), the outcome is "written" and a
  note names each label that came back different ("Income (Monthly)" came back "Monthly Income"). A plan that changed
  only labels and read back unchanged, or any other difference, is still a read-back mismatch
  (`lib/component.js` `labelOnlyDifference`). Why Dataverse changed that label is not known (untested: it may serve a
  cell's label from the field's stored display name). Checks: component tests 68, `mutate_1_11_25.js` 5 of 5.
- **1.11.24** (2026-10-28) **Three guard false positives fixed, one older hole closed, and the shadow lines say which
  model decided.** (1) **H-1081** (a Todoist close blocked as "the Dataverse CLI with the unknown option -"): the old
  whole-text CLI rule still ran before the parse, read "Memory System (" in the quoted note as a shell-out call, then
  scanned the note for the CLI word. The CLI is now judged per parsed command: a script run on data (`python
  todoist_api.py ...`) and a pure printer or searcher (echo, printf, grep, rg, Write-Output, Select-String) hand their
  words to no shell, so those are data; a shell handed a string, inline code, `$( )`, a heredoc into a shell, awk, sed
  and git keep the old read, and a line the parser cannot read keeps the whole-text rule (`guard_next.js` `cliRuns`).
  (2) **H-1093 / H-1095** (a `sed -i '18s/a/b/'` on a skill file blocked as a prompt hook): the skill-file sed check
  now reads a numeric line address, N or N,M, before an s///; a pattern, negated, stepped or `$` address still fails
  closed (`sedSubsOnly`). (3) **D-1388** (a name-only find of home blocked once it carried `-not -path`): the find
  expression is now read as logic. It passes when every name it can print has passed a `-name`/`-iname` test that
  cannot match the key's file name, so an ANDed exclusion (`-not -path`, `! -name`, `-prune` with an explicit `-print`)
  passes. The same read closes an older hole: an `-o` branch with no name test (`-iname "*.md" -o -type f`) passed and
  listed everything; it is now a home sweep. Any action but `-print`/`-print0`, an unknown word or an unbalanced
  parenthesis fails closed (`findListsNamesOnly`). (4) **Shadow wording**: since the 1.11.14 cut-over the NEXT model
  decides and the old one watches, but a shadow event still said "Old (decided)" and the review's line read backwards.
  The detail now reads "Next (decided)" / "Old (watching only)", the headline adds "(ran; only the old model would
  have stopped it)" or "(stopped; the old model would have let it run)", and the review line reads "N ran that the old
  model would have stopped, M stopped that the old model would have allowed". The "[old x / next y]" prefix the review
  counts by is unchanged (`lib/shadow.js`, `lib/review.js`). Checks: suite 878 (877 + 1 skip), self-test 247, mutation
  pass 18 of 18, the saved H-1081/H-1093/D-1388 calls allow on staging, and 210 of 210 recorded calls the deciding
  model allowed still allow.
- **1.11.23** (2026-10-25) **A new view no longer reads back as a "mismatch"; a new table's first column gets a short
  retry; the guard's no-node fallback holds without `grep` and sees through escaped names.** (1) **View create**
  (live 10/23, plan 20261023-165142-37da2ab6): saving a NEW view, Dataverse adds `savedqueryid="<its id>"` to the root
  `<fetch>`, so a correct view came back "applied with problems: read-back mismatch (fetchxml)". The read-back now drops
  that one attribute when it names THIS view (any other id still differs); the restore-point hash is unchanged, so
  plans made on 1.11.20 still match (`lib/component.js` `readBackField`). (2) **First column after a new table** (live
  10/23, plan 20261023-163957-2ef0f3aa): the new table answered a read, yet its first column POST failed "An unexpected
  error occurred."; a re-plan finished it. For a create (a column, key or lookup) on a table the SAME apply created, that
  error is now retried, 10 s apart up to 6 times; before each send a strong re-read must CONFIRM it is absent ("not
  found"): if it is there it is recorded as landed, and if the re-read fails or finds it there but different, nothing
  is sent again and the step says to make a new plan. A retry that times out gets the usual 2-minute timeout check,
  and the last retry is re-read too. Anywhere else the error still fails the step (`lib/schema.js` `createdHere`,
  `landedOrAbsent`). (3) **JOBS.md** says what a view's `other` section holds (the `jump` column,
  `select`, `icon`, `preview`, the row's name/id). (4) **The guard's no-node fallback** (review findings F1 + F2 of
  1.11.20, both older than it): its Dataverse match ran through `grep`, so a machine with neither node nor grep allowed
  every call; and it matched the raw JSON, so a tool name spelled with `\u` escapes slipped past. It now matches with
  bash builtins, on the input as sent and with `\u00XX` decoded; classification still reads the raw input, and a tool
  name that is MCP only once decoded is ALSO held to the MCP rule, so it can only block more than before.
- **1.11.22** (2026-10-25) **perfect-wiki skill retired.** PerfectWiki was cancelled 10/14/26; BookStack (the bookstack skill) is the wiki. The old skill still answered "the wiki" and could route a request to a dead service. No Dataverse change.

- **1.11.21** (2026-10-25) **Skills say what actually landed.** The dataverse skill now quotes the engine's outcome line and every `!!` row as printed, and stops further applies in that session until a `!!` is reported (Dylan's ruling). documenso checks stored recipients against the request's source before distribute and holds the send on a mismatch; sbrm-notion reads a write back without the connector's cached fetch and, for a correction, searches for the old value; bookstack re-reads a page after create/update and names anything the filter stripped. Skill text only; engine unchanged. From the Skill Read-Back Audit (Dylan's workspace).

- **1.11.20** (2026-10-25) **The guard hook costs about half as much on every tool call.** The guard runs before every
  Bash, PowerShell, Write, Edit, Read, Grep and MCP call. Its launcher (`guard/run.sh`) started helper processes
  (`cat`, `dirname`, two `$(...)` subshells to find node, a pipe), each ~50-100 ms on Windows, so it took 400-650 ms
  around a guard that decides in ~100 ms. The happy path is now bash builtins + node only: the input is read with
  `read`, the folder taken from the script's own path, node found with `hash`, and the input handed over as a
  here-string. Measured on Windows: ~400 ms -> ~200 ms per call. The guard itself, its decisions and the no-node
  fallback are unchanged (macOS's bash 3.2 has no `BASH_CMDS`, so it keeps the old node search). Evidence: 401 real
  tool calls from 30 days of transcripts (200 naming Dataverse or the toolkit) gave the same exit code, output and
  message through the old and new launcher; two new launcher tests (with PATH cut to node's folder a raw write still
  blocks, where the old launcher let it through; a 300 KB Write arrives whole).
- **1.11.19** (2026-10-23) **A Write Log entry over 1 MB lands; an expired approval says when its ticket was made;
  two guard false positives fixed.** (1) **The Write Log row is capped** (D-1174, 10/17: an import's 1,314,762-character
  entry was refused by Dataverse's 1,048,576 limit, parked, and retried unchanged forever). Over 1,000,000 characters the
  row drops the per-row lines and keeps in its JSON only what undo reads (each row's name, id, outcome and note, with the
  changes for an update or the after-image for a create), so undo still works from it; still over, each NEW value over
  2,000 characters is kept as its SHA-256 (undo writes back only old values, and the hash still shows a later change);
  when even that does not fit, the entry is **split across Write Log rows** (ruled 10/23, Dylan: "Split into rows"):
  the row for the plan id holds the heading and part 1, rows `<plan id>-p2` to `-pN` the rest (outcome `log part`, no
  counts, so the review does not count them as writes), parts written before the first row so undo never meets a half
  entry, and undo joins them, refusing with the part named if one is missing or from another plan. Past 20 parts
  (about 18 MB) it keeps ids and outcomes and undo points at the writer's local log, which always keeps everything;
  past that, the counts alone, always under the limit. The
  plan's own fields (reason, headline, name) are clipped in every step, so they never push out what undo needs. A
  row parked by an earlier version is trimmed the same way when it is retried, so the 10/17 row lands at the next Donor
  App apply or health check (`lib/log.js` `fitForRow`, `lib/revert.js`). (2) **"Approval expired" carries the ticket's
  times** (three cases 10/22-10/23 refused seconds after the ask; the engine deletes the ticket, so nothing was left to
  read): the refusal now says when the ticket was made, when it was checked and how far apart, never the signature
  (`lib/ticket.js`, `dataverse-write.js`). (3) **Guard false positives** (`guard/guard_next.js`): F-1076, a chained string
  `.replace("|", "/").replace(...)` in inline Python was read as renaming the drive root (the receiver rule took the
  ")" closing the first call's arguments, or a call's own "(", for one wrapping a literal; a wrapped literal,
  Path("/").replace, is still judged), and, found by the review, a Path rename or replace now has its DESTINATION
  judged too (only the source was, so a rename INTO the store passed this check; a receiver is a path only inside
  `Path(...)`, a bare or parenthesized string literal is text, and a `.replace(` argument counts when the receiver is
  `Path(...)`, `os` or `shutil`, or an unknown object in pathlib code), and a path passed BY KEYWORD
  (`os.replace(src, dst=...)`, `Path(x).replace(target=...)`, `shutil.move(dst=...)`, `open(file=..., mode="w")`,
  `os.makedirs(name=...)`) is judged like a positional one, by role, so a copy's source is read, not written, and an
  `open`'s write mode is read from the call itself, not a 300-character window, a mode held in a variable counts as a
  possible write, and a raw-string mode (`r'r'`) is a literal (keyword paths and variable modes were not judged before
  this release either); **also found by the review, a real hole since
  1.11.14**: the deciding guard folded every variable name to lowercase, but Bash's names are case-sensitive, so
  `A=/safe; ... > "$a<a path into the store>"` was judged as /safe while Bash wrote into the store. POSIX names are now
  exact (assignments, reads and the built-in HOME, TMP, PWD names); PowerShell and cmd stay case-blind; and an `unset`
  variable is unknown again, never its earlier value (`A=/safe; unset A; ... > "$A<store path>"` passed). D-1273, a redirect under
  CLAUDE_JOB_DIR, the job folder Claude Code gives a background session, was an unknown target on a line naming the
  plugin: that one name, spelled exactly, now resolves from the hook's own environment unless the line sets it (any
  other variable stays unknown). Tests in `revert.test.js`, `ticket.test.js`, `approval.test.js`, `guard_next.test.js`;
  the fake now enforces Dataverse's entry limit. Reviewed blind by Codex (C1, a round per fix). Suite 854 (853 + 1
  skip), self-test 247, mutation pass 50 of 50 (`mutate_1_11_19.js` in the project folder).
- **1.11.18** (2026-10-23) **A record write is no longer called failed on an answer it did not check.** (1) **A
  timed-out write is re-read** (D-1240, Daian 10/21: a gift's update hit the CLI's 120 s client timeout and was logged
  not written, but the change was on the record). The engine now never sends a timed-out request again; it re-reads
  the row's planned columns every 10 s for up to 2 minutes: all at the plan's values = written, with a note in the log;
  otherwise failed, saying it may still land and to read the record before running it again (or, when the last re-read
  could not be made, that whether it landed is not known). A write that WENT THROUGH but whose read-back timed out is
  judged by its re-read (a mismatch stays a mismatch), and one never read back is `read-back failed`, not failed (the
  log's and the console's totals say how many went through unverified). The two minutes are wall time too: after the wait that crosses them comes one final re-read, then no more. A
  create whose id came back keeps it whatever fails after; a timed-out create with no id fails with "check before
  running it again" (a second create would make a duplicate). (2) **A
  moved version stamp is re-checked** (Daian 10/13 and 10/15: a donor's address update refused as
  "the record changed between the check and the write" right after her gift moved the giving totals, with no audited
  change). On that refusal the row is re-checked as apply's first step does: if the planned columns still equal the
  plan's before-image it is written ONCE more with the fresh stamp, with a note; if they moved, the refusal stands and
  now says what moved. Record rows only (`lib/apply.js` `writeOne`); app changes, settings and merges are unchanged. The
  timeout test moved to `lib/cli.js` `isTimeout`, shared with the schema engine. Tests in `apply.test.js` (the fake's
  new `afterWrite` hook throws after a write lands). Reviewed blind by a second model family (Codex, 10/23, a round per
  fix); its eight findings on the new code are fixed above. Suite 836 (835 + 1 skip), self-test 247, mutation pass 17
  of 17 (`mutate_1_11_18.js` in the project folder).
- **1.11.17** (2026-10-23) **The persistent environment-variable rule, completed after an independent audit.** The
  deny list behind the rule (a session may store a lasting environment variable only under a harmless literal name)
  was the author's reasoning only. A non-Claude reviewer (Codex) audited it 10/22 for coverage; every one of its 22
  claims was then replayed through the real verdicts, and all 22 were allowed by 1.11.16. Fixed: (1) **names** that make
  a later Python, Git, zsh, OpenSSL, Perl or Ruby run load code or read config from elsewhere are now on the list
  (the Python module-path and start-up names, every Git variable, the askpass helper, the zsh start-up folder, the
  OpenSSL config). Dylan 10/22: code-loading names only, so a lasting text-encoding setting for Python stays allowed.
  (2) **Spellings**: the PowerShell short aliases for setting and creating an item on the environment drive, that drive
  written as its provider path, a backtick inside the command name, and spaces or quotes round the .NET method were
  all missed, because the check read the raw line, not the parsed command; the command's real target variable is now
  judged (`persistedName` in `guard/guard_next.js`). (3) **Start-up files**: a read-only declaration and an item
  created on the environment drive inside a start-up file are now read, and fish's per-snippet folder counts as a
  start-up file. `guard/guard.js` (`ENV_DENY`, the .NET form) and `guard/guard_next.js`; 25 block and 9 pass cases in
  `guard_next.test.js`, the audit kept with its replay script in the project's `guard_review/env_probe_2026-10-22`.
  Suite 822 (821 + 1 skip), self-test 247, mutation pass 16 of 16. Known, unchanged: writing the variable straight into
  the user's Environment registry key, and system-wide start-up files (both need rights a session does not have).
- **1.11.16** (2026-10-21) **A token request is no longer read as a Dataverse write.** Writing a read-only Dataverse
  client and an Entra token helper was refused as "a raw writing HTTP call at Dataverse" (R-1080, R-1082): their only
  POST is the client-credentials token request, whose URL sits in a constant (`LOGIN = "https://login.microsoftonline.com/..."`,
  then `.post(LOGIN.format(...))`). The rule read a write's target only from a URL written on its line, so it fell
  back to "a Dataverse address anywhere in the text + a write anywhere". Now each write line is judged on its own: its
  target from a URL on the line, else from the URL its named constant is assigned in the same text; a line aimed at
  another service does not count, and a line whose target still cannot be read keeps the fallback. That also closes a
  hole: before, any write aimed elsewhere switched the fallback off for the whole text, so a Graph POST let a Dataverse
  PATCH through a run-time variable pass; it now blocks. `guard/guard.js` (`targetsDataverse`, `WRITE_TARGET_ID`,
  `assignedUrls`), shared by both models; tests in `guard_next.test.js` (the two refused files must pass; a constant
  holding a Dataverse URL, a run-time PATCH beside the token POST, and the closed hole must block). Suite 789 (788 +
  1 skip), self-test 247, mutation pass 33 of 33.
- **1.11.15** (2026-10-21) **The browser is no longer frozen by another session's approval.** While an approval
  waited anywhere on the machine, every screen tool was blocked in every session, the Chrome tool included, and for up
  to ten minutes after a No (the ticket's life). 1.11.14 let screenshots and zoom through; the same morning a wait and
  clicks in Paychex and Azure tabs were still stopped by another session's prompt (R-1043, R-1044, R-1047, R-1048).
  Ruled 10/21 (Dylan: "we need to fix that chrome block because its really annoying"): the Chrome tool drives browser
  tabs only and cannot reach the terminal where Claude Code asks, so while an approval waits it is free, except a call
  that names Claude's own site (claude.ai, claude.com), where a Remote Control or claude.ai/code approval could be
  shown. Desktop mouse and keyboard tools still block while an approval waits. Residual, written down: a click carries
  only a tab number, so a tab already open on Claude's site is not seen. `guard/guard_next.js` (`browserTool`,
  `namesClaudeSite`); test in `guard_next.test.js` (every browser action passes while waiting; Claude's site blocks by
  navigate, a new tab, page script or typed text; a look-alike domain passes; desktop tools block).
- **1.11.14** (2026-10-21) **The guard cut-over: the redesigned guard now decides, and a record's owner can be
  set.** (1) `guard/guard.js`'s hook entry now asks `guard/guard_next.js` (the parsed-shell model, in shadow since
  1.11.10) for every decision; the old verdict watches for two weeks and every disagreement is recorded the other way
  round (`old` = the watcher, `next` = the decision made), so a regression shows in the morning review before anyone
  reports it. A crash in the next model fails closed. Its asks (adding a plugin, fork 5) reach Claude Code as a
  question with no approval ticket. Rollback is a release restoring the 1.11.13 entry lines. The self-test still runs
  the old verdict as the parity reference. (2) Four fixes the shadow found before the cut-over, each a call the old
  guard allowed and the next model would have stopped: a string literal in code counts as a CLI call only when it is
  command-shaped, the CLI word then a verb the CLI has (auth, org/env, api, erp, data, skill, mcp, install) or a flag
  (H-1028, a docstring opening with the product name; a label naming an app, 10/21); a string's `.replace(old, new)`
  is not a file move (D-1175, read as moving the drive root; method calls stay with the receiver rule, so
  `os.replace` into the store still blocks); a `sed -i` on a skill file passes when its script is nothing but plain
  `s///` commands that name no hook, permission or request, re-insert nothing (`&`, `\1`) and decode no escape
  (S-1005; any other sed, `-e`, `r`, `y`, an `e` or `w` flag, still fails closed); and while an approval waits, the
  browser tool may take a screenshot or zoom (F-1009, F-1011: a page screenshot was stopped because an apply was
  waiting in another session), while a click, key, typing, scrolling or any other screen tool still blocks. D-1184 (a
  names-only listing of the store's settings folder) stays blocked by ruling (Dylan 10/21: "Script it, rule
  stands"); the post-suite store check that needed it is now `run_suite.js` in the dev folder. (3) **An Owner lookup
  can be set** (R-1035, 10/20: every owner assignment was refused, both ways). `ownerid` is one navigation property
  onto the abstract owner table, which cannot be read or pointed at; the plan now takes `/systemusers(<id>)` or
  `/teams(<id>)`, checks the target exists in that table, and refuses a disabled user at plan time
  (`lib/resolve.js`, `lib/meta.js` `OWNER_SETS`). Revert finds which table the old owner is in (`ownerSetOf`), since
  the before image keeps only the id. Live read-only plans on Recovery 10/21 (nothing applied): a client's Case
  Manager to the SBRM Recovery team planned clean; a disabled user was refused with the new reason. Tests:
  `guard_next.test.js` +21 (the shadow's new stops verbatim, each beside the real thing its rule exists for),
  `shadow.test.js` (the hook decides with the next model, asks, the approval layer, a crash in the watcher),
  `resolve.test.js` +2 and `revert.test.js` +1 on an Owner column added to the fake; `nudge.test.js` now spawns Git
  Bash on Windows (a bare `bash` from PowerShell is the WSL stub). Suite 783 (782 + 1 skip), self-test 247; the
  mutation pass `guard_review/mutate_1_11_14.js` kills 27 of 27, and the 1.11.10 pass still 26 of 26; replay of every
  block recorded on Dylan's machine: 51 allow, the 3 real blocks still blocked.
- **1.11.13** (2026-10-19) **A new job kind, `role`: give or take a person's security role** (Dylan 10/17/26, "can
  we add role changes to toolkit?"). Admin only. Each row names ONE person by work email, ONE role by name, and add or
  remove; up to 25 rows a job. The plan picks the role's copy in the person's own business unit (every role has one
  per unit and a person can hold only theirs), reads their direct roles and the teams they are in (owner and Entra
  teams; access teams never give roles), and for every removal says either "Access continues through the team X"
  or "This ends their access", which is a new warning kind, **Ends access** (`lib/severity.js` `ends`; more of it at
  apply than at plan refuses the apply, like any warning that grew). Rulings 10/19/26: System Administrator and
  System Customizer are never given here (an admin gives them by hand) and only SBRM's own (unmanaged) roles are
  given; any role may be taken away except System Administrator from the last enabled person who holds it (app
  users do not count). Always refused: your own roles, and adding a role to a disabled account (taking one from a
  disabled account is tidy-up and allowed). A row that cannot go is left out with its reason. Apply re-reads every
  person, role copy and grant, then makes one association call per row (`lib/write.js` `grantRole` / `revokeRole`,
  a fixed `$ref` path on two GUIDs), each read back; revert is the opposite change while nothing has moved.
  Claude Code's prompt names each person, the role, and add or remove. A records job on `systemusers`, `roles` or
  `teams` now names the new kind. Why: the 10/17 direct-grants review found role grants changeable only in the
  Power Platform admin center, outside the Write Log. Tests: `engine/test/role.test.js` (22, red first) on
  `fake_role.js` (shapes read live from HGS and Recovery 10/19), `cli_app.test.js` (3), `write.test.js` (1); suite
  755 (754 + 1 skip); the mutation pass `guard_review/mutate_role.js` kills 33 of 33. Live read-only plans on HGS
  and Recovery 10/19 (nothing applied): the Men's unit copy picked for a Recovery user; a direct grant with no team
  behind it flagged Ends access; a Microsoft role and the planner's own row refused.
- **1.11.12** (2026-10-18, PR #16) **A text tool's `-d` no longer reads as a curl body flag.** When a request's URL sat in a
  variable, the HTTP rule blocked if a Dataverse host and any write-shaped flag appeared anywhere in the shell text,
  and the combined curl-flag spelling (`-sd`) also matched `uniq -d`, `cut -d` and `date -d` (D-1152, D-1154, Daian
  10/15: GETs of `file_download`'s signed URLs, then a duplicate check with `uniq -D`; old and next guard both
  blocked). Shell text only: a segment whose command is a plain text or file tool (uniq, cut, sort, date, grep, ls,
  ...) is set aside before the check, unless it holds `$(`, backticks, `<(`, `-exec` or `<<`. Tools that run commands
  or carry text into the next one (awk, sed, find, xargs, echo, cat, printf, tee, base64) are not set aside, the host
  is still looked for in the whole text, and code files being written keep the strict check. Tests:
  `engine/test/guard_false_positives.test.js` (4 must-pass, red first; 9 must-block), which guard_next.test.js
  reuses; a mutation pass (`guard_review/mutate_texttools.js`) kills 4 of 5 mutants (the survivor, code files kept
  strict, is defense in depth with no realistic input that differs).
  **The dataverse skill now says one apply at a time** (step 5). Two applies started together queue two prompts
  and the later approval expires: Dylan's five side-by-side resolves 10/14 lost three, and Daian's two applies
  started 1 ms apart 10/15 both expired (D-1160, D-1161; she re-ran each alone and both applied). The rule lived
  only in Dylan's project notes, out of reach of a staff member's Claude. Skill text only, no engine change.
  **A closed-year gift may have its pledge link fixed** (Dylan 10/16/26). Pledges are not booked in QBO, so which
  record carries a pledge link changes no books. A closed-year gift or soft credit may have ONLY a lookup listed in
  envs.json's new `closed_year_links` (donorapp + fedev: `msnfp_DonorCommitmentId`, the pledge) set or cleared;
  anything else in the same row is still refused, and the plan shows a "only its pledge link changes" note. Apply
  honours it only from the signed plan, so a plan made before this release gets no exception. Case: PLDG-00002067,
  whose FY25 payment TRN-00291885 is linked on the gift, not on the soft credit the pledge counts. Tests:
  `engine/test/closedyear.test.js` and `closedyear_engine.test.js` (5, red first). Same rule in
  `Donor App Reference\audited_fy.py` (`pledge_link_fix`).
  **A new job kind, `setting`: change an app setting's value** (an environment variable; Dylan 10/18/26, "Lets build
  that into the toolkit"). Admin only. Named by the setting's schema name, the value given as text exactly as the
  setting stores it. The plan reads the setting and its one current value, checks the value fits the type (a Yes/No
  setting takes "yes" or "no", as every one in SBRM's apps stores it; a Number a number; JSON valid JSON), names every
  cloud flow that reads the setting, and names the solutions its value sits in, since importing one of them again can
  set it back. It warns "Can't be fully undone" when a flow that is on reads it. Apply re-reads the setting and its
  value, writes the one value with its version tag, and reads it back; revert sets the old value back only while the
  setting still holds what the plan wrote. Refused: Secret and Data source settings, a setting with no value of its
  own (its default applies; a first value is still made in the maker portal), a managed value, the value it already
  has. Claude Code's prompt names the setting and both values. Why: HGS's `sbrm_SharePointDocumentsEnable` was set
  to "no" by a 12/4/2024 solution import, the guest "Create Documents folder" button quietly did nothing for about 22
  months, and turning it back on had no way through the toolkit (a records job on the value table is refused).
  Tests: `engine/test/setting.test.js` (19, red first), `cli_app.test.js` (2: the whole path through the CLI, and a
  develop-level refusal), on `fake_setting.js` (shapes read live from HGS 10/18); the mutation pass
  `guard_review/mutate_setting.js` kills 19 of 19 mutants. A records job on the setting tables now names the new kind.
- **1.11.11** (2026-10-14, PR #15) **Book dates are written as local midnight.** A gift's book date (`msnfp_bookdate`) is a
  date-only column stored in the person's time zone, so a bare date like "2026-10-12" was stored as midnight UTC,
  which is 5 PM the day before in Pacific time, and the app showed every such gift a day early (batch 2026_863,
  10/13/26: 46 gifts; Power BI then disagreed with the app by a day). The plan now reads each date column's
  behaviour and, for a date-only user-local column, writes local midnight on the day the value names (daylight
  saving included: 07:00Z in summer, 08:00Z in winter), before the closed-year check and before the plan is
  signed. Values already at local midnight, real times of day, and true date-only columns are left alone. Tests:
  `engine/test/resolve.test.js` (6, red first: the conversion incl. both 2026 DST change days, update, create,
  midnight-UTC input, untouched values, a date-only column).
- **1.11.10** (2026-10-14, PR #14)
  **The engine checks the approval itself.** `lib/write.js`'s write connection refuses every write that does not
  carry the approval `ticket.take()` hands back for a ticket the guard minted (signed with this machine's plan key);
  the engine passes it in. Before this only the CLI's apply took a ticket, so a script that loaded the write module
  with its own "confirm" could write. The one write that needs none is a NEW Write Log row (doctor sends on a parked
  one). Tests: `engine/test/write_approval.test.js`, `approval.test.js` (every write of an apply and of a batch
  carries a verified approval).
  **The next guard model runs in shadow.** `guard/shellparse.js` reads a shell line (bash/zsh/Git Bash, PowerShell,
  `cmd /c`) into simple commands; `guard/guard_next.js` judges each by its command word, its arguments resolved as
  paths and its redirects, instead of by which words the line holds (every false positive on record came from
  that). guard.js still decides every call, unchanged; it also asks the next model and records any disagreement
  (`engine/lib/shadow.js`: `events/guard_shadow.jsonl`, plus an event per disagreement; the next model newly
  stopping a call opens an item for the review, at most 5 a day per machine). The review gains a "Guard shadow"
  line. Cut-over is 1.11.11, after a clean shadow week. Replayed: all 22 blocks recorded on Dylan's machine and the
  10/9 GIK cases would pass; every self-test case decides the same but 4 named flips. Tests:
  `engine/test/guard_next.test.js`, `shadow.test.js`; 26 of 26 mutants killed (`guard_review/mutate_next.js`).
  **The guard hook fails closed** when it cannot start, crashes or times out (`"onFailure": "block"`, Claude Code
  2.1.295+). **A repeated block** is counted over the last 24 hours, not the calendar day.
  **Read connections** no longer crash
  the Dataverse CLI. On Kayleen's Mac (10/13, CLI 1.0.81 osx-arm64, the newest) the CLI's `mcp` server died
  (SIGABRT, .NET AccessViolationException) whenever two requests were in flight, and Claude Code sends
  tools/list, prompts/list and resources/list together at every connect, so every connection showed "tools
  fetch failed". The launcher now runs the CLI behind `mcp/proxy.js`: prompts/list, resources/list,
  resources/templates/list and ping are answered there (the toolkit uses no prompts or resources; on Windows
  the CLI only answered them with an error), initialize's answer drops those two capabilities, every other
  request goes to the CLI one at a time (parallel reads run one after another), a cancelled request is
  dropped from the queue or, in flight, given 10 s, and the CLI's non-JSON "warn:" stdout lines go to stderr.
  `/dataverse-setup` now says to use `/mcp` Reconnect after a first sign-in (Claude Code caches a failed
  connection for 15 minutes, across restarts). A failed start is recorded once per app per day even when the
  five launchers start together (an exclusive claim file; one start on Kayleen's Mac had filed 15). Tests:
  `engine/test/blocks.test.js` 4b, and `engine/test/mcp_proxy.test.js` (a stand-in CLI that
  dies on overlap, with a control proving it does), and the launcher test's stand-in now answers `auth list`
  (it could never pass on a Mac before). Live on Windows: the connect burst plus two parallel read_query calls
  against the Donor App, all answered. Verified on Kayleen's Mac 10/14 (CLI 1.0.81, Claude Code 2.1.300): the
  burst and two concurrent reads all answered, up 60 s, exit 0, no crash.
  **Batch resolve.** `resolve <number> [<number> ...] <resolution> "<note>"` closes up to 20 items from one app on
  ONE Claude Code prompt ("Close 3 items: D-1082, D-1083, D-1084"); the guard mints a ticket per number and the
  engine takes them all as it starts, as a batch apply does. Every number is looked up first (one that does not
  exist refuses the set, nothing written); an item already closed is skipped and named; each is re-read open just
  before its write. One number behaves exactly as before. Why: on 10/14 sixteen stale items took sixteen prompts,
  and five run side by side lost three to "approval expired". Tests: `engine/test/commands.test.js` (batch
  resolve x6), `approval.test.js` (the prompt text), guard self-test (6 cases: asks with every key; refuses a
  repeat, two apps, more than 20).
- **1.11.9** (2026-10-12) Version check-ins: the review knows who is behind, and a quietly failed automatic
  update is caught (DESIGN.md §12). On 10/12 nobody had 1.11.8 three days after it shipped and nothing said so:
  Claude Code updates a plugin in the background once per session start, fails quietly, and the running session
  keeps the version it loaded. Each read connection now starts a small check (90 s after start, then hourly; a
  lock and skip rules make it about one an hour per machine) that compares three versions: RUNNING (this
  session), INSTALLED (on disk, what the update moves) and MAIN (the plugin.json on main), and records a
  `version check-in` event only when they CHANGE (Dylan: a first-of-day record would always read behind after a
  release). It also sends anything waiting, so a person who only reads now sends their events too. The review
  replaces "Behind on the toolkit" with a Toolkit block graded against the main it fetches: current, restart
  needed, pending, WARN auto-update not pulling (installed behind main after an hour of a session), WARN not
  updated 3+ days after a release, install record missing, no check-in. A prompt hook tells the person's
  Claude once when the session runs an older toolkit than the one installed (quit and reopen), and once a day
  when the automatic update is stuck (offer to update; on their yes Claude runs the two `claude plugin` lines,
  else gives the person the `!` lines). `doctor` gains a Toolkit line. Knobs in `toolkit.json` (ruled 10/12).
  Tests: `engine/test/checkin.test.js`, `nudge.test.js`, and the review, launcher and health tests.
- **1.11.8** (2026-10-09) `query`: a read-only bulk read for the person's Claude (Dylan: "especially daian
  will need to do reads over hundreds of rows"). `query <app> <table set> --select ... --filter ... [--orderby]
  [--expand] [--max N] [--csv] [--name]` reads every page (5,000 rows a page, up to --max, default 50,000)
  through the same GET-only read connection, adds choice and lookup display text as `<column>@label`, and writes
  JSON or CSV to `~/sbrm-reads/`; it prints only the count, the columns and the path. Refused if that folder is
  inside git or OneDrive (a read can hold Recovery client records); files older than 7 days are deleted on every
  query. A bad query is a refusal with Dataverse's message and, like `check`, not a review item. The skill tells
  Claude to use it, not the read tool, past a few dozen rows. Live test: 6,000 Donor App contacts over two pages,
  all unique. Tests: `engine/test/query.test.js`.
- **1.11.7** (2026-10-09) Guard blocks are recorded and can be reported automatically. Every block is kept
  on the machine (the call as the guard saw it, the rule, the folder, the mode, the toolkit version) and sent
  to Dylan's review as a routine count by rule. The block message gives a block id and the
  `report --blocked <id> "<sentence>"` line, which the person's Claude runs on its own when the call was
  legitimate; the report opens an item with the block attached and Claude's sentence labelled as Claude's.
  A person's own `report` now carries the last day's blocks too. Every event names the toolkit version (read
  from plugin.json; the engine's version constant had not moved since 1.11.1). doctor's own guard probes are
  not recorded. Recorded on their own, with nobody having to notice: one rule blocking a machine three times
  in a day with no report from Claude (opens an item); the guard unable to run (the fallback leaves a line,
  the next engine run opens one item); an app's read connection failing to start (once per app per day);
  approvals Claude Code asked for that never ran (counted). The review lists anyone behind on the toolkit.
  Tests: `engine/test/blocks.test.js`. Also: a job's `intent.fields` may name a lookup by its column
  (`msnfp_appealid`) where the row sets `msnfp_AppealId@odata.bind`, including a lookup with a target
  (`msnfp_CustomerId_contact@odata.bind`); three of the first five intent refusals were only that (D-1026,
  D-1037, D-1050). Any other difference is still refused. Test: `engine/test/contract.test.js`. And an
  approval now lasts ten minutes, not three (ruled 10/9: eight approvals in two days came after three minutes).
- **1.11.6** (2026-10-09) Guard: a home folder set for one run no longer counts as moving the engine's store
  unless it is about Dataverse. In a code file it is refused only when the file names Dataverse (the engine,
  the store, its variables, the plugin, the CRM host) or runs Claude Code itself; a Fly.io entrypoint dropping
  privileges through setpriv and env was refused before (a folder named claude, `/home/claude`, is not a
  Claude run). In a shell it is still refused on any line, and quotes now read as spaces, so it is also caught
  inside `bash -c` / `bash -lc` strings and as a quoted argument to env or sudo, which slipped through before.
  The engine-store variables and persistent environment changes are unchanged. Tests: `engine/test/guard_false_positives.test.js`.
- **1.11.5** (2026-10-09) Guard: two text heuristics now judge what a command does instead of matching words.
  The keystroke/click injection rule matches only a call that sends input (a send-keys or Win32 input call
  with its parenthesis, an input library's action call, an input tool given an action, a hotkey or AU3
  script run); a lookup, an install, a grep and a non-executable file (.md, .txt, .json) are no longer
  read as injection. The home-folder rule blocks only a recursive command whose own target is the home
  folder, a folder above it or a drive root (a Python `except ... as e:` is no longer a drive, nor `.find(`
  the find command). The plugin-files rule counts a redirect only when it writes into the plugin, so a
  sed or one-liner that merely names the plugin path and writes elsewhere passes. A settings write is refused
  for a prompt-answering hook only when it adds or changes one (keeping one the person installed, such as
  iTerm2's status reporter, passes; an Edit changing that hook's command or a \u-escaped key is now caught). Block messages for the
  injection and home rules now name the rule and the matched token.
  Tests: `engine/test/guard_false_positives.test.js`.
