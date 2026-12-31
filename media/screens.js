// Screens laid out as in the approved prototypes: content on the left, evidence on the right.
const split = (main, side) => el('div', { className: 'split' }, el('div', { className: 'stage' }, ...main), el('aside', {}, ...side));
const heading = (title, note) => [el('h2', { className: 'head2', textContent: title }), note && el('p', { className: 'muted', textContent: note })];
const pick = (key, value) => () => { ui[key] = value; render(); };

// ---------- Loading ----------
function progressBox() {
  const p = state.progress || {};
  const steps = ['Finding files', 'Reading files', 'Finding services', 'Resolving dependencies'];
  const at = Math.max(0, steps.indexOf(p.phase));
  return el('div', { className: 'loader', role: 'status' }, el('h2', { textContent: t('Analyzing your project…') }),
    el('p', { className: 'muted', textContent: t('You can keep using the editor meanwhile.') }),
    ...steps.map((name, i) => el('div', { className: 'step ' + (i < at ? 'done' : i === at ? 'now' : '') }, el('i'), el('span', { textContent: t(name) }), grow(),
      i === at && p.total ? el('span', { textContent: t('{0} of {1}', p.done.toLocaleString(), p.total.toLocaleString()) }) : null)),
    el('progress', { max: steps.length, value: at + (p.total ? p.done / p.total : 0) }),
    el('button', { textContent: t('Cancel'), onclick: () => api.postMessage({ type: 'cancel' }) }));
}

// ---------- Modules with their files ----------
function moduleCards(snapshot, git, ui) {
  const modules = new Map();
  for (const f of snapshot.files) (modules.get(f.module) || modules.set(f.module, []).get(f.module)).push(f);
  const grid = el('div', { className: 'modules' });
  for (const [name, files] of [...modules].sort((a, b) => a[0].localeCompare(b[0]))) {
    const c = {
      violation: files.reduce((n, f) => n + f.issues.filter(i => i.level === 'violation').length, 0),
      suspect: files.reduce((n, f) => n + f.issues.filter(i => i.level === 'suspect').length, 0),
      staged: files.filter(f => git[f.path]?.s).length, changed: files.filter(f => git[f.path]?.w).length,
    };
    const folder = folderOf(name, files), open = ui.modules.has(name);
    const card = el('section', { className: 'module' + (c.changed ? ' w' : c.staged ? ' s' : '') });
    card.append(el('button', { className: 'row', ariaExpanded: String(open), onclick: () => { open ? ui.modules.delete(name) : ui.modules.add(name); save(); render(); } },
      el('span', { textContent: open ? '▾' : '▸' }), el('b', { className: 'name', textContent: name }), el('span', { className: 'muted', textContent: String(files.length) }), grow(), ...counts(c)));
    const doc = snapshot.docs.find(d => d.folder === folder);
    if (doc) card.append(el('button', { className: 'row doc', title: doc.summary, onclick: () => openDoc(doc.path) }, t('Documentation: {0}', folder.split('/').pop())));
    if (open) card.append(...files.map(f => fileRow(f.path, f, git, f.path.startsWith(folder + '/') ? f.path.slice(folder.length + 1) : f.path)));
    grid.append(card);
  }
  return grid;
}

// ---------- Documentation card shown on hover ----------
function hoverDoc(node, title, doc) {
  let card;
  const hide = () => { card?.remove(); card = undefined; };
  node.addEventListener('mouseenter', () => {
    const at = node.getBoundingClientRect();
    card = el('div', { className: 'hovercard' }, el('b', { textContent: title }), el('p', { textContent: doc.summary }), el('span', { className: 'muted', textContent: t('Click the block, then Read documentation') }));
    document.body.append(card);
    card.style.left = Math.max(8, Math.min(window.innerWidth - 300, at.left + 20)) + 'px';
    card.style.top = (window.scrollY + at.bottom - 8) + 'px';
  });
  node.addEventListener('mouseleave', hide);
  node.addEventListener('click', hide);
  return node;
}

