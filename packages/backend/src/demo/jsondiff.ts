// Structural JSON diff used by the public demo to show a before/after response. It compares two REAL captured bodies;
// nothing here knows about any particular field name.
export type DiffKind = 'same' | 'added' | 'removed' | 'changed';
export interface DiffLine { depth: number; text: string; kind: DiffKind; path: string }

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const lit = (v: unknown): string => JSON.stringify(v);

/** Render `v` as pretty lines, all marked with `kind`. */
function render(v: unknown, depth: number, kind: DiffKind, path: string, key: string | null, comma: boolean, out: DiffLine[]): void {
  const k = key === null ? '' : `${JSON.stringify(key)}: `;
  const c = comma ? ',' : '';
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 0) { out.push({ depth, text: `${k}{}${c}`, kind, path }); return; }
    out.push({ depth, text: `${k}{`, kind, path });
    keys.forEach((kk, i) => render(v[kk], depth + 1, kind, path ? `${path}.${kk}` : kk, kk, i < keys.length - 1, out));
    out.push({ depth, text: `}${c}`, kind, path });
  } else if (Array.isArray(v)) {
    if (v.length === 0) { out.push({ depth, text: `${k}[]${c}`, kind, path }); return; }
    out.push({ depth, text: `${k}[`, kind, path });
    v.forEach((x, i) => render(x, depth + 1, kind, `${path}[]`, null, i < v.length - 1, out));
    out.push({ depth, text: `]${c}`, kind, path });
  } else out.push({ depth, text: `${k}${lit(v)}${c}`, kind, path });
}

function walk(a: unknown, b: unknown, depth: number, path: string, key: string | null, comma: boolean, out: DiffLine[]): void {
  if (isObj(a) && isObj(b)) {
    const keys = [...Object.keys(a)]; for (const k of Object.keys(b)) if (!keys.includes(k)) keys.push(k);
    const k0 = key === null ? '' : `${JSON.stringify(key)}: `;
    out.push({ depth, text: `${k0}{`, kind: 'same', path });
    keys.forEach((k, i) => {
      const last = i === keys.length - 1; const p = path ? `${path}.${k}` : k;
      if (!(k in a)) render(b[k], depth + 1, 'added', p, k, !last, out);
      else if (!(k in b)) render(a[k], depth + 1, 'removed', p, k, !last, out);
      else walk(a[k], b[k], depth + 1, p, k, !last, out);
    });
    out.push({ depth, text: `}${comma ? ',' : ''}`, kind: 'same', path });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    const k0 = key === null ? '' : `${JSON.stringify(key)}: `;
    if (a.length === 0) { out.push({ depth, text: `${k0}[]${comma ? ',' : ''}`, kind: 'same', path }); return; }
    out.push({ depth, text: `${k0}[`, kind: 'same', path });
    a.forEach((x, i) => walk(x, b[i], depth + 1, `${path}[]`, null, i < a.length - 1, out));
    out.push({ depth, text: `]${comma ? ',' : ''}`, kind: 'same', path });
    return;
  }
  if (JSON.stringify(a) === JSON.stringify(b)) { render(a, depth, 'same', path, key, comma, out); return; }
  render(a, depth, 'removed', path, key, comma, out); render(b, depth, 'added', path, key, comma, out);
}

export function jsonDiff(before: unknown, after: unknown): DiffLine[] {
  const out: DiffLine[] = [];
  walk(before, after, 0, '', null, false, out);
  return out;
}

export function addedPaths(lines: DiffLine[]): string[] { return [...new Set(lines.filter((l) => l.kind === 'added' && /^"[^"]+":/.test(l.text)).map((l) => l.path))]; }
export function removedPaths(lines: DiffLine[]): string[] { return [...new Set(lines.filter((l) => l.kind === 'removed' && /^"[^"]+":/.test(l.text)).map((l) => l.path))]; }
