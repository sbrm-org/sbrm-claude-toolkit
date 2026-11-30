'use strict';
// How serious a change is (DESIGN.md §10j, ruled 10/7/26). There are NO caps on how much one approval
// may change (Dylan: "I honestly dont see the point of per approval limits"); instead the engine works out
// the change's severity at PLAN, from the plan itself (never from Claude's description), prints it first,
// and the pop-up shows the same lines above everything else. Claude reads every line to the person
// before asking for the yes, and never softens or skips one.
//
//   Large                 more than `warn_rows` (toolkit.json, 50) rows, pairs or objects
//   Lasting               creates something that stays until someone deletes it (a table, column, view,
//                         form, flow...): undo cannot take it back; an admin delete removes it, or what the item
//                         says instead (a web resource, a solution, an option on F&E's Gift type: the maker portal)
//   Can't be fully undone merges, deletes, and changes that alter existing data or live behaviour
//   Not tried in Dev      a change to something live in an app that has a dev copy, not proven there first
//   Ends access           a security role taken from someone whom no team still gives it (kind "role", 1.11.13;
//                         Dylan 10/17/26: "I dont want to accidentally shut off anyones access")
//
// A plan with no warnings is routine: it can be reverted and touches `warn_rows` or fewer.

const DEFAULT_WARN_ROWS = 50;

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : (many || `${one}s`)}`;
}

// count: rows / pairs / objects the plan changes. noun: what they are, plural form ("contacts").
// lasting / irreversible / ends: one plain phrase per item, no trailing period (a lasting item may instead be
// { text, removed }, 1.11.45: read the printed `lines`, never the items as strings). unproven: a phrase or null.
// gives (1.11.43): access a change ADDS for people who hold something (the undo of a privilege removal). notes: a fact
// the person must see at the Yes that is none of the above (an undo that brings a button back short of its rules).
// Claude Code's prompt shows the headline and these lines only (guard.js describePlan), so whatever must be seen
// before approval goes here.
function assess({ count = 0, noun = 'records', lasting = [], irreversible = [], unproven = null, ends = [], gives = [], notes = [] } = {}, { warnRows = DEFAULT_WARN_ROWS } = {}) {
  const large = count > warnRows;
  const lines = [];
  if (large) lines.push(`Large change: ${count} ${noun}.`);
  for (const x of ends) lines.push(`Ends access: ${x}.`);
  for (const x of gives) lines.push(`Gives access: ${x}.`);
  for (const x of irreversible) lines.push(`Can't be fully undone: ${x}.`);
  // An item is a phrase, or { text, removed } when something other than an admin delete removes it (1.11.45, pool card
  // #6j3QMf4JmpwGWCgJ: a new web resource or solution is removed in the maker portal; the toolkit deletes neither).
  for (const x of lasting) {
    const own = x && typeof x === 'object';
    lines.push(`Lasting: ${own ? x.text : x}. Undo cannot remove it; ${own && x.removed ? x.removed : 'only an admin delete can'}.`);
  }
  for (const x of notes) lines.push(`Note: ${x}.`);
  if (unproven) lines.push(`${unproven}.`);
  return { count, noun, large, warn_rows: warnRows, lasting: [...lasting], irreversible: [...irreversible], unproven: unproven || null, ends: [...ends], gives: [...gives], notes: [...notes], lines };
}

// The plain-words block that heads the plan output and the pop-up. Empty for a routine change.
function block(sev) {
  if (!sev || !sev.lines || !sev.lines.length) return [];
  return ['Before you approve:', ...sev.lines.map((l) => `  ! ${l}`), ''];
}

// true when `now` is more serious than what was approved at plan: more items, or a warning kind the plan
// did not carry. Apply refuses then, so nobody approves a smaller change than the one written.
function grew(planned, now) {
  if (!planned || !now) return false;
  if (now.count > planned.count) return true;
  if (now.large && !planned.large) return true;
  if (now.lasting.length > planned.lasting.length) return true;
  if (now.irreversible.length > planned.irreversible.length) return true;
  if (now.unproven && !planned.unproven) return true;
  if ((now.ends || []).length > (planned.ends || []).length) return true;
  if ((now.gives || []).length > (planned.gives || []).length) return true;
  if ((now.notes || []).length > (planned.notes || []).length) return true;
  return false;
}

module.exports = { assess, block, grew, plural, DEFAULT_WARN_ROWS };
