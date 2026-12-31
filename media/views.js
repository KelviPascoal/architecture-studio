// Views built from the analysis snapshot. All text goes through text nodes.
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(k => k !== null && k !== undefined && k !== false && k !== 0));
  return node;
};
const svg = (tag, attrs = {}, ...kids) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const tag = (text, cls) => el('span', { className: 'tag ' + (cls || ''), textContent: text });
const grow = () => el('span', { className: 'grow' });

function openFile(path, line) { api.postMessage({ type: 'open', path, line }); }
function fileRow(f, git, label, depth = 0) {
  const g = git[f.path] || {}, issue = f.issues[0];
  return el('button', {
    className: 'row d' + Math.min(depth, 8), title: f.issues.map(i => `Line ${i.line}: ${i.text}\n${i.code}`).join('\n\n') || f.path,
    onclick: () => openFile(f.path, issue && issue.line),
  }, el('span', { className: 'name ' + (g.w ? 'w-c' : g.s ? 's-c' : ''), textContent: label }), grow(),
    issue && tag(issue.text + (f.issues.length > 1 ? ` +${f.issues.length - 1}` : ''), 'suspect'),
    g.s && tag(g.s + ' staged', 's-c'), g.w && tag(g.w + ' changed', 'w-c'));
}

const layerOf = module => {
  const m = module.includes(':') ? module.split(':')[1] : module;
  if (m.startsWith('features/')) return 'features';
  if (m === 'app' || m === 'pages') return 'app';
  if (['shared', 'components', 'hooks', 'lib', 'utils', 'types', 'helpers'].includes(m)) return 'shared';
  return 'other';
};

function structureView(snapshot, git, ui) {
  const root = { dirs: new Map(), files: [], count: 0, issues: 0, staged: 0, changed: 0 };
  for (const f of snapshot.files) {
    const g = git[f.path] || {};
    if (ui.changesOnly && !g.s && !g.w) continue;
    const parts = f.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [], count: 0, issues: 0, staged: 0, changed: 0 });
      node = node.dirs.get(part);
      node.count++; node.issues += f.issues.length; node.staged += g.s ? 1 : 0; node.changed += g.w ? 1 : 0;
    }
    node.files.push(f);
  }
  const box = el('div', { className: 'tree' }, el('label', { className: 'check' },
    el('input', { type: 'checkbox', checked: ui.changesOnly, onchange: e => { ui.changesOnly = e.target.checked; render(); } }), ' Changes only'));
  // Closed folders are not drawn, which keeps large projects light.
  const draw = (node, path, depth) => {
    for (const [name, dir] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      const key = path + name + '/';
      const isOpen = ui.changesOnly || ui.folders.has(key);
      box.append(el('button', {
        className: 'row d' + Math.min(depth, 8), ariaExpanded: String(isOpen),
        onclick: () => { ui.folders.has(key) ? ui.folders.delete(key) : ui.folders.add(key); render(); },
      }, el('span', { textContent: (isOpen ? '▾ ' : '▸ ') + name + '/' }), el('span', { className: 'muted', textContent: dir.count }), grow(),
        dir.issues && tag(dir.issues + ' suspect', 'suspect'), dir.staged && tag(dir.staged + ' staged', 's-c'), dir.changed && tag(dir.changed + ' changed', 'w-c')));
      if (!isOpen) continue;
      for (const d of snapshot.docs.filter(d => d.folder + '/' === key)) {
        box.append(el('button', { className: 'row doc d' + Math.min(depth + 1, 8), title: d.summary, onclick: () => api.postMessage({ type: 'doc', path: d.path }) }, 'Documentation: ' + name));
      }
      draw(dir, key, depth + 1);
    }
    for (const f of node.files) box.append(fileRow(f, git, f.path.split('/').pop(), depth));
  };
  draw(root, '', 0);
  if (ui.changesOnly && !root.files.length && !root.dirs.size) box.append(el('p', { textContent: 'No changed source files.' }));
  return box;
}

