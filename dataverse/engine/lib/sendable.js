'use strict';
// Text Dataverse will store (pool #6j9Rj7hJVr5JgFrr, measured 12/28/26). Dataverse refuses a whole row when any text column
// holds a character XML does not allow ("Invalid character in field 'sbrm_detail'": here a control character from a
// program's own output), so such an event or Write Log row could never land, however often it was sent.
//
// Used ONLY for the toolkit's own two tables (events.js, log.js). Never for a person's data: what someone asked to write is
// sent as asked, or refused by Dataverse in words they see.

// Every control character except tab, line feed and carriage return; half of a surrogate pair (a text cut in the middle of
// an emoji); U+FFFE and U+FFFF.
const REFUSED = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const clean = (s) => s.replace(REFUSED, '');

// A copy of the row with those characters taken out of every text value; anything that is not text is left alone.
function sendable(row) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? clean(v) : v]));
}

// Whether the row holds any of them.
function holdsRefused(row) {
  return Object.values(row).some((v) => typeof v === 'string' && clean(v) !== v);
}

module.exports = { sendable, holdsRefused, clean };
