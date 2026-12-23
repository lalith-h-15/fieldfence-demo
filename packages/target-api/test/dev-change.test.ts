import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(__dirname, '..', 'scripts', 'dev-change.js');
const variant = (v: string) => readFileSync(join(__dirname, '..', 'src', 'variants', `serializer.${v}.ts`), 'utf-8');
const run = (file: string, ...a: string[]) => spawnSync(process.execPath, [script, ...a, '--file', file], { encoding: 'utf-8' });

test('live serializer at rest is byte-identical to the clean v1 variant', () => {
  assert.equal(readFileSync(join(__dirname, '..', 'src', 'live', 'serializer.ts'), 'utf-8'), variant('v1'));
});

test('v1 -> add risk_flag -> add grade_explanation produces EXACTLY the v2 variant; reset restores v1', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'ff-dc-')), 'serializer.ts');
  copyFileSync(join(__dirname, '..', 'src', 'variants', 'serializer.v1.ts'), f);
  assert.match(run(f, 'status').stdout, /clean \(v1\)/);

  assert.equal(run(f, 'add', 'risk_flag').status, 0);
  assert.match(run(f, 'status').stdout, /custom: risk_flag/);
  assert.notEqual(readFileSync(f, 'utf-8'), variant('v1'));

  assert.equal(run(f, 'add', 'grade_explanation').status, 0);
  assert.equal(readFileSync(f, 'utf-8'), variant('v2'));
  assert.match(run(f, 'status').stdout, /regressed \(v2\)/);

  assert.equal(run(f, 'reset').status, 0);
  assert.equal(readFileSync(f, 'utf-8'), variant('v1'));
});

test('the change is a real diff of exactly one added line each', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'ff-dc-')), 'serializer.ts');
  copyFileSync(join(__dirname, '..', 'src', 'variants', 'serializer.v1.ts'), f);
  run(f, 'add', 'risk_flag');
  const before = variant('v1').split('\n'), after = readFileSync(f, 'utf-8').split('\n');
  assert.equal(after.length - before.length, 1);
  assert.deepEqual(after.filter((l) => !before.includes(l)), ['  out.risk_flag = s.risk_flag;']);
});

test('script refuses to edit a file whose anchor is missing, leaving it untouched', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'ff-dc-')), 'serializer.ts');
  writeFileSync(f, 'export const x = 1;\n');
  const r = run(f, 'add', 'risk_flag');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /anchor missing/);
  assert.equal(readFileSync(f, 'utf-8'), 'export const x = 1;\n');
});

test('script is safe: duplicate add refused (exit 1), unknown field and unknown command refused (exit 2)', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'ff-dc-')), 'serializer.ts');
  copyFileSync(join(__dirname, '..', 'src', 'variants', 'serializer.v1.ts'), f);
  run(f, 'add', 'risk_flag');
  assert.equal(run(f, 'add', 'risk_flag').status, 1);
  assert.equal(run(f, 'add', 'salary').status, 2);
  assert.equal(run(f, 'bogus').status, 2);
});