function graphView(snapshot, git, ui) {
  const prefix = m => m.includes(':') ? m.split(':')[0] : '';
  const apps = [...new Set(snapshot.files.map(f => prefix(f.module)))].sort();
  if (!apps.includes(ui.app)) ui.app = apps.find(a => !a) ?? apps[0];
  const modules = [...new Set(snapshot.files.filter(f => !f.test && prefix(f.module) === ui.app).map(f => f.module))].sort();
  const columns = ['app', 'features', 'shared', 'other'].map(layer => [layer, modules.filter(m => layerOf(m) === layer)]).filter(c => c[1].length);
  const W = 176, H = 40, GAPX = 110, GAPY = 16, pos = new Map();
  columns.forEach(([, list], x) => list.forEach((m, y) => pos.set(m, { x: 8 + x * (W + GAPX), y: 30 + y * (H + GAPY) })));
  const width = 16 + columns.length * (W + GAPX), height = 46 + Math.max(1, ...columns.map(c => c[1].length)) * (H + GAPY);
  const image = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Module dependency graph' });
  columns.forEach(([layer], x) => image.append(svg('text', { x: 8 + x * (W + GAPX), y: 16, class: 'col' }, layer)));
  const labels = [];
  for (const [key, count] of Object.entries(snapshot.links)) {
    const [from, to] = key.split('>'), a = pos.get(from), b = pos.get(to);
    if (!a || !b) continue;
    const suspect = snapshot.suspectLinks.includes(key);
    const active = !ui.module || from === ui.module || to === ui.module;
    const right = b.x > a.x, same = a.x === b.x;
    const x1 = right || same ? a.x + W : a.x, x2 = same ? b.x + W : right ? b.x : b.x + W;
    const y1 = a.y + H / 2 - (same ? 6 : 0), y2 = b.y + H / 2 + (same ? 6 : 0);
    const c1 = same ? x1 + 70 : (x1 + x2) / 2, c2 = same ? x2 + 70 : (x1 + x2) / 2;
    const cls = 'edge' + (suspect ? ' warn' : '') + (active ? '' : ' dim') + (ui.module && active ? ' hot' : '');
    image.append(svg('path', { d: `M${x1} ${y1} C${c1} ${y1} ${c2} ${y2} ${x2} ${y2}`, class: cls }, svg('title', {}, `${from} imports ${to}: ${count}`)));
    image.append(svg('circle', { cx: x2, cy: y2, r: 3, class: 'end' + (suspect ? ' warn' : '') + (active ? '' : ' dim') }));
    if (ui.module && active) labels.push(svg('text', { x: same ? x1 + 56 : (x1 + x2) / 2, y: (y1 + y2) / 2 - 3, class: 'count' }, String(count)));
  }
  for (const [m, p] of pos) {
    const name = m.includes(':') ? m.split(':')[1] : m;
    const toggle = () => { ui.module = ui.module === m ? '' : m; render(); };
    const node = svg('g', { class: 'node' + (ui.module === m ? ' on' : ''), tabindex: '0', role: 'button', 'aria-label': name },
      svg('rect', { x: p.x, y: p.y, width: W, height: H, rx: 6 }),
      svg('text', { x: p.x + W / 2, y: p.y + H / 2 + 4 }, name.length > 24 ? name.slice(0, 23) + '…' : name), svg('title', {}, m));
    node.addEventListener('click', toggle);
    node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    image.append(node);
  }
  image.append(...labels);
  return el('div', {},
    apps.length > 1 && el('label', {}, 'Application ', (() => {
      const select = el('select', { onchange: e => { ui.app = e.target.value; ui.module = ''; render(); } }, ...apps.map(a => el('option', { value: a, textContent: a || '(root)' })));
      select.value = ui.app;
      return select;
    })()),
    el('p', { className: 'muted', textContent: 'Click a module to isolate its imports and see the counts. Blue: import found. Dashed amber: suspect. Test files are excluded.' }),
    el('div', { className: 'graph' }, image));
}

function findings(snapshot) {
  const out = [];
  for (const f of snapshot.files) for (const i of f.issues) out.push({ path: f.path, line: i.line, title: i.text, detail: i.code });
  return out;
}

