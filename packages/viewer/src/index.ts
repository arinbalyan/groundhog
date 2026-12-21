import { failureSignature, type TraceFile } from "@arinbalyan/groundhog-protocol";

/** Short human-readable lines describing a trace, for terminals and CI logs. */
export function summarizeTrace(trace: TraceFile): string[] {
  const { header, result, events } = trace;
  const lines: string[] = [];
  lines.push(`scenario  ${header.scenario.name}`);
  lines.push(`seed      ${header.seed}`);
  lines.push(`status    ${result.status}${result.failure ? ` (${result.failure.kind})` : ""}`);
  if (result.failure) {
    lines.push(`failure   ${result.failure.message}${result.failure.check ? ` [check ${result.failure.check}]` : ""}`);
    lines.push(`signature ${failureSignature(result.failure)}`);
  }
  lines.push(`sim time  ${result.simTimeMs} ms`);
  lines.push(`steps     ${result.steps}`);
  lines.push(`faults    ${header.faults.length}`);
  lines.push(`hash      ${result.hash}`);
  const counts = new Map<string, number>();
  for (const event of events) counts.set(event.kind, (counts.get(event.kind) ?? 0) + 1);
  const kinds = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${kind}×${count}`);
  lines.push(`events    ${events.length}${kinds.length > 0 ? ` (${kinds.join(", ")})` : ""}`);
  return lines;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Standalone HTML timeline viewer with the trace embedded as JSON. */
export function renderTraceHtml(trace: TraceFile): string {
  const title = `Groundhog trace: ${trace.header.scenario.name} seed ${trace.header.seed}`;
  const embedded = JSON.stringify(trace).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: dark; --bg:#0f1115; --panel:#171a21; --line:#262b36; --text:#d7dce5; --dim:#8b94a7; --bad:#ff6b6b; --ok:#4ade80; --accent:#f0b429; }
* { box-sizing: border-box; }
body { margin:0; font:13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background:var(--bg); color:var(--text); }
header { padding:18px 22px; border-bottom:1px solid var(--line); background:var(--panel); }
h1 { font-size:16px; margin:0 0 6px; }
.meta { color:var(--dim); display:flex; gap:18px; flex-wrap:wrap; }
.badge { padding:1px 8px; border-radius:999px; border:1px solid var(--line); }
.badge.failed, .badge.error { color:var(--bad); border-color:var(--bad); }
.badge.passed { color:var(--ok); border-color:var(--ok); }
.failure { margin-top:10px; color:var(--bad); }
main { display:grid; grid-template-columns: 190px 1fr; height: calc(100vh - 92px); }
aside { border-right:1px solid var(--line); padding:14px; overflow:auto; }
aside h2 { font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--dim); margin:0 0 8px; }
.node { display:block; width:100%; text-align:left; background:none; border:0; color:var(--text); padding:4px 6px; border-radius:4px; cursor:pointer; font:inherit; }
.node:hover { background:#20242d; }
.node.active { background:#2a2f3a; }
section { display:flex; flex-direction:column; overflow:hidden; }
.toolbar { padding:10px 14px; border-bottom:1px solid var(--line); display:flex; gap:10px; align-items:center; }
input { background:#0b0d11; border:1px solid var(--line); color:var(--text); padding:5px 8px; border-radius:4px; font:inherit; width:260px; }
.count { color:var(--dim); margin-left:auto; }
ol { list-style:none; margin:0; padding:0; overflow:auto; }
li { display:grid; grid-template-columns: 90px 130px 1fr; gap:10px; padding:4px 14px; border-bottom:1px solid #1b1f27; }
li:hover { background:#151920; }
.t { color:var(--dim); text-align:right; }
.kind { color:var(--accent); }
.node-tag { color:#7dd3fc; }
.data { color:var(--text); overflow-wrap:anywhere; }
.hidden { display:none; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">
    <span class="badge ${trace.result.status}">${trace.result.status}</span>
    <span>${trace.result.simTimeMs} ms virtual</span>
    <span>${trace.result.steps} steps</span>
    <span>${trace.header.faults.length} faults</span>
    <span>hash ${escapeHtml(trace.result.hash.slice(0, 16))}…</span>
  </div>
  ${trace.result.failure ? `<div class="failure">${escapeHtml(trace.result.failure.message)}${trace.result.failure.check ? ` [check ${escapeHtml(trace.result.failure.check)}]` : ""}</div>` : ""}
</header>
<main>
  <aside>
    <h2>Nodes</h2>
    <div id="nodes"></div>
  </aside>
  <section>
    <div class="toolbar">
      <input id="filter" placeholder="filter events (kind, node, text)">
      <span class="count" id="count"></span>
    </div>
    <ol id="events"></ol>
  </section>
</main>
<script>
const trace = ${embedded};
const events = trace.events;
const nodes = [...new Set(events.map(e => e.node).filter(Boolean))];
let activeNode = null;
const nodesEl = document.getElementById('nodes');
const listEl = document.getElementById('events');
const filterEl = document.getElementById('filter');
const countEl = document.getElementById('count');
function nodeButton(name) {
  const b = document.createElement('button');
  b.className = 'node' + (activeNode === name ? ' active' : '');
  b.textContent = name;
  b.onclick = () => { activeNode = activeNode === name ? null : name; render(); };
  return b;
}
function renderNodes() {
  nodesEl.replaceChildren();
  const all = document.createElement('button');
  all.className = 'node' + (activeNode === null ? ' active' : '');
  all.textContent = 'all nodes';
  all.onclick = () => { activeNode = null; render(); };
  nodesEl.append(all);
  for (const node of nodes) nodesEl.append(nodeButton(node));
}
function render() {
  const query = filterEl.value.toLowerCase();
  const filtered = events.filter(e =>
    (activeNode === null || e.node === activeNode) &&
    (query === '' || [e.kind, e.node, JSON.stringify(e.data ?? {})].join(' ').toLowerCase().includes(query))
  );
  listEl.replaceChildren();
  for (const e of filtered) {
    const li = document.createElement('li');
    const t = document.createElement('span'); t.className = 't'; t.textContent = e.t + 'ms';
    const k = document.createElement('span'); k.className = 'kind'; k.textContent = e.kind;
    const d = document.createElement('span'); d.className = 'data';
    if (e.node) { const n = document.createElement('span'); n.className = 'node-tag'; n.textContent = '[' + e.node + '] '; d.append(n); }
    d.append(JSON.stringify(e.data ?? {}));
    li.append(t, k, d);
    listEl.append(li);
  }
  countEl.textContent = filtered.length + ' / ' + events.length;
  renderNodes();
}
filterEl.addEventListener('input', render);
render();
</script>
</body>
</html>
`;
}
