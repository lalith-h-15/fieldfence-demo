// HEAD-TO-HEAD — the same 20 planted leaks + 12 benign variations as leak-benchmark.test.ts, judged by common alternatives instead of FieldFence.
// Baselines (all real code, written BEFORE the numbers were seen, none tuned to the fixtures):
//   lax-schema      JSON Schema from the baseline response, additionalProperties NOT restricted (the OpenAPI/ajv default).
//   strict-shared   same schema, additionalProperties:false everywhere, ONE schema for every role.
//   strict-per-role strict schema per role (admin additionally may carry admin_notes). Equivalent to a hand-maintained allow-list.
//   name-denylist   Postman-style assertion: fail if any key matches a generic list of sensitive words.
// FieldFence's own numbers come from leak-benchmark.test.ts (run via the real CLI); they are not recomputed here.
// Self-test by the tool's authors on authored fixtures. It shows what each approach CAN detect, not real-world recall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import { ROLES, base, L, CLEAN, type J, type Role } from './leak-fixtures';

const ajv = new Ajv({ strict: false });
const nullable = (t: string) => ({ type: [t, 'null'] });
function schemaOf(v: J, strict: boolean, extra: Record<string, J> = {}): J {
  if (Array.isArray(v)) return { type: 'array', items: v.length ? schemaOf(v[0], strict) : {} };
  if (v && typeof v === 'object') {
    const properties: Record<string, J> = {};
    for (const [k, x] of Object.entries(v)) properties[k] = schemaOf(x, strict);
    Object.assign(properties, extra);
    return { type: 'object', properties, required: Object.keys(v), ...(strict ? { additionalProperties: false } : {}) };
  }
  return nullable(typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string');
}
const lax = ajv.compile(schemaOf(base(), false));
const strictShared = ajv.compile(schemaOf(base(), true));
const strictAdmin = ajv.compile(schemaOf(base(), true, { admin_notes: nullable('string') }));
const strictOther = strictShared;

const DENY = /ssn|password|secret|token|salary|income|private|internal|debug|admin/i;
const keysOf = (v: J): string[] => (Array.isArray(v) ? v.flatMap(keysOf) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);

type Detector = (body: J, role: Role) => boolean; // true = "flag this response"
const DETECTORS: Record<string, Detector> = {
  'lax-schema': (b) => !lax(b),
  'strict-shared': (b) => !strictShared(b),
  'strict-per-role': (b, r) => !(r === 'admin' ? strictAdmin : strictOther)(b),
  'name-denylist': (b) => keysOf(b).some((k) => DENY.test(k)),
};

const leakBody = (l: (typeof L)[number], r: Role): J => (l.to.includes(r) || l.allowedFor?.includes(r) ? l.apply(base()) : base());

test('HEAD-TO-HEAD — what each baseline detects on the same planted leaks', () => {
  const lines: string[] = [];
  const res: Record<string, { caught: number; wrongRole: number; falseAlarms: number }> = {};
  for (const [name, det] of Object.entries(DETECTORS)) {
    let caught = 0, wrongRole = 0, falseAlarms = 0;
    for (const l of L) {
      let all = true;
      for (const r of ROLES) {
        const flagged = det(leakBody(l, r), r);
        if (l.to.includes(r)) { if (!flagged) all = false; } else if (flagged) wrongRole++;
      }
      if (all) caught++;
    }
    for (const c of CLEAN) for (const r of ROLES) {
      if (c.status?.(r) === 403) continue; // error responses are not body-checked by any approach
      if (det(c.apply(base(), r), r)) falseAlarms++;
    }
    res[name] = { caught, wrongRole, falseAlarms };
    lines.push(`BASELINE ${name.padEnd(16)} leaks_caught=${caught}/20 flagged_on_wrong_role=${wrongRole} false_alarms_on_benign=${falseAlarms}/36`);
  }
  console.log(lines.join('\n'));
  // Pin the observed result so a change on either side is noticed. (The expected values were written down before the first run and the run matched them.)
  assert.deepEqual(res['lax-schema']!, { caught: 0, wrongRole: 0, falseAlarms: 0 });
  assert.equal(res['strict-per-role']!.caught, 20);
  assert.equal(res['strict-per-role']!.falseAlarms, 0);
  assert.ok(res['strict-shared']!.falseAlarms > 0, 'one shared strict schema cannot express a role-specific field');
  assert.ok(res['name-denylist']!.caught < 20);
});