// ---------- Structure ----------
const OVERLAYS = ['Architecture', 'Dependencies', 'Tests', 'Problems', 'Documentation'];
function structurePanel(snapshot, git, ui) {
  const path = ui.picked;
  const file = snapshot.files.find(f => f.path === path);
  if (file || snapshot.others.includes(path)) {
    return [el('h2', { className: 'big', textContent: path.split('/').pop() }), file && tag(file.role, 's-c'), ...gitTags(git[path] || {}),
      el('p', { className: 'muted', textContent: path }), file && el('p', { textContent: t('{0} lines', file.lines) + ' · ' + t('used by {0}', file.usedBy) }),
      el('button', { textContent: t('Edit file'), onclick: () => openFile(path, file?.issues[0]?.line) }),
      file && file.issues.length && el('h3', { textContent: t('Evidence in the repository') }),
      ...(file ? file.issues.map(i => el('div', {}, tag(issueText(i), i.level), proof({ path, line: i.line, code: i.code }))) : [])];
  }
  const inside = snapshot.files.filter(f => !path || f.path.startsWith(path + '/'));
  const doc = snapshot.docs.find(d => d.folder === path);
  const name = path ? path.split('/').pop() : document.body.dataset.project;
  const review = inside.filter(f => f.issues.length);
  return [el('h2', { className: 'big', textContent: name + '/' }), el('p', { className: 'muted', textContent: (path || '.') + ' · ' + filesLabel(inside.length) }),
    doc ? el('div', {}, tag(t('Documentation'), 's-c'), el('p', { textContent: doc.summary }), el('button', { textContent: t('Read documentation'), onclick: () => openDoc(doc.path) }))
      : el('p', { className: 'muted', textContent: t('No {0}.md in the folder.', name) }),
    review.length && el('h3', { textContent: t('To review') }), ...review.slice(0, 10).map(f => fileRow(f.path, f, git, f.path.split('/').pop()))];
}

