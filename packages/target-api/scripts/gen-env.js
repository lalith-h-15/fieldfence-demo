// Creates packages/target-api/.env with fresh random tokens. Refuses to overwrite an existing file.
'use strict';
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '..', '.env');
if (fs.existsSync(file) && !process.argv.includes('--force')) {
  console.log('.env already exists (use --force to regenerate). Nothing changed.');
  process.exit(0);
}
const t = () => randomBytes(24).toString('hex'); // 48 hex chars
fs.writeFileSync(file, [
  'TARGET_PORT=4100',
  'TARGET_HOST=127.0.0.1',
  'TARGET_MODE=demo',
  `TARGET_TOKEN_S101=${t()}`,
  `TARGET_TOKEN_FACULTY_A=${t()}`,
  `TARGET_TOKEN_FACULTY_B=${t()}`,
  `TARGET_TOKEN_ADMIN1=${t()}`,
  '',
].join('\n'), { mode: 0o600 });
console.log('Wrote', file);
