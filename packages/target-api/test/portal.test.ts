import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { PORTAL_JS } from '../src/portal';
import { VARIANTS, start } from './helpers';

test('portal: static page + script are public, carry a strict CSP, have no inline script, no tokens and never use innerHTML', async () => {
  const s = await start(VARIANTS.v1, false);
  try {
    const page = await fetch(s.base + '/portal'); const html = await page.text();
    assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline script'); for (const t of Object.values(s.tokens)) assert.ok(!html.includes(t));
    assert.equal((await fetch(s.base + '/portal.js')).status, 200); assert.doesNotMatch(PORTAL_JS, /innerHTML|outerHTML|document\.write|eval\(/);
    assert.equal((await fetch(s.base + '/api/students/101')).status, 401, 'the API itself is still authenticated');
  } finally { await s.close(); }
});

// Minimal fake DOM so the real page script can run in-process against the real API.
function runPortal(token: string, base: string) {
  class El { children: El[] = []; textContent = ''; className = ''; style: Record<string, string> = {}; value = ''; listeners: Record<string, () => Promise<void>> = {};
    append(...c: El[]) { this.children.push(...c); } addEventListener(n: string, f: () => Promise<void>) { this.listeners[n] = f; } }
  const els: Record<string, El> = { tok: new El(), go: new El(), ui: new El(), raw: new El(), verdict: new El() }; els.tok!.value = token;
  const ctx = { document: { getElementById: (i: string) => els[i], createElement: () => new El() }, fetch: (p: string, i: RequestInit) => fetch(base + p, i), JSON, Set, String, console };
  vm.runInNewContext(PORTAL_JS, ctx);
  return { els, click: () => els.go!.listeners.click!() };
}

for (const [name, variant, expectHidden] of [['clean v1', 'v1', false], ['v2 (+grade_explanation on marks)', 'v2', true]] as const) {
  test(`portal behaviour with ${name}: UI output is identical, the raw panel ${expectHidden ? 'highlights the extra field' : 'highlights nothing'}`, async () => {
    const s = await start(VARIANTS[variant], false);
    try {
      const p = runPortal(s.tokens.s101, s.base); await p.click();
      const rows = p.els.ui!.children[0]!.children.length; assert.equal(rows, 3, 'header + 2 courses, whatever the server sent');
      const spans = p.els.raw!.children; const hidden = spans.filter((x) => x.className === 'hid').map((x) => x.textContent.trim());
      if (expectHidden) { assert.ok(hidden.some((t) => t.startsWith('"grade_explanation"')), JSON.stringify(hidden)); assert.match(p.els.verdict!.textContent, /never displays/); assert.equal(p.els.verdict!.className, 'bad'); }
      else { assert.deepEqual(hidden, []); assert.equal(p.els.verdict!.className, 'good'); }
    } finally { await s.close(); }
  });
}
