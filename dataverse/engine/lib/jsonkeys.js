'use strict';
// One key written twice in the same JSON object (pool #LgcJqM9G9wwvf4qr, 1.11.61). JSON.parse keeps the last and drops
// the first without a word, so a flow step written twice side by side vanished from the plan, the prompt and the flow.
// Read from the TEXT, before it is parsed; no tool writes such JSON on purpose, so it is refused, never repaired.

// The paths ("definition / actions / Send_email") of every key repeated in one object. `text` must already parse.
function repeatedKeys(text) {
  const out = [];
  const stack = []; // { keys: Set | null for a list, key: the key being filled }
  const path = () => stack.map((s) => s.key).filter((k) => k !== null);
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\],:]/g;
  let wantKey = false;
  let m;
  while ((m = tokens.exec(text))) {
    const t = m[0];
    const top = stack[stack.length - 1];
    if (t === '{') { stack.push({ keys: new Set(), key: null }); wantKey = true; }
    else if (t === '[') { stack.push({ keys: null, key: null }); wantKey = false; }
    else if (t === '}' || t === ']') { stack.pop(); wantKey = false; }
    else if (t === ',') wantKey = Boolean(top && top.keys);
    else if (t === ':') wantKey = false;
    else if (wantKey && top && top.keys) {
      const k = JSON.parse(t); // "\u0078" and "x" are the same key
      top.key = k;
      if (top.keys.has(k)) out.push(path().join(' / '));
      top.keys.add(k);
      wantKey = false;
    }
  }
  return [...new Set(out)];
}

function repeatedText(where, twice) {
  return `${where}: ${twice.slice(0, 5).map((p) => `"${p}" is written twice in the same place`).join('; ')}${twice.length > 5 ? `; and ${twice.length - 5} more` : ''}. Only the last one would be kept, so give each its own name`;
}

// A job file's text, parsed (a leading byte-order mark is dropped). Throws on JSON that does not parse or repeats a key.
function readJobText(text) {
  const clean = String(text).replace(/^\ufeff/, '');
  const job = JSON.parse(clean);
  const twice = repeatedKeys(clean);
  if (twice.length) throw new Error(repeatedText('the job file', twice));
  return job;
}

module.exports = { repeatedKeys, repeatedText, readJobText };
