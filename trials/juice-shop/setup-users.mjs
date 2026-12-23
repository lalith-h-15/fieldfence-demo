#!/usr/bin/env node
// Registers two throw-away customers on a LOCAL Juice Shop and logs in as them and as the seeded admin (credentials come from
// Juice Shop's own data/static/users.yml). Prints `export` lines for the three tokens. Refuses non-local targets.
const base = process.env.JUICE_URL ?? 'http://127.0.0.1:3100';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) { console.error('refusing: this script only talks to a local Juice Shop'); process.exit(2); }
const j = async (m, p, b, t) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const tokens = {};
for (const n of ['a', 'b']) {
  const pw = `Trial-${n}-9xQ!pass`; const email = `ff-cust-${n}@trial.local`;
  await j('POST', '/api/Users', { email, password: pw, passwordRepeat: pw, securityQuestion: { id: 1, question: 'x', createdAt: '', updatedAt: '' }, securityAnswer: 'x' }); // 400 if it already exists: fine
  const l = await j('POST', '/rest/user/login', { email, password: pw }); if (l.s !== 200) { console.error('login failed for', n); process.exit(1); }
  tokens[n] = l.b.authentication.token; console.error(`customer_${n}: logged in, basket id = ${l.b.authentication.bid}`);
}
const a = await j('POST', '/rest/user/login', { email: 'admin@juice-sh.op', password: 'admin123' }); if (a.s !== 200) { console.error('admin login failed'); process.exit(1); } tokens.admin = a.b.authentication.token;
console.log(`export JUICE_TOKEN_A=${tokens.a} JUICE_TOKEN_B=${tokens.b} JUICE_TOKEN_ADMIN=${tokens.admin} FIELDFENCE_EVIDENCE_KEY=${'k'.repeat(40)}`);