function validationView(snapshot, git, ui) {
  const box = el('div', {});
  const item = (path, line, title, detail) => el('button', { className: 'card', onclick: () => openFile(path, line) },
    el('b', { textContent: title }), el('span', { className: 'mono muted', textContent: path + (line ? ':' + line : '') }), detail && el('span', { className: 'mono', textContent: detail }));
  const section = (title, note, items, cls) => {
    box.append(el('h2', {}, title + ' ', tag(String(items.length), items.length ? cls : '')), el('p', { className: 'muted', textContent: note }), ...items.slice(0, ui.limit));
    if (items.length > ui.limit) box.append(el('button', { textContent: `Show more (${items.length - ui.limit})`, onclick: () => { ui.limit += 100; render(); } }));
  };
  section('Boundary imports', 'Suspect: these follow common conventions, not rules declared by your project.',
    findings(snapshot).map(x => item(x.path, x.line, x.title, x.detail)), 'suspect');
  section('Import cycles', 'Files that import each other, directly or through others. Type-only imports and tests are ignored.',
    snapshot.cycles.map(c => item(c[0], 1, `${c.length} files in a cycle`, c.slice(0, 6).join('  |  ') + (c.length > 6 ? '  | …' : ''))), 'suspect');
  section('Unresolved imports', 'Local paths that did not resolve. Check the file name or your tsconfig aliases.',
    snapshot.unresolved.map(u => item(u.path, u.line, u.spec)), 'suspect');
  return box;
}

function metrics(snapshot) {
  const sizes = new Map();
  for (const f of snapshot.files) sizes.set(f.module, (sizes.get(f.module) || 0) + 1);
  return {
    sizes: [...sizes].sort((a, b) => b[1] - a[1]),
    totals: [['source files', snapshot.files.length], ['test files', snapshot.files.filter(f => f.test).length], ['internal imports', snapshot.imports],
      ['modules', sizes.size], ['external packages', snapshot.externals.length], ['import cycles', snapshot.cycles.length],
      ['unresolved imports', snapshot.unresolved.length], ['files over 300 lines', snapshot.files.filter(f => f.lines > 300).length]],
    largest: [...snapshot.files].sort((a, b) => b.lines - a.lines).slice(0, 10),
    used: snapshot.files.filter(f => f.usedBy).sort((a, b) => b.usedBy - a.usedBy).slice(0, 10),
  };
}

function insightsView(snapshot) {
  const m = metrics(snapshot), max = m.sizes[0] ? m.sizes[0][1] : 1;
  const list = (title, files, value) => [el('h2', { textContent: title }), ...files.map(f => el('button', { className: 'row', onclick: () => openFile(f.path) },
    el('span', { className: 'name mono', textContent: f.path }), grow(), el('span', { textContent: value(f) })))];
  return el('div', {},
    el('div', { className: 'stats' }, ...m.totals.map(([label, v]) => el('div', { className: 'stat' }, el('b', { textContent: v.toLocaleString('en-US') }), el('span', { className: 'muted', textContent: label })))),
    el('h2', { textContent: 'Files per module' }),
    ...m.sizes.map(([name, n]) => el('div', { className: 'bar' }, el('span', { className: 'mono', textContent: name }), el('progress', { max, value: n }), el('span', { textContent: n }))),
    ...list('Largest files', m.largest, f => f.lines + ' lines'),
    ...list('Most imported files', m.used, f => 'used by ' + f.usedBy));
}