// ---------- Dependency graph ----------
function graphView(snapshot, git, ui) {
  const apps = [...new Set(snapshot.files.map(f => prefixOf(f.module)))].sort();
  const size = a => snapshot.files.filter(f => prefixOf(f.module) === a).length;
  if (!apps.includes(ui.app)) ui.app = apps.find(a => !a) ?? [...apps].sort((a, b) => size(b) - size(a))[0];
  const files = snapshot.files.filter(f => !f.test && prefixOf(f.module) === ui.app);
  // Columns is the default, organized view. Free is the second option.
  const columns = ui.graphMode !== 'Free';
  const layers = layersOf(files), featured = !columns && layers.rows.some(r => r.name === 'features');
  const alias = new Map(), nodes = new Map(), rows = [];
  for (const row of columns ? [] : layers.rows) {
    if (row.name === 'other' && featured) continue;
    let boxes = row.boxes.map(b => ({ id: b.id, label: b.label, kind: row.name === 'features' ? 'feature' : row.name }));
    // With feature modules, the whole shared layer is one base node.
    if (featured && row.name === 'shared') { row.boxes.forEach(b => alias.set(b.id, '@shared')); boxes = [{ id: '@shared', label: 'shared', kind: 'shared base' }]; }
    boxes = boxes.slice(0, 16);
    for (let i = 0; i < boxes.length; i += 3) rows.push(boxes.slice(i, i + 3));
  }
  const links = new Map();
  for (const [key, count] of Object.entries(snapshot.links)) {
    const [from, to] = key.split('>').map(m => alias.get(m) || m);
    if (from === to) continue;
    const l = links.get(from + '>' + to) || links.set(from + '>' + to, { from, to, count: 0, suspect: false, keys: [] }).get(from + '>' + to);
    l.count += count; l.keys.push(key);
    if (snapshot.suspectLinks.includes(key)) l.suspect = true;
  }
  const W = columns ? 180 : 190, H = columns ? 46 : 58, GAPX = columns ? 130 : 150, GAPY = columns ? 18 : 110;
  // One column per layer, modules stacked inside it.
  if (columns) layers.rows.forEach((row, x) => row.boxes.slice().sort((a, b) => a.label.localeCompare(b.label)).forEach((b, y) =>
    nodes.set(b.id, { id: b.id, label: b.label, kind: '', x: 30 + x * (W + GAPX), y: 40 + y * (H + GAPY), row: y, column: x })));
  const width = columns ? Math.max(700, 60 + layers.rows.length * (W + GAPX)) : 3 * W + 2 * GAPX + 80;
  rows.forEach((list, y) => list.forEach((n, x) => {
    n.x = (width - (list.length * W + (list.length - 1) * GAPX)) / 2 + x * (W + GAPX); n.y = 20 + y * (H + GAPY); n.row = y; nodes.set(n.id, n);
  }));
  const height = columns ? 60 + Math.max(1, ...layers.rows.map(r => r.boxes.length)) * (H + GAPY) : 40 + rows.length * H + Math.max(0, rows.length - 1) * GAPY + 30;
  const image = svg('svg', { class: 'arch' + (columns ? ' calm' : '') + (ui.module ? ' isolated' : ''), viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'group', 'aria-label': t('Dependency Graph') });
  const hidden = [], pills = [];
  if (columns) layers.rows.forEach((row, x) => image.append(svg('text', { class: 'caption', x: 30 + x * (W + GAPX), y: 24 }, row.name)));
  for (const l of links.values()) {
    const a = nodes.get(l.from), b = nodes.get(l.to);
    if (!a || !b) continue;
    if (featured && l.to === '@shared' && !l.suspect) { hidden.push(l); continue; }
    const active = !ui.module || l.from === ui.module || l.to === ui.module;
    let x1 = a.x + W / 2, y1 = a.y + H / 2, x2 = b.x + W / 2, y2 = b.y + H / 2, cx1, cy1, cx2, cy2;
    const back = links.has(l.to + '>' + l.from) ? (l.from < l.to ? -14 : 14) : 0;
    if (columns) {
      const same = a.column === b.column, right = b.column > a.column;
      x1 = right || same ? a.x + W : a.x; x2 = same ? b.x + W : right ? b.x : b.x + W;
      y1 -= same ? 7 : back / 2; y2 += same ? 7 : -back / 2;
      cx1 = same ? x1 + 60 : (x1 + x2) / 2; cx2 = same ? x2 + 60 : (x1 + x2) / 2; cy1 = y1; cy2 = y2;
    } else if (a.row === b.row) {
      const right = b.x > a.x, far = Math.abs(a.x - b.x) > W + GAPX;
      x1 += right ? W / 2 : -W / 2; x2 += right ? -W / 2 : W / 2; y1 += back; y2 += back;
      cx1 = x1 + (x2 - x1) / 3; cx2 = x2 - (x2 - x1) / 3; cy1 = cy2 = y1 + (far ? 80 : 0);
    } else {
      const down = b.y > a.y;
      y1 += down ? H / 2 : -H / 2; y2 += down ? -H / 2 : H / 2; x1 += back; x2 += back;
      cx1 = x1; cx2 = x2; cy1 = cy2 = (y1 + y2) / 2;
    }
    const cls = (l.suspect ? 'warn' : 'ok') + (active ? '' : ' dim') + (ui.edge === l.from + '>' + l.to ? ' hot' : '');
    const angle = Math.atan2(y2 - cy2, x2 - cx2) * 180 / Math.PI || (x2 > x1 ? 0 : 180);
    image.append(svg('path', { class: 'flow ' + cls, d: `M${x1} ${y1} C${cx1} ${cy1} ${cx2} ${cy2} ${x2} ${y2}` }),
      svg('path', { class: 'head ' + cls, d: columns ? 'M0 0 l-7 -3.5 v7 z' : 'M0 0 l-11 -6 v12 z', transform: `translate(${x2} ${y2}) rotate(${angle})` }));
    // Counts stay hidden in columns until a module or link is chosen, which keeps the lines readable.
    if (columns && !(ui.module && active) && ui.edge !== l.from + '>' + l.to) continue;
    // A link that skips a column gets its count beside the target, so it never sits on a box in between.
    const at = columns && Math.abs(a.column - b.column) > 1 ? 0.88 : 0.5, u = 1 - at;
    const point = (p0, p1, p2, p3) => u * u * u * p0 + 3 * u * u * at * p1 + 3 * u * at * at * p2 + at * at * at * p3;
    const px = point(x1, cx1, cx2, x2), py = point(y1, cy1, cy2, y2);
    const w = String(l.count).length * 9 + 20;
    pills.push(activate(svg('g', { class: 'pill click ' + cls, tabindex: '0', role: 'button', 'aria-label': `${l.from} → ${l.to}: ${l.count}` },
      svg('rect', { x: px - w / 2, y: py - 12, width: w, height: 24, rx: 12 }), svg('text', { x: px, y: py + 5 }, String(l.count))), () => { ui.edge = l.from + '>' + l.to; ui.module = ''; render(); }));
  }
  for (const n of nodes.values()) {
    const own = files.filter(f => f.module === n.id || alias.get(f.module) === n.id);
    const gitState = own.some(f => git[f.path]?.w) ? ' w-c' : own.some(f => git[f.path]?.s) ? ' s-c' : '';
    image.append(box(n.x, n.y, W, H, n.label, n.kind, 'small' + gitState + (ui.module === n.id ? ' on' : ''), () => { ui.module = ui.module === n.id ? '' : n.id; ui.edge = ''; render(); }));
  }
  image.append(...pills);
  const label = id => id === '@shared' ? 'shared' : nameOf(id).replace('features/', '');
  const chosen = links.get(ui.edge) || (ui.module ? undefined : [...links.values()].filter(l => nodes.has(l.from) && nodes.has(l.to)).sort((a, b) => b.suspect - a.suspect || b.count - a.count)[0]);
  let side = [el('p', { className: 'muted', textContent: t('No imports between these modules.') })];
  if (chosen) {
    side = [el('h2', { className: 'big', textContent: `${label(chosen.from)} → ${label(chosen.to)}` }), tag(t(chosen.suspect ? 'Suspect dependency' : 'Proven dependency'), chosen.suspect ? 'suspect' : 's-c'),
      el('p', { textContent: t(chosen.count === 1 ? '{0} import goes from {1} to {2}.' : '{0} imports go from {1} to {2}.', chosen.count, label(chosen.from), label(chosen.to)) }), el('h3', { textContent: t('Evidence in the repository') }),
      ...chosen.keys.slice(0, 6).filter(k => snapshot.linkEvidence[k]).map(k => proof(snapshot.linkEvidence[k]))];
  } else if (ui.module) {
    side = [el('h2', { className: 'big', textContent: label(ui.module) }), el('h3', { textContent: t('Imports') }),
      ...[...links.values()].filter(l => l.from === ui.module || l.to === ui.module).sort((a, b) => b.count - a.count).map(l =>
        el('button', { className: 'row', onclick: () => { ui.edge = l.from + '>' + l.to; ui.module = ''; render(); } }, el('span', { className: l.suspect ? 'suspect' : '', textContent: `${label(l.from)} → ${label(l.to)}` }), grow(), el('span', { textContent: String(l.count) })))];
  }
  const legend = (cls, text) => el('span', { className: 'key' }, el('i', { className: cls }), t(text));
  const select = apps.length > 1 && el('select', { onchange: e => { ui.app = e.target.value; ui.module = ui.edge = ''; render(); } }, ...apps.map(a => el('option', { value: a, textContent: a || '(root)' })));
  if (select) select.value = ui.app;
  const mode = (id, name) => el('button', { className: 'tab' + ((columns ? 'Columns' : 'Free') === id ? ' on' : ''), textContent: t(name), ariaPressed: String((columns ? 'Columns' : 'Free') === id), onclick: () => { ui.graphMode = id; ui.edge = ui.module = ''; save(); render(); } });
  return split([el('div', { className: 'title' }, el('h2', { textContent: t('Module dependencies') }), grow(), mode('Columns', 'Columns'), mode('Free', 'Free layout')),
    el('p', { className: 'muted', textContent: columns ? t('Click a module to isolate its imports and see the counts. Test files are excluded.') : t('Each number is the count of imports found. Test files are excluded.') }), select && el('label', {}, t('Application '), select),
    el('div', { className: 'graph' }, image),
    hidden.length && el('p', { className: 'muted', textContent: t('features → shared (hidden for readability): {0}', hidden.sort((a, b) => b.count - a.count).map(l => `${label(l.from)} ${l.count}`).join(', ')) }),
    el('div', { className: 'legend' }, legend('ok', 'Proven import'), legend('warn', 'Suspect'))], side);
}

