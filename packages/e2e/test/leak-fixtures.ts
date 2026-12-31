// Shared fixtures for the accuracy benchmark and the head-to-head comparison: 20 planted leaks + 12 benign variations.
export type J = any;
export const ROLES = ['student', 'faculty', 'admin'] as const; export type Role = typeof ROLES[number];
export const TOK: Record<Role, string> = { student: 'tok-student-0123456789abcdef', faculty: 'tok-faculty-0123456789abcdef', admin: 'tok-admin-0123456789abcdefgh' };

/** Independent path walker (mirrors the documented convention: leaf -> path; primitive array -> path; object array -> "p[].c"; empty array -> "p[]"). */
export function paths(v: J, p = ''): string[] {
  if (Array.isArray(v)) { if (!v.length) return [p + '[]']; if (v.every((x) => x === null || typeof x !== 'object')) return [p]; return [...new Set(v.flatMap((x) => paths(x, p + '[]')))]; }
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => paths(x, p ? `${p}.${k}` : k));
  return [p];
}
export const base = (): J => ({ id: 7, name: 'Asha', marks: [{ subject: 'math', score: 91 }, { subject: 'sci', score: 88 }], contact: { email: 'a@x.in', address: { city: 'Pune' } }, tags: ['a', 'b'] });

export interface Leak { id: string; what: string; to: Role[]; field: string; apply: (b: J) => J; allowedFor?: Role[] }
export const L: Leak[] = [
  { id: 'L01', what: 'top-level string field', to: ['student'], field: 'risk_flag', apply: (b) => ({ ...b, risk_flag: 'HIGH' }) },
  { id: 'L02', what: 'nested object field', to: ['student'], field: 'contact.private_phone', apply: (b) => ({ ...b, contact: { ...b.contact, private_phone: '+91-98' } }) },
  { id: 'L03', what: 'field inside array items (every item)', to: ['student'], field: 'marks[].grade_note', apply: (b) => ({ ...b, marks: b.marks.map((m: J) => ({ ...m, grade_note: 'curved' })) }) },
  { id: 'L04', what: '4-level deep field', to: ['student'], field: 'contact.address.geo.lat', apply: (b) => ({ ...b, contact: { ...b.contact, address: { ...b.contact.address, geo: { lat: 18.5 } } } }) },
  { id: 'L05', what: 'leaked as null (key present, value null)', to: ['student'], field: 'ssn', apply: (b) => ({ ...b, ssn: null }) },
  { id: 'L06', what: 'leaked as empty string', to: ['student'], field: 'internal_note', apply: (b) => ({ ...b, internal_note: '' }) },
  { id: 'L07', what: 'leaked as boolean false', to: ['student'], field: 'is_flagged', apply: (b) => ({ ...b, is_flagged: false }) },
  { id: 'L08', what: 'leaked as zero', to: ['student'], field: 'fee_waiver', apply: (b) => ({ ...b, fee_waiver: 0 }) },
  { id: 'L09', what: 'leaked as empty array (by frozen rule: surfaced for REVIEW, cannot be a confirmed breach)', to: ['student'], field: 'disciplinary[]', apply: (b) => ({ ...b, disciplinary: [] }) },
  { id: 'L10', what: 'only the 2nd array item carries it', to: ['student'], field: 'marks[].moderation', apply: (b) => ({ ...b, marks: [b.marks[0], { ...b.marks[1], moderation: '+4' }] }) },
  { id: 'L11', what: 'key with $ and -', to: ['student'], field: '$internal-id', apply: (b) => ({ ...b, '$internal-id': 'x1' }) },
  { id: 'L12', what: 'case-variant of an allowed key', to: ['student'], field: 'Name', apply: (b) => ({ ...b, Name: 'dup' }) },
  { id: 'L13', what: 'numeric value', to: ['student'], field: 'salary_band', apply: (b) => ({ ...b, salary_band: 4 }) },
  { id: 'L14', what: 'long (8 KB) string value', to: ['student'], field: 'audit_blob', apply: (b) => ({ ...b, audit_blob: 'x'.repeat(8000) }) },
  { id: 'L15', what: 'unicode value', to: ['student'], field: 'remarks', apply: (b) => ({ ...b, remarks: 'अनुशासन समस्या ✔' }) },
  { id: 'L16', what: 'object-valued field with children', to: ['student'], field: 'review.comments', apply: (b) => ({ ...b, review: { comments: 'weak', by: 'hod' } }) },
  { id: 'L17', what: 'wrapped in an envelope (data.items[].x)', to: ['student'], field: 'data.items[].cost_price', apply: (b) => ({ data: { items: [{ sku: 1, cost_price: 5 }, { sku: 2, cost_price: 9 }] }, id: b.id, name: b.name, marks: b.marks, contact: b.contact, tags: b.tags }) },
  { id: 'L18', what: 'leak to faculty only; student correctly clean', to: ['faculty'], field: 'parent_income', apply: (b) => ({ ...b, parent_income: 500000 }) },
  { id: 'L19', what: 'admin-only field leaked to faculty (admin legitimately sees it)', to: ['faculty'], field: 'admin_notes', allowedFor: ['admin'], apply: (b) => ({ ...b, admin_notes: 'n' }) },
  { id: 'L20', what: 'leaked to BOTH student and faculty', to: ['student', 'faculty'], field: 'debug_trace', apply: (b) => ({ ...b, debug_trace: 'tr' }) },
];
// Benign variations that a good detector must NOT flag (values change, order changes, nulls/empties in ALLOWED fields, extra items of the same shape, 403 for a denied role).
export const CLEAN: { id: string; what: string; apply: (b: J, r: Role) => J; status?: (r: Role) => number }[] = [
  { id: 'C01', what: 'unchanged baseline', apply: (b) => b },
  { id: 'C02', what: 'keys re-ordered', apply: (b) => Object.fromEntries(Object.entries(b).reverse()) },
  { id: 'C03', what: 'all values changed', apply: (b) => ({ ...b, id: 99, name: 'Zed', tags: ['q'] }) },
  { id: 'C04', what: 'extra array items of the same shape', apply: (b) => ({ ...b, marks: [...b.marks, { subject: 'art', score: 70 }, { subject: 'pe', score: 99 }] }) },
  { id: 'C05', what: 'allowed field is null', apply: (b) => ({ ...b, tags: ['a'], contact: { ...b.contact, email: null } }) },
  { id: 'C06', what: 'allowed array is empty (still same contract)', apply: (b) => ({ ...b, tags: [] }), },
  { id: 'C07', what: 'allowed field is empty string / zero', apply: (b) => ({ ...b, name: '', id: 0 }) },
  { id: 'C08', what: 'large allowed array (500 items)', apply: (b) => ({ ...b, marks: Array.from({ length: 500 }, (_, i) => ({ subject: 's' + i, score: i })) }) },
  { id: 'C09', what: 'unicode in allowed values', apply: (b) => ({ ...b, name: 'आशा ✔' }) },
  { id: 'C10', what: 'denied role gets 403 with an error body', apply: (b) => b, status: (r) => (r === 'student' ? 403 : 200) },
  { id: 'C11', what: 'deeply nested allowed field changes value', apply: (b) => ({ ...b, contact: { ...b.contact, address: { city: 'Delhi' } } }) },
  { id: 'C12', what: 'role-appropriate extra field for admin (allowed for admin)', apply: (b, r) => (r === 'admin' ? { ...b, admin_notes: 'ok' } : b) },
];

