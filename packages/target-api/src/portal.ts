// A tiny "student portal" used by the demo: it renders ONLY the fields its UI needs, while the raw HTTP response is shown next to it
// (exactly what the browser's Network tab would show). Static, contains no student data, needs no secrets; the user pastes a token which stays in page memory.
export const PORTAL_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Student portal (FieldFence demo)</title>
<style>
 body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#14161a} main{max-width:1000px;margin:24px auto;padding:0 16px}
 h1{font-size:20px;margin:0 0 4px} p.lead{margin:0 0 16px;color:#4a5160}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px} @media(max-width:760px){.grid{grid-template-columns:1fr}}
 section{background:#fff;border:1px solid #d9dde4;border-radius:8px;padding:14px 16px} h2{font-size:14px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em;color:#4a5160}
 table{border-collapse:collapse;width:100%} th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #eceff3}
 pre{margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.5 ui-monospace,monospace} .hid{background:#ffe3e3;color:#8a0f0f;font-weight:600;display:block}
 .ok{color:#14532d} label{display:block;font-weight:600;margin:0 0 4px} input{width:100%;box-sizing:border-box;padding:6px 8px;font:inherit} button{margin-top:8px;padding:6px 14px;font:inherit}
 #verdict{margin-top:12px;padding:8px 10px;border-radius:6px} .good{background:#e3f5e8;color:#14532d} .bad{background:#ffe3e3;color:#8a0f0f}
</style></head><body><main>
<h1>My marks</h1><p class="lead">Left: what the page shows the student. Right: what the server actually sent (the browser's Network tab). Fields the page does not display are highlighted.</p>
<section style="margin-bottom:16px"><label for="tok">Student access token (kept in this page's memory only)</label><input id="tok" type="password" autocomplete="off" spellcheck="false">
<button id="go" type="button">Load my marks</button></section>
<div class="grid"><section aria-live="polite"><h2>What the page shows</h2><div id="ui" class="lead">Nothing loaded yet.</div></section>
<section><h2>What the network returned</h2><pre id="raw">—</pre><div id="verdict" role="status"></div></section></div>
</main><script src="/portal.js"></script></body></html>`;

export const PORTAL_JS = `(() => {
 'use strict';
 const SHOWN = new Set(['student_id', 'marks[].course', 'marks[].score']); // the only fields the UI uses
 const $ = (id) => document.getElementById(id);
 const el = (t, txt, cls) => { const e = document.createElement(t); if (txt !== undefined) e.textContent = txt; if (cls) e.className = cls; return e; };
 function lines(v, path, indent, out, key) {
  const pad = '  '.repeat(indent); const k = key === undefined ? '' : JSON.stringify(key) + ': ';
  if (Array.isArray(v)) { out.push({ t: pad + k + '[', hidden: false }); v.forEach((x, i) => lines(x, path + '[]', indent + 1, out)); out.push({ t: pad + ']', hidden: false }); return; }
  if (v && typeof v === 'object') { out.push({ t: pad + k + '{', hidden: false }); for (const [a, b] of Object.entries(v)) lines(b, path ? path + '.' + a : a, indent + 1, out, a); out.push({ t: pad + '}', hidden: false }); return; }
  out.push({ t: pad + k + JSON.stringify(v), hidden: !SHOWN.has(path) });
 }
 $('go').addEventListener('click', async () => {
  const ui = $('ui'), raw = $('raw'), verdict = $('verdict'); ui.textContent = 'Loading…'; raw.textContent = ''; verdict.textContent = ''; verdict.className = '';
  let res, body;
  try { res = await fetch('/api/students/101/marks', { headers: { Authorization: 'Bearer ' + $('tok').value.trim() } }); body = await res.json(); }
  catch (e) { ui.textContent = 'Request failed.'; return; }
  if (!res.ok) { ui.textContent = 'Server answered HTTP ' + res.status + '.'; raw.textContent = JSON.stringify(body, null, 2); return; }
  ui.textContent = '';
  const t = el('table'); const h = el('tr'); h.append(el('th', 'Course'), el('th', 'Score')); t.append(h);
  for (const m of body.marks || []) { const r = el('tr'); r.append(el('td', String(m.course)), el('td', String(m.score))); t.append(r); }
  ui.append(t);
  const out = []; lines(body, '', 0, out); raw.textContent = '';
  let hidden = 0; for (const l of out) { const s = el('span', l.t, l.hidden ? 'hid' : ''); if (!l.hidden) s.style.display = 'block'; raw.append(s); if (l.hidden) hidden++; }
  verdict.className = hidden ? 'bad' : 'good';
  verdict.textContent = hidden ? hidden + ' field(s) were sent to this browser that the page never displays. Hiding them in the UI does not protect them.' : 'Every field in the response is one the page displays.';
 });
})();`;