// ---------- Validation ----------
function reviewItems(snapshot) {
  const groups = new Map();
  for (const f of snapshot.files) for (const i of f.issues) {
    const id = i.level + i.key + i.args.join();
    const g = groups.get(id) || groups.set(id, { id, level: i.level, title: issueText(i), proofs: [] }).get(id);
    g.proofs.push({ path: f.path, line: i.line, code: i.code + (i.rule ? '  (' + i.rule + ')' : '') });
  }
  const items = [...groups.values()].sort((a, b) => (a.level === 'violation' ? 0 : 1) - (b.level === 'violation' ? 0 : 1) || b.proofs.length - a.proofs.length)
    .map(g => ({ ...g, tag: g.level === 'violation' ? 'Violation' : 'Suspect', cls: g.level, note: t(g.level === 'violation' ? 'Breaks a rule declared in your ESLint configuration.' : 'Common convention, not a rule declared by your project.') }));
  for (const c of snapshot.cycles) items.push({ id: 'c' + c.items.join(), tag: 'Cycle', cls: 'violation', title: t(c.packages ? '{0} packages in a cycle' : '{0} files in a cycle', c.items.length),
    note: c.items.slice(0, 3).map(x => x.split('/').pop()).join('  ↔  '), proofs: c.items.slice(0, 30).map(x => ({ path: c.packages ? c.path : x, line: 1, code: x })) });
  if (snapshot.unresolved.length) items.push({ id: 'u', tag: 'Not verified', cls: '', title: t('{0} unresolved imports', snapshot.unresolved.length),
    note: t('They may be generated code, a wrong path or a tsconfig alias.'), proofs: snapshot.unresolved.slice(0, 40).map(u => ({ path: u.path, line: u.line, code: u.spec })) });
  return items;
}
function validationView(snapshot, git, ui) {
  const items = reviewItems(snapshot);
  if (!items.length) return el('div', {}, ...heading(t('Items to review'), t('Nothing found by these checks. That does not prove the project is healthy.')));
  const chosen = items.find(i => i.id === ui.item) || items[0];
  return split([...heading(t('Items to review'), t(snapshot.rules ? 'Violations come from your ESLint rules. The rest are suggestions.' : 'Your project declares no layer rules, so nothing is treated as an error.')),
    ...items.slice(0, ui.limit).map(i => el('button', { className: 'finding' + (i === chosen ? ' on' : ''), onclick: pick('item', i.id) },
      el('span', {}, tag(t(i.tag), i.cls)), el('span', {}, el('b', { textContent: i.title + (i.proofs.length > 1 && i.level ? ` (${i.proofs.length})` : '') }), el('span', { className: 'muted', textContent: i.note }),
        el('span', { className: 'file', textContent: `${i.proofs[0].path}:${i.proofs[0].line}` })))),
    items.length > ui.limit && el('button', { textContent: t('Show more ({0})', items.length - ui.limit), onclick: () => { ui.limit += 100; render(); } })],
    [el('h2', { className: 'big', textContent: chosen.title }), tag(t(chosen.tag), chosen.cls), el('p', { textContent: chosen.note }),
      el('h3', { textContent: t('Evidence in the repository') }), ...chosen.proofs.slice(0, 30).map(proof)]);
}

