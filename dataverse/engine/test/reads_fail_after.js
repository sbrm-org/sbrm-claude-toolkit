'use strict';
// Pool #6j9WcPGC4QJ4w96r (12/14/26): a write and its read-back shared one try in five kinds, so a read-back that threw
// after the write landed (a dropped connection, Daian's 12/11 merge) was logged "failed". This makes every read throw
// once the named write method has answered, so a test can see the landed write logged as "read-back failed".
function readsFailAfter(dv, verb, message = 'getaddrinfo ENOTFOUND example.crm.dynamics.com') {
  const write = dv[verb].bind(dv);
  const get = dv.get.bind(dv);
  let landed = false;
  dv[verb] = (...a) => { const r = write(...a); landed = true; return r; };
  dv.get = (...a) => { if (landed) throw new Error(message); return get(...a); };
}

const READ_BACK_FAILED = /^read-back failed: the (write|change) went through but (could not be read back|the rule could not be read back): getaddrinfo ENOTFOUND/;

module.exports = { readsFailAfter, READ_BACK_FAILED };
