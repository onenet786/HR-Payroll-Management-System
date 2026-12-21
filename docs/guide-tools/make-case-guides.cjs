// Writes the generated parts of the use-case and test-case guides from cases-data.cjs.
//   node docs/guide-tools/make-case-guides.cjs
// Then build each PDF (twice, with toc-pages.py in between, for page numbers):
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron docs/guide-tools/build-guide.cjs docs/use-case-guide docs/HR-Payroll-Use-Case-Guide.pdf
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron docs/guide-tools/build-guide.cjs docs/test-case-guide docs/HR-Payroll-Test-Case-Guide.pdf
'use strict';
const fs = require('fs');
const path = require('path');
const { actors, modules, useCases, testCases, tcShots } = require('./cases-data.cjs');

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = s => esc(s).replace(/"([^"]+)"/g, (m, t) => `<span class="ui">${t}</span>`);
const list = (items, tag = 'ul') => items.length ? `<${tag}>${items.map(i => `<li>${fmt(i)}</li>`).join('')}</${tag}>` : '<p>None.</p>';
const kindPill = k => k === 'neg' ? '<span class="pill neg">Error case</span>' : k === 'perm' ? '<span class="pill perm">Permission / limit</span>' : '<span class="pill">Normal path</span>';
const actorText = key => `${actors[key].name} — <b>${esc(actors[key].login)}</b>`;

// Sanity checks: every TC points at a UC, every UC is covered.
const ucIds = new Set(useCases.map(u => u.id));
for (const t of testCases) if (!ucIds.has(t.uc)) throw new Error(`${t.id} points at unknown ${t.uc}`);
const tcsFor = id => testCases.filter(t => t.uc === id).map(t => t.id);
for (const u of useCases) if (!tcsFor(u.id).length) console.warn(`warning: ${u.id} has no test case`);

// ---------------------------------------------------------------- use-case guide
const ucDir = path.join(__dirname, '..', 'use-case-guide', 'src');
let partNo = 1; // Part A is the static intro
const letter = i => String.fromCharCode(65 + i);
let ucHtml = '';
modules.forEach((m, mi) => {
  const L = letter(mi + partNo);
  const ucs = useCases.filter(u => u.mod === m.key);
  if (!ucs.length) return;
  ucHtml += `\n<div class="part"><div class="label">PART ${L}</div><div class="title">${esc(m.title)}</div><div class="lead">${esc(m.intro)}</div></div>\n`;
  ucs.forEach((u, i) => {
    ucHtml += `\n<h2 id="${u.id.toLowerCase()}"><span class="num">${L}${i + 1}</span>${u.id} — ${esc(u.title)}</h2>
<div class="card"><div class="hd"><span class="id">${u.id}</span><span>${esc(u.title)}</span></div><div class="bd">
<table>
<tr><td>Actor</td><td>${actorText(u.actors[0])}${u.actors.length > 1 ? `<br><span class="small">Also: ${u.actors.slice(1).map(k => esc(actors[k].name)).join(', ')}</span>` : ''}</td></tr>
<tr><td>Goal</td><td>${fmt(u.goal)}</td></tr>
<tr><td>Preconditions</td><td>${list(u.pre)}</td></tr>
<tr><td>Main success flow</td><td>${list(u.steps, 'ol')}</td></tr>
<tr><td>Alternative and error flows</td><td>${list(u.alt)}</td></tr>
<tr><td>End result</td><td>${fmt(u.result)}</td></tr>
<tr><td>Covered by</td><td>${tcsFor(u.id).join(', ')}</td></tr>
</table></div></div>
${u.shot ? `<figure><img src="../user-guide/shots/${u.shot}" style="max-height:95mm"><figcaption><b>${u.id}.</b> ${esc(u.title)}.</figcaption></figure>` : ''}\n`;
  });
});
fs.writeFileSync(path.join(ucDir, '20-use-cases.html'), ucHtml);

// actors x use cases matrix
const keys = Object.keys(actors);
const L2 = letter(modules.length + partNo);
let mx = `\n<div class="part"><div class="label">PART ${L2}</div><div class="title">Actors and use cases</div><div class="lead">Who takes part in each use case. ● main actor, ○ also involved.</div></div>
<h2 id="matrix"><span class="num">${L2}1</span>Actor × use-case matrix</h2>
<table class="matrix"><tr><th>Use case</th>${keys.map(k => `<th>${esc(actors[k].name)}</th>`).join('')}</tr>
${useCases.map(u => `<tr><td><b>${u.id}</b> ${esc(u.title)}</td>${keys.map(k => `<td>${u.actors[0] === k ? '●' : u.actors.includes(k) ? '○' : ''}</td>`).join('')}</tr>`).join('\n')}
</table>
<h2 id="actor-logins"><span class="num">${L2}2</span>Actor logins</h2>
<table><tr><th>Actor</th><th>Demo login</th><th>Use cases (main)</th></tr>
${keys.map(k => `<tr><td>${esc(actors[k].name)}</td><td>${esc(actors[k].login)}</td><td>${useCases.filter(u => u.actors[0] === k).map(u => u.id).join(', ') || '—'}</td></tr>`).join('\n')}
</table>
</body>
</html>
`;
fs.writeFileSync(path.join(ucDir, '90-matrix.html'), mx);