function report(snapshot) {
  const count = { features: 0, app: 0, shared: 0, other: 0 };
  // Tests, scripts and tooling folders say little about architecture, so shares cover app code only.
  for (const f of snapshot.files) if (!f.test) count[layerOf(f.module)]++;
  const total = count.features + count.app + count.shared || 1;
  const dirs = new Set(snapshot.files.flatMap(f => f.path.split('/').slice(0, -1)));
  const has = (...names) => names.filter(n => dirs.has(n));
  const features = new Set(snapshot.files.map(f => f.module).filter(m => layerOf(m) === 'features'));
  const layered = has('controllers', 'services', 'repositories', 'controller', 'service', 'repository');
  const typed = has('components', 'hooks', 'utils', 'helpers', 'services', 'types');
  const fsd = has('entities', 'widgets', 'features', 'shared', 'pages');
  const atomic = has('atoms', 'molecules', 'organisms');
  const hex = has('domain', 'ports', 'adapters', 'infrastructure', 'usecases', 'use-cases');
  const pct = n => Math.round(n * 100 / total) + '%';
  const predominant = features.size >= 3 && count.features / total >= 0.25 ? 'Feature-based' : features.size ? 'Mixed: features and technical types' : layered.length >= 2 ? 'Layered' : typed.length >= 3 ? 'Grouped by technical type' : 'No predominant pattern found';
  const patterns = [
    ['Feature-based', features.size ? 'Detected' : 'Not found', features.size ? `${features.size} feature modules hold ${pct(count.features)} of the files.` : 'No features folder with modules.'],
    ['Grouped by type', typed.length ? 'Present' : 'Not found', typed.length ? 'Folders: ' + typed.join(', ') : 'No technical type folders.'],
    ['Feature-Sliced Design', has('entities', 'widgets').length && fsd.length >= 4 ? 'Detected' : fsd.length >= 3 ? 'Partial' : 'Not found', fsd.length ? 'Folders: ' + fsd.join(', ') : 'No matching folders.'],
    ['Layered', layered.length >= 2 ? 'Detected' : 'Not found', layered.length ? 'Folders: ' + layered.join(', ') : 'No matching folders.'],
    ['Atomic Design', atomic.length >= 2 ? 'Detected' : 'Not found', atomic.length ? 'Folders: ' + atomic.join(', ') : 'No matching folders.'],
    ['Hexagonal / Clean', hex.length >= 3 ? 'Detected' : hex.length ? 'Partial' : 'Not found', hex.length ? 'Folders: ' + hex.join(', ') : 'No matching folders.'],
  ];
  const points = [];
  if (features.size && count.shared) points.push(`Mixed organization: feature modules (${pct(count.features)}) live next to shared code grouped by type (${pct(count.shared)}). This is common; keep shared code free of feature knowledge.`);
  const issues = findings(snapshot);
  if (issues.length) points.push(`${issues.length} imports cross a common boundary. See Validation.`);
  if (snapshot.cycles.length) points.push(`${snapshot.cycles.length} import cycles (acyclic dependencies principle).`);
  const big = snapshot.files.filter(f => f.lines > 300).length;
  if (big) points.push(`${big} files have more than 300 lines. Check whether they do more than one thing.`);
  if (!snapshot.files.some(f => f.test)) points.push('No test files were found.');
  return { predominant, share: `Of the application code: by feature ${pct(count.features)}, shared ${pct(count.shared)}, app ${pct(count.app)}.`, patterns, points };
}

function reportView(snapshot) {
  const r = report(snapshot);
  const note = 'Patterns are detected from folder names and imports. They are hints, not a grade.';
  const markdown = () => ['# Architecture report: ' + document.body.dataset.project, '', `**Predominant:** ${r.predominant}`, '', r.share, '', '## Patterns checked', '',
    ...r.patterns.map(p => `- **${p[0]}:** ${p[1]}. ${p[2]}`), '', '## Points to review', '', ...(r.points.length ? r.points.map(p => '- ' + p) : ['- Nothing found by these checks.']), '', note, ''].join('\n');
  return el('article', {},
    el('p', { className: 'muted', textContent: 'Predominant architecture' }), el('h2', { className: 'big', textContent: r.predominant }), el('p', { textContent: r.share }),
    el('button', { textContent: 'Export Markdown', onclick: () => api.postMessage({ type: 'export', text: markdown() }) }),
    el('h2', { textContent: 'Patterns checked' }),
    ...r.patterns.map(([name, status, why]) => el('p', {}, el('b', { textContent: name + ' ' }), tag(status, status === 'Detected' ? 'w-c' : ''), el('br'), why)),
    el('h2', { textContent: 'Points to review' }),
    ...(r.points.length ? r.points : ['Nothing found by these checks. That does not prove the project is healthy.']).map(p => el('p', { textContent: p })),
    el('p', { className: 'muted', textContent: note }));
}