// ---------- Insights ----------
function insightsView(snapshot) {
  const sizes = new Map();
  for (const f of snapshot.files) sizes.set(f.module, (sizes.get(f.module) || 0) + 1);
  const modules = [...sizes].sort((a, b) => b[1] - a[1]), max = modules[0] ? modules[0][1] : 1;
  const totals = [['source files', snapshot.files.length], ['test files', snapshot.files.filter(f => f.test).length], ['internal imports', snapshot.imports],
    ['feature modules', [...sizes.keys()].filter(m => layerOf(m) === 'features').length], ['external packages', snapshot.externals.length], ['import cycles', snapshot.cycles.length],
    ['unresolved imports', snapshot.unresolved.length], ['files over 300 lines', snapshot.files.filter(f => f.lines > 300).length]];
  const list = (title, files, value) => [el('h3', { textContent: t(title) }), ...files.map(f => el('button', { className: 'row', onclick: () => openFile(f.path) },
    badge(f.path, f), el('span', { className: 'name mono', textContent: f.path }), grow(), el('span', { textContent: value(f) })))];
  const bar = n => { const s = svg('svg', { class: 'meter', viewBox: '0 0 100 8', preserveAspectRatio: 'none', 'aria-hidden': 'true' }); s.append(svg('rect', { x: 0, y: 0, width: Math.max(0.5, n * 100 / max), height: 8, rx: 1 })); return s; };
  return split([...heading(t('Counted in your files')),
    el('div', { className: 'stats' }, ...totals.map(([label, v]) => el('div', { className: 'stat' }, el('b', { textContent: v.toLocaleString() }), el('span', { className: 'muted', textContent: t(label) })))),
    el('h3', { textContent: t('Files per module') }), ...modules.map(([name, n]) => el('div', { className: 'bar' }, el('span', { className: 'mono', textContent: name }), bar(n), el('span', { textContent: String(n) || '0' }))),
    snapshot.endpoints.length && el('div', {}, el('h3', { textContent: t('HTTP endpoints') }), el('p', { className: 'muted', textContent: t('Only mappings written in your source are listed, not the ones from generated interfaces.') }),
      ...snapshot.endpoints.slice(0, 300).map(e => el('button', { className: 'row', onclick: () => openFile(e.path, e.line) },
        el('span', { className: 'verb', textContent: e.verb }), el('span', { className: 'name mono', textContent: e.route }), grow(), el('span', { className: 'muted', textContent: `${e.unit}  ${e.path.split('/').pop()}#${e.handler}` })))),
    ...list('Largest files', [...snapshot.files].sort((a, b) => b.lines - a.lines).slice(0, 10), f => t('{0} lines', f.lines)),
    ...list('Most imported files', snapshot.files.filter(f => f.usedBy).sort((a, b) => b.usedBy - a.usedBy).slice(0, 10), f => t('used by {0}', f.usedBy))],
    [el('h2', { className: 'big', textContent: t('How we count') }), tag(t('Static analysis'), 's-c'),
      el('p', { textContent: t('TypeScript and JavaScript are read with the TypeScript compiler, Java with a syntax tree. Imports are resolved through tsconfig aliases.') }),
      el('p', { className: 'muted', textContent: t('Dependencies ignore test files. Nothing was executed.') }),
      el('h3', { textContent: t('External packages') }), el('p', { className: 'mono', textContent: snapshot.externals.join(', ') })]);
}

