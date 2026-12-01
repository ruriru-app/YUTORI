import assert from "node:assert/strict";

// Test-only reader. Strict record boundaries distinguish quoted line breaks
// from actual CRLF-delimited rows; keep quoting evidence for numeric cells.
export function parseResultsCsv(source) {
  assert.equal(source.charCodeAt(0), 0xfeff);
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n)/y;
  field.lastIndex = 1;
  const rows = [];
  let row = [];
  while (field.lastIndex < source.length) {
    const offset = field.lastIndex;
    const match = field.exec(source);
    assert.ok(match, `Invalid CSV at offset ${offset}`);
    const [, raw, end] = match;
    const quoted = raw.startsWith('"');
    row.push({ value: quoted ? raw.slice(1, -1).replaceAll('""', '"') : raw, quoted });
    if (end === "\r\n") {
      rows.push(row);
      row = [];
    }
  }
  assert.deepEqual(row, [], "The final record ends in CRLF");
  return rows;
}