// ---------------------------------------------------------------- test-case guide
const tcDir = path.join(__dirname, '..', 'test-case-guide', 'src');
const smoke = testCases.filter(t => t.smoke);
let sm = `\n<h2 id="smoke"><span class="num">A3</span>Quick smoke test</h2>
<p>Run these ${smoke.length} checks first, after every install or update. If any fails, stop and report it before the full test.</p>
<table class="compact"><tr><th style="width:13%">ID</th><th>Check</th><th style="width:22%">Login</th><th style="width:9%">Pass</th><th style="width:9%">Fail</th></tr>
${smoke.map(t => `<tr><td><b>${t.id}</b></td><td>${esc(t.title)}</td><td>${esc(actors[t.who].login)}</td><td><span class="tick"></span></td><td><span class="tick"></span></td></tr>`).join('\n')}
</table>
`;
fs.writeFileSync(path.join(tcDir, '15-smoke.html'), sm);

let tcHtml = '';
modules.forEach((m, mi) => {
  const L = letter(mi + partNo);
  const tcs = testCases.filter(t => t.uc.split('-')[1] === m.key);
  if (!tcs.length) return;
  tcHtml += `\n<div class="part"><div class="label">PART ${L}</div><div class="title">${esc(m.title)}</div><div class="lead">${esc(m.intro)} ${tcs.length} test cases.</div></div>\n`;
  tcHtml += `\n<h2 id="tc-${m.key.toLowerCase()}"><span class="num">${L}1</span>${esc(m.title)} — test cases</h2>\n`;
  tcs.forEach(t => {
    const u = useCases.find(x => x.id === t.uc);
    tcHtml += `<div class="card"><div class="hd"><span class="id">${t.id}</span><span>${esc(t.title)}</span>${kindPill(t.kind)}</div><div class="bd">
<table>
<tr><td>Verifies</td><td>${t.uc} — ${esc(u.title)}</td></tr>
<tr><td>Role and login</td><td>${actorText(t.who)}</td></tr>
<tr><td>Preconditions / demo data</td><td>${fmt(t.pre)}</td></tr>
<tr><td>Steps</td><td>${list(t.steps, 'ol')}</td></tr>
<tr><td>Test data</td><td>${fmt(t.data)}</td></tr>
<tr><td>Expected result</td><td>${fmt(t.expected)}</td></tr>
</table></div>
<div class="result"><div style="flex:0 0 32%"><b>Pass / Fail:</b> <span class="tick"></span> Pass &nbsp; <span class="tick"></span> Fail</div><div><b>Notes:</b></div></div></div>
${tcShots[t.id] ? `<figure><img src="../user-guide/shots/${tcShots[t.id][0]}" style="max-height:80mm"><figcaption><b>${t.id}.</b> ${esc(tcShots[t.id][1])}</figcaption></figure>\n` : ''}`;
  });
});
fs.writeFileSync(path.join(tcDir, '20-test-cases.html'), tcHtml);

const L3 = letter(modules.length + partNo);
let sum = `\n<div class="part"><div class="label">PART ${L3}</div><div class="title">Summary and sign-off</div><div class="lead">All ${testCases.length} test cases on one list. Tick the result, then sign below.</div></div>
<h2 id="summary"><span class="num">${L3}1</span>Summary of all test cases</h2>
<table class="compact"><tr><th style="width:12%">ID</th><th>Test case</th><th style="width:12%">Use case</th><th style="width:12%">Type</th><th style="width:7%">Pass</th><th style="width:7%">Fail</th><th style="width:16%">Notes</th></tr>
${testCases.map(t => `<tr><td><b>${t.id}</b></td><td>${esc(t.title)}</td><td>${t.uc}</td><td>${t.kind === 'neg' ? 'Error' : t.kind === 'perm' ? 'Permission' : 'Normal'}</td><td><span class="tick"></span></td><td><span class="tick"></span></td><td></td></tr>`).join('\n')}
</table>
<h2 id="signoff"><span class="num">${L3}2</span>Sign-off</h2>
<div class="signoff">
<p>Tester:<span></span> Date:<span></span></p>
<p>Passed:<span style="min-width:20mm"></span> of ${testCases.length} &nbsp; Failed:<span style="min-width:20mm"></span> &nbsp; Not run:<span style="min-width:20mm"></span></p>
<p>Version / build tested:<span style="min-width:40mm"></span> Signature:<span style="min-width:40mm"></span></p>
</div>
</body>
</html>
`;
fs.writeFileSync(path.join(tcDir, '90-summary.html'), sum);

console.log(`use cases: ${useCases.length}, test cases: ${testCases.length}, smoke: ${smoke.length}`);