// ---------- Report ----------
function reportView(snapshot) {
  const r = report(snapshot);
  const source = snapshot.files.filter(f => !f.test), java = source.filter(f => f.lang === 'java').length > source.length / 2;
  const parts = java
    ? [['Web', f => ['controller', 'advice'].includes(f.role)], ['Services', f => f.role === 'service'], ['Data', f => ['repository', 'entity'].includes(f.role)], ['Other', () => true]]
    : [['By feature', f => layerOf(f.module) === 'features'], ['Shared, by type', f => layerOf(f.module) === 'shared'], ['Pages and config', () => true]];
  const rest = [...source];
  const share = parts.map(([name, is]) => { let n = 0; for (let i = rest.length - 1; i >= 0; i--) if (is(rest[i])) { rest.splice(i, 1); n++; } return [name, n]; });
  const chart = svg('svg', { class: 'share', viewBox: '0 0 1000 14', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  let x = 0;
  share.forEach(([, n], i) => { const w = n * 1000 / (source.length || 1); chart.append(svg('rect', { class: 'p' + i, x, y: 0, width: Math.max(0, w - 2), height: 14 })); x += w; });
  const features = [...new Set(source.map(f => f.module).filter(m => layerOf(m) === 'features'))].map(m => nameOf(m).replace('features/', ''));
  const rows = [];
  if (features.length) rows.push(['Follows', 'w-c', t('{0} modules in features.', features.length), features.slice(0, 6).join(', ') + (features.length > 6 ? ' …' : ''), 'Feature-based']);
  for (const p of r.points) {
    const mixed = p[0].startsWith('Mixed');
    rows.push([mixed ? 'Mixed' : 'Review', mixed ? 's-c' : 'suspect', t(...p), '', mixed ? 'Structure' : p[0].includes('@Autowired') || p[0].includes('controllers') ? 'Spring' : p[0].includes('lines') ? 'File size' : 'Dependency direction']);
  }
  for (const g of reviewItems(snapshot).filter(i => i.level).slice(0, 5)) rows.push(['Review', g.cls, `${g.title} (${g.proofs.length})`, `${g.proofs[0].path}:${g.proofs[0].line}`, 'Dependency direction', g.proofs[0]]);
  const note = t('Patterns are detected from folder names, annotations and imports. They are hints, not a grade.');
  const none = t('Nothing found by these checks. That does not prove the project is healthy.');
  const markdown = () => ['# ' + t('Report') + ': ' + document.body.dataset.project, '', `**${t('Predominant architecture')}:** ${t(r.predominant)} (${t(snapshot.architecture.type)})`, '', '## ' + t('Patterns checked'), '',
    ...r.patterns.map(p => `- **${t(p[0])}:** ${t(p[1])}. ${t(...p[2])}`), '', '## ' + t('Points to review'), '', ...(r.points.length ? r.points.map(p => '- ' + t(...p)) : ['- ' + none]), '', note, ''].join('\n');
  return split([
    el('div', { className: 'title' }, el('div', {}, el('span', { className: 'muted', textContent: t('Predominant architecture') }), el('h2', { className: 'big', textContent: t(r.predominant) })), grow(),
      el('button', { textContent: t('Export Markdown'), onclick: () => api.postMessage({ type: 'export', text: markdown() }) })),
    el('p', { className: 'muted', textContent: t(snapshot.architecture.type) + ' · ' + filesLabel(source.length) }), chart,
    el('div', { className: 'legend' }, ...share.map(([name, n], i) => el('span', { className: 'key' }, el('i', { className: 'sq p' + i }), `${t(name)} ${n.toLocaleString()}`))),
    ...(rows.length ? rows : [['Follows', 'w-c', none, '', '']]).map(([status, cls, title, detail, category, at]) => el(at ? 'button' : 'div', { className: 'finding', onclick: at ? () => openFile(at.path, at.line) : null },
      el('span', {}, tag(t(status), cls)), el('span', {}, el('b', { textContent: title }), detail && el('span', { className: 'file', textContent: detail })), el('span', { className: 'muted', textContent: category && t(category) })))],
    [el('h2', { className: 'big', textContent: t('Patterns checked') }),
      ...r.patterns.map(([name, status, why]) => el('div', { className: 'pattern' }, el('div', {}, el('b', { textContent: t(name) }), grow(), tag(t(status), status === 'Detected' ? 'w-c' : status === 'Partial' ? 's-c' : '')), el('p', { className: 'muted', textContent: t(...why) }))),
      el('p', { className: 'muted', textContent: note })]);
}
