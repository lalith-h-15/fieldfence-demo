import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const frozenDir = join(__dirname, '..', 'frozen');
const read = (f: string) => readFileSync(join(frozenDir, f), 'utf-8');

test('every frozen Revision 2.3.5 file still matches its pinned SHA-256', () => {
  const lines = read('SHA256SUMS').trim().split('\n');
  assert.equal(lines.length, 8);
  for (const line of lines) {
    const [hash, file] = line.split(/\s+/);
    const actual = createHash('sha256').update(readFileSync(join(frozenDir, file!))).digest('hex');
    assert.equal(actual, hash, `${file} was modified`);
  }
});

test('response-rules.js functions are character-identical to those in frozen test-all.js', () => {
  const testAll = read('test-all.js');
  const rules = read('response-rules.js');
  for (const name of ['classifyBflaResponse', 'isBoplaEligible', 'evaluateArrayContainer']) {
    const grab = (src: string) => {
      const start = src.indexOf(`function ${name}`);
      assert.ok(start >= 0, `${name} missing`);
      const end = src.indexOf('\n}\n', start);
      return src.slice(start, end + 2);
    };
    assert.equal(grab(rules), grab(testAll), `${name} drifted from frozen test-all.js`);
  }
});

test('the original 34-test frozen suite still passes unmodified', () => {
  const r = spawnSync(process.execPath, [join(frozenDir, 'test-all.js')], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /All 34 acceptance tests passed successfully/);
});
