// The "developer's change". Edits the LIVE serializer source exactly like a developer would,
// by inserting one line after an @anchor marker. Restart the API afterwards.
//   node scripts/dev-change.js add risk_flag
//   node scripts/dev-change.js add grade_explanation
//   node scripts/dev-change.js reset          (restore the clean v1 serializer)
//   node scripts/dev-change.js status
// Test hook: --file <path> edits another file instead of src/live/serializer.ts.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.join(__dirname, '..', 'src');
const args = process.argv.slice(2);
const fi = args.indexOf('--file');
const file = fi >= 0 ? path.resolve(args[fi + 1]) : path.join(root, 'live', 'serializer.ts');
const rest = args.filter((_, i) => fi < 0 || (i !== fi && i !== fi + 1));
const [cmd, field] = rest;

const CHANGES = {
  risk_flag: { anchor: '  // @anchor:student-fields\n', line: '  out.risk_flag = s.risk_flag;\n' },
  grade_explanation: {
    anchor: '  // @anchor:marks-fields\n',
    line: "  if (viewer.role === 'student') out.grade_explanation = s.grade_explanation;\n",
  },
};
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const normEol = (s) => s.replace(/\r\n/g, '\n');

if (cmd === 'add') {
  const c = CHANGES[field];
  if (!c) { console.error(`unknown field "${field}". Use: ${Object.keys(CHANGES).join(' | ')}`); process.exit(2); }
  const raw = fs.readFileSync(file, 'utf-8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const src = normEol(raw);
  if (src.includes(c.line)) { console.error(`${field} is already added; nothing to do.`); process.exit(1); }
  if (src.split(c.anchor).length !== 2) { console.error('anchor missing or duplicated; refusing to edit.'); process.exit(2); }
  const updated = src.replace(c.anchor, c.anchor + c.line).replace(/\n/g, eol);
  fs.writeFileSync(file, updated);
  console.log(`added ${field} to ${path.relative(process.cwd(), file)}  (sha ${sha(fs.readFileSync(file, 'utf-8'))}). Restart the API.`);
} else if (cmd === 'reset') {
  const clean = fs.readFileSync(path.join(root, 'variants', 'serializer.v1.ts'), 'utf-8');
  fs.writeFileSync(file, clean);
  console.log(`reset ${path.relative(process.cwd(), file)} to clean v1 (sha ${sha(clean)}). Restart the API.`);
} else if (cmd === 'status') {
  const cur = normEol(fs.readFileSync(file, 'utf-8'));
  const v = (n) => normEol(fs.readFileSync(path.join(root, 'variants', `serializer.${n}.ts`), 'utf-8'));
  console.log(cur === v('v1') ? 'clean (v1)' : cur === v('v2') ? 'regressed (v2)' : 'custom: ' +
    Object.keys(CHANGES).filter((k) => cur.includes(CHANGES[k].line)).join(', '));
} else {
  console.error('usage: dev-change.js add <risk_flag|grade_explanation> | reset | status [--file path]');
  process.exit(2);
}
