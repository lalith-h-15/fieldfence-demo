// extract.ts: JSON body -> property paths, implementing the FROZEN Revision 2.3.5 extraction contract
// (supplied by the project owner). Rule numbers below refer to that contract.
//
//  1. {} is a terminal leaf: emit the parent path. Non-empty objects are structural: recurse, emit nothing.
//  2. [] emits "parent[]". Array of primitives emits "parent" (no brackets). Array of objects recurses as
//     "parent[].child". A naked object-array container path is never emitted.
//  3. null is a terminal leaf: emit the parent path.
//  4. Unsupported: root-level array (UNSUPPORTED_STRUCTURE), array directly inside an array
//     (SHAPE_MISMATCH_ERROR), mixed-type array (MalformedPayloadException), property names containing
//     "." "[" "]" (UNSUPPORTED_STRUCTURE; never interpreted as path syntax).

export class ExtractionError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = code;
  }
}
export class UnsupportedStructureError extends ExtractionError {
  constructor(message: string) { super('UNSUPPORTED_STRUCTURE', message); }
}
export class ShapeMismatchError extends ExtractionError {
  constructor(message: string) { super('SHAPE_MISMATCH_ERROR', message); }
}
export class MalformedPayloadException extends ExtractionError {
  constructor(message: string) { super('MalformedPayloadException', message); }
}

import type { LeafKind } from './types';

export interface Extraction {
  /** Terminal leaves (ordinary matcher): primitives, nulls, empty objects, primitive arrays (bare parent path). */
  paths: Set<string>;
  /** Structural origin of each leaf path. The same text path can have an EMPTY_OBJECT leaf AND be an empty-array container. */
  leafKinds: Map<string, Set<LeafKind>>;
  /** Empty-array CONTAINER observations, keyed by "parent[]". Decided only by the frozen container rule. */
  emptyArrays: Map<string, unknown[]>;
  /** Every distinct array observation (deduped by key + emptiness) for the shape-manifest check. Never overwritten. */
  arrays: { key: string; value: unknown[] }[];
}

type JsonType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

function jsonType(v: unknown): JsonType {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  switch (typeof v) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'object': return 'object';
    default: throw new MalformedPayloadException(`Non-JSON value of type ${typeof v}`);
  }
}

export function extractPropertyPaths(body: unknown): Extraction {
  if (Array.isArray(body)) {
    throw new UnsupportedStructureError('Root-level JSON array is unsupported in the MVP');
  }
  if (jsonType(body) !== 'object') {
    throw new UnsupportedStructureError('Response body must be a JSON object');
  }

  const out: Extraction = { paths: new Set(), leafKinds: new Map(), emptyArrays: new Map(), arrays: [] };
  const seenArrays = new Set<string>();
  const addLeaf = (path: string, kind: LeafKind): void => {
    out.paths.add(path);
    const kinds = out.leafKinds.get(path) ?? new Set<LeafKind>();
    kinds.add(kind);
    out.leafKinds.set(path, kinds);
  };

  const walk = (value: unknown, path: string): void => {
    const t = jsonType(value);

    if (t === 'array') {
      const arr = value as unknown[];
      const obsKey = `${path}|${arr.length === 0}`;
      if (!seenArrays.has(obsKey)) { seenArrays.add(obsKey); out.arrays.push({ key: path, value: arr }); }
      if (arr.length === 0) {
        out.emptyArrays.set(`${path}[]`, arr);
        return;
      }
      const types = new Set(arr.map(jsonType));
      if (types.has('array')) {
        throw new ShapeMismatchError(`Array nested inside an array at "${path}" (multidimensional) is unsupported`);
      }
      if (types.size > 1) {
        throw new MalformedPayloadException(`Mixed-type array at "${path}": ${[...types].sort().join(', ')}`);
      }
      if (types.has('object')) {
        for (const el of arr) walk(el, `${path}[]`); // elements treated uniformly under "[]"
      } else {
        addLeaf(path, 'PRIMITIVE_ARRAY'); // primitive (incl. all-null) array: bare parent path
      }
      return;
    }

    if (t === 'object') {
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 0) {
        if (path !== '') addLeaf(path, 'EMPTY_OBJECT'); // empty object: terminal leaf (root {} has no parent path)
        return;
      }
      for (const k of keys) {
        if (/[.[\]]/.test(k)) {
          throw new UnsupportedStructureError(`Property name ${JSON.stringify(k)} contains reserved path characters`);
        }
        walk(obj[k], path === '' ? k : `${path}.${k}`);
      }
      return; // non-empty object: structural, own path not emitted
    }

    addLeaf(path, t === 'null' ? 'NULL' : 'VALUE'); // string / number / boolean / null leaf
  };

  walk(body, '');
  return out;
}
