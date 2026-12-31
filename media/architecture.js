// The layered picture of one application: blocks per module, imports between layers, external systems.
const SHARED = ['shared', 'components', 'hooks', 'lib', 'libs', 'utils', 'types', 'helpers', 'services', 'api', 'store', 'stores', 'contexts', 'providers'];
const prefixOf = m => m.includes(':') ? m.split(':')[0] : '';
const nameOf = m => m.includes(':') ? m.slice(m.indexOf(':') + 1) : m;

function layersOf(files) {
  const modules = new Map();
  for (const f of files) (modules.get(f.module) || modules.set(f.module, []).get(f.module)).push(f);
  const java = files.some(f => f.lang === 'java');
  const rows = java ? ['web', 'features', 'service', 'data', 'other'] : ['pages', 'features', 'shared', 'other'];
  const byRow = new Map(rows.map(r => [r, []])), rowOf = new Map(), hidden = [];
  // Java packages that hold their own controllers, services or repositories are feature modules.
  const owns = list => new Set(list.map(f => f.role).filter(r => ['controller', 'service', 'repository'].includes(r))).size >= 2;
  const featurePackages = java && [...modules.values()].filter(owns).length >= 2;
  for (const [name, list] of modules) {
    const inner = nameOf(name), source = list.filter(f => !f.test);
    if (!source.length || /^(\.|__)|^(e2e|testing|tests?|mocks)$/.test(inner)) { hidden.push(inner); continue; }
    let row = 'other';
    if (inner.startsWith('features/')) row = 'features';
    else if (java) {
      if (featurePackages && owns(list)) row = 'features';
      else {
        const count = { web: 0, service: 0, data: 0, other: 0 };
        for (const f of source) count[['controller', 'advice'].includes(f.role) ? 'web' : f.role === 'service' ? 'service' : ['repository', 'entity'].includes(f.role) ? 'data' : 'other']++;
        row = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
      }
    } else if (['app', 'pages', 'routes'].includes(inner)) row = 'pages';
    else if (SHARED.includes(inner)) row = 'shared';
    byRow.get(row).push({ id: name, label: inner === '(root)' ? t('main package') : inner === 'main' && list.every(f => f.path.includes('main/resources/')) ? t('web resources') : inner.replace('features/', ''), files: list });
    rowOf.set(name, row);
  }
  for (const list of byRow.values()) list.sort((a, b) => b.files.length - a.files.length);
  return { rows: rows.filter(r => byRow.get(r).length).map(r => ({ name: r, boxes: byRow.get(r) })), rowOf, hidden, java };
}

function externalsOf(snapshot, files, unit) {
  const paths = new Set(files.map(f => f.path));
  const mine = snapshot.connections.filter(c => !c.toUnit && c.confidence !== 'unknown' && (!unit || c.from === unit));
  const out = [];
  for (const r of snapshot.remotes.filter(r => !unit || paths.has(r.path))) out.push({ id: 'x:' + r.name, title: r.name, note: 'Module Federation', evidence: [r] });
  const envs = mine.filter(c => c.type === 'environment variable');
  if (envs.length) out.push({ id: 'x:apis', title: t('Backend APIs'), note: envs.length === 1 ? t('1 URL variable') : t('{0} URL variables', envs.length), evidence: envs.map(c => c.evidence), from: envs[0].evidence.path });
  for (const c of mine.filter(c => c.type !== 'environment variable')) out.push({ id: 'x:' + c.to, title: c.to, note: c.type, evidence: [c.evidence], from: c.evidence.path });
  for (const scope of snapshot.scopes) {
    const own = snapshot.externals.filter(e => e.startsWith(scope + '/'));
    if (own.length) out.push({ id: 'x:' + scope, title: scope + '/*', note: t('private packages'), evidence: [], packages: own });
  }
  if (snapshot.externals.length) out.push({ id: 'x:packages', title: t('External packages '), note: t('{0} packages', snapshot.externals.length), evidence: [], packages: snapshot.externals });
  return out;
}

/** The folder shared by every file of a module is where its documentation lives. */
function folderOf(module, files) {
  const inner = nameOf(module), first = files[0].path, at = ('/' + first).indexOf('/' + inner + '/');
  if (inner !== '(root)' && at >= 0) return first.slice(0, at + inner.length);
  let common = first.split('/').slice(0, -1);
  for (const f of files) { const p = f.path.split('/'); let i = 0; while (i < common.length && common[i] === p[i]) i++; common = common.slice(0, i); }
  return common.join('/');
}

const filesLabel = n => n === 1 ? t('1 file') : t('{0} files', n.toLocaleString());

function box(x, y, w, h, title, note, cls, run) {
  const lines = title.length > 17 && w < 240 && title.includes('-') ? [title.slice(0, title.indexOf('-') + 1), title.slice(title.indexOf('-') + 1)] : [title];
  const max = Math.floor(w / 10);
  const top = y + h / 2 - (lines.length * 22 + (note ? 22 : 0)) / 2 + 17;
  const g = svg('g', { class: 'block ' + cls, tabindex: '0', role: 'button', 'aria-label': title },
    svg('rect', { x, y, width: w, height: h, rx: 8 }),
    ...lines.map((l, i) => svg('text', { class: 'title', x: x + w / 2, y: top + i * 22 }, short(l, max))),
    svg('title', {}, title + (note ? ' · ' + note : '')));
  if (note) g.append(svg('text', { class: 'note', x: x + w / 2, y: top + lines.length * 22 }, short(note, Math.floor(w / 8))));
  return activate(g, run);
}

function layerDiagram(snapshot, git, ui, files, unit, externals) {
  const { rows, rowOf, hidden, java } = layersOf(files);
  const W = 1020, COLS = 5, BW = 180, BH = 104, GAP = 14, image = svg('svg', { class: 'arch', role: 'group', 'aria-label': t('Architecture') });
  const select = id => () => { ui.selected = id; ui.showFiles = false; render(); };
  const stateOf = m => {
    const own = m.files;
    return (ui.selected === m.id ? ' on' : '') + (own.some(f => git[f.path]?.w) ? ' w-c' : own.some(f => git[f.path]?.s) ? ' s-c' : '');
  };
  const total = (from, to, suspectOnly) => Object.entries(snapshot.links).reduce((n, [key, count]) => {
    const [a, b] = key.split('>');
    return rowOf.get(a) === from && rowOf.get(b) === to && (!suspectOnly || snapshot.suspectLinks.includes(key)) ? n + count : n;
  }, 0);
  const pill = (x, y, text, cls) => {
    const w = text.length * 8.5 + 24;
    return svg('g', { class: 'pill ' + cls }, svg('rect', { x: x - w / 2, y: y - 14, width: w, height: 28, rx: 14 }), svg('text', { x, y: y + 5 }, text));
  };
  const arrow = (x, from, to, cls) => {
    const d = to > from ? -1 : 1;
    image.append(svg('path', { class: 'flow ' + cls, d: `M${x} ${from} L${x} ${to}` }), svg('path', { class: 'head ' + cls, d: `M${x} ${to} l-6 ${d * 11} h12 z` }));
  };
  const block = (x, y, w, h, m, note) => {
    const node = box(x, y, w, h, m.label, note, stateOf(m), select(m.id));
    const doc = snapshot.docs.find(d => d.folder === folderOf(m.id, m.files));
    return doc ? hoverDoc(node, m.label, doc) : node;
  };
  let y = 56;
  const rowY = new Map();
  rows.forEach((row, i) => {
    if (i) {
      const above = rows[i - 1].name, down = total(above, row.name), back = total(row.name, above), suspect = total(row.name, above, true);
      const start = y; y += 90;
      if (down) { arrow(back ? 405 : 510, start, y, 'ok'); image.append(pill(back ? 405 : 510, start + 44, down === 1 ? t('1 import') : t('{0} imports', down.toLocaleString()), 'ok')); }
      if (back) { const cls = suspect ? 'warn' : 'ok'; arrow(down ? 660 : 510, y, start, cls); image.append(pill(down ? 660 : 510, start + 44, t('{0} in reverse', back.toLocaleString()), cls)); }
    }
    const top = y, list = row.boxes;
    if (list.length === 1 && row.name !== 'features') {
      const m = list[0];
      const note = (java && row.name !== 'other' ? row.name + ' · ' : '') + filesLabel(m.files.length);
      image.append(block(150, y, 720, 86, m, note));
      y += 86;
    } else {
      const shown = ui.allFeatures || list.length <= 15 ? list : list.slice(0, 14);
      const more = list.length - shown.length;
      const cells = shown.length + (more || (ui.allFeatures && list.length > 15) ? 1 : 0);
      const lines = Math.ceil(cells / COLS), height = 44 + lines * (BH + GAP) + 6;
      image.append(svg('rect', { class: 'group', x: 30, y, width: W - 60, height, rx: 14 }), svg('text', { class: 'caption', x: 50, y: y + 28 }, row.name));
      for (let k = 0; k < cells; k++) {
        const inRow = Math.min(COLS, cells - Math.floor(k / COLS) * COLS);
        const x = W / 2 - (inRow * BW + (inRow - 1) * GAP) / 2 + (k % COLS) * (BW + GAP), cy = top + 44 + Math.floor(k / COLS) * (BH + GAP);
        const m = shown[k];
        image.append(m ? block(x, cy, BW, BH, m, filesLabel(m.files.length))
          : box(x, cy, BW, BH, more ? t('+{0} more', more) : t('Show fewer'), '', 'more', () => { ui.allFeatures = !ui.allFeatures; render(); }));
      }
      y += height;
    }
    rowY.set(row.name, (top + y) / 2);
  });
  let height = y + 30;
  const listed = externals.length > 6 ? [...externals.slice(0, 5), externals[externals.length - 1]] : externals;
  const extW = listed.length ? 320 : 0;
  if (listed.length) {
    height = Math.max(height, listed.length * 120 + 100);
    image.append(svg('rect', { class: 'frame', x: W + 30, y: 8, width: extW - 40, height: height - 16, rx: 14 }), svg('text', { class: 'caption', x: W + 50, y: 38 }, t('External, not analyzed')));
    const step = (height - 70) / listed.length;
    listed.forEach((e, k) => {
      const ey = 56 + step * k + (step - 92) / 2, mid = ey + 46;
      const module = files.find(f => f.path === e.from)?.module;
      const from = rowY.get(rowOf.get(module)) ?? rowY.get('shared') ?? rowY.get('features') ?? [...rowY.values()][0] ?? mid;
      image.append(svg('path', { class: 'flow outside', d: `M${W} ${from} C${W + 45} ${from} ${W + 20} ${mid} ${W + 60} ${mid}` }),
        svg('path', { class: 'head outside', d: `M${W + 60} ${mid} l-11 -6 v12 z` }),
        box(W + 60, ey, extW - 100, 92, e.title, e.note, 'ext' + (ui.selected === e.id ? ' on' : ''), select(e.id)));
    });
  }
  image.prepend(svg('rect', { class: 'frame', x: 8, y: 8, width: W - 16, height: height - 16, rx: 14 }),
    svg('text', { class: 'caption', x: 30, y: 38 }, unit || document.body.dataset.project));
  image.setAttribute('viewBox', `0 0 ${W + extW} ${height}`);
  image.setAttribute('width', '100%');

  const skipped = [];
  rows.forEach((a, i) => rows.forEach((b, j) => { if (Math.abs(i - j) > 1 && total(a.name, b.name)) skipped.push(`${a.name} → ${b.name} ${total(a.name, b.name)}`); }));
  const legend = (cls, text) => el('span', { className: 'key' }, el('i', { className: cls }), t(text));
  return el('div', {}, el('div', { className: 'graph' }, image),
    el('div', { className: 'legend' }, legend('ok', 'Proven import'), legend('warn', 'Suspect'), legend('outside', 'External')),
    skipped.length && el('p', { className: 'muted', textContent: t('Also between layers that are not neighbors: {0}', skipped.join(', ')) }),
    hidden.length && el('p', { className: 'muted', textContent: t('Not drawn (tests or tooling only): {0}', hidden.join(', ')) }));
}

const proof = (evidence) => el('button', { className: 'proof', onclick: () => openFile(evidence.path, evidence.line) },
  el('span', { className: 'file', textContent: `${evidence.path}:${evidence.line}` }), el('code', { textContent: evidence.code }));

function detailPanel(snapshot, git, ui, files, externals) {
  const panel = el('aside', {});
  const outside = externals.find(e => e.id === ui.selected);
  if (outside) {
    panel.append(el('h2', { className: 'big', textContent: outside.title }), tag(outside.note, 's-c'), el('h3', { textContent: t('Evidence in the repository') }),
      ...outside.evidence.slice(0, 20).map(proof));
    if (outside.packages) panel.append(el('p', { className: 'mono', textContent: outside.packages.join(', ') }));
    return panel;
  }
  const own = files.filter(f => f.module === ui.selected);
  if (!own.length) return panel;
  const inner = nameOf(ui.selected), name = inner === '(root)' ? t('main package') : inner.split('/').pop();
  const folder = folderOf(ui.selected, own);
  const doc = snapshot.docs.find(d => d.folder === folder);
  panel.append(el('h2', { className: 'big', textContent: name }), tag(t('Module identified'), 's-c'),
    el('p', { className: 'muted', textContent: filesLabel(own.length) + '  ·  ' + folder }));
  if (doc) panel.append(el('p', { textContent: doc.summary }), el('button', { textContent: t('Read documentation'), onclick: () => openDoc(doc.path) }));
  panel.append(el('h3', { textContent: t('Evidence in the repository') }));
  if (snapshot.mentions[ui.selected]) panel.append(proof(snapshot.mentions[ui.selected]));
  const incoming = Object.entries(snapshot.linkEvidence).filter(([k]) => k.split('>')[1] === ui.selected);
  const outgoing = Object.entries(snapshot.linkEvidence).filter(([k]) => k.split('>')[0] === ui.selected);
  panel.append(...[...incoming, ...outgoing].slice(0, 3).map(([, e]) => proof(e)));
  if (!doc) panel.append(el('p', { className: 'muted', textContent: t('No {0}.md in the folder.', folder.split('/').pop()) }));
  const links = [...outgoing.map(([k]) => [k, '→ ' + nameOf(k.split('>')[1])]), ...incoming.map(([k]) => [k, '← ' + nameOf(k.split('>')[0])])]
    .sort((a, b) => snapshot.links[b[0]] - snapshot.links[a[0]]);
  if (links.length) panel.append(el('h3', { textContent: t('Imports') }), ...links.slice(0, 12).map(([k, text]) =>
    el('button', { className: 'row', onclick: () => openFile(snapshot.linkEvidence[k].path, snapshot.linkEvidence[k].line) },
      el('span', { className: snapshot.suspectLinks.includes(k) ? 'suspect' : '', textContent: text }), grow(), el('span', { textContent: String(snapshot.links[k]) }))));
  const review = own.filter(f => f.issues.length);
  if (review.length) panel.append(el('h3', { textContent: t('To review') }), ...review.slice(0, 8).map(f => fileRow(f.path, f, git, f.path.split('/').pop())));
  panel.append(el('button', { className: 'link', textContent: ui.showFiles ? t('Hide files') : t('Show files ({0})', own.length), onclick: () => { ui.showFiles = !ui.showFiles; render(); } }));
  if (ui.showFiles) panel.append(...own.slice(0, 300).map(f => fileRow(f.path, f, git, f.path.startsWith(folder + '/') ? f.path.slice(folder.length + 1) : f.path)));
  return panel;
}

function architectureView(snapshot, git, ui) {
  const a = snapshot.architecture;
  // With several applications the services come first, then the inside of the chosen one.
  const services = [...new Set(snapshot.files.map(f => prefixOf(f.module)))].sort();
  const size = s => snapshot.files.filter(f => prefixOf(f.module) === s).length;
  if (!services.includes(ui.service)) ui.service = services.find(s => !s) ?? [...services].sort((x, y) => size(y) - size(x))[0];
  const files = snapshot.files.filter(f => prefixOf(f.module) === ui.service);
  const unit = services.length > 1 ? snapshot.units.find(u => u.path === ui.service) : undefined;
  const externals = externalsOf(snapshot, files, unit?.id);
  const { rows } = layersOf(files);
  const features = rows.find(r => r.name === 'features')?.boxes.length || 0;
  if (!files.some(f => f.module === ui.selected) && !externals.some(e => e.id === ui.selected)) {
    ui.selected = (rows.find(r => r.name === 'features') ?? rows[0])?.boxes[0].id ?? '';
  }
  const shape = features >= 2 ? t('modular by feature') : rows.some(r => r.name === 'data') && rows.some(r => r.name === 'web') ? t('layered') : '';
  const level = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' }[a.confidence];
  const main = el('div', { className: 'stage' },
    el('div', { className: 'title' }, el('h2', { textContent: t(a.type) + (shape ? ', ' + shape : '') }), tag(t(level), 's-c')),
    el('p', { className: 'muted', textContent: [...a.reasons.map(r => t(r.key, ...r.args)), features ? features === 1 ? t('1 module in features.') : t('{0} modules in features.', features) : ''].filter(Boolean).join('. ').replace(/\.\./g, '.') }));
  if (services.length > 1) {
    const links = snapshot.connections.filter(c => c.toUnit);
    const names = new Map(snapshot.units.map(u => [u.id, u.name]));
    if (links.length) main.append(connectionMap(snapshot, links, id => names.get(id) || id));
    const select = el('select', { onchange: e => { ui.service = e.target.value; ui.selected = ''; render(); } },
      ...services.map(s => el('option', { value: s, textContent: s || '(root)' })));
    select.value = ui.service;
    main.append(el('label', {}, t('Service '), select));
  }
  if (rows.length) main.append(layerDiagram(snapshot, git, ui, files, unit?.name, externals));
  const mode = name => el('button', { className: 'tab' + (ui.archMode === name ? ' on' : ''), textContent: t(name), ariaPressed: String(ui.archMode === name), onclick: () => { ui.archMode = name; save(); render(); } });
  main.insertBefore(el('div', { className: 'toolbar' }, mode('Diagram'), mode('Modules and files')), main.children[2] || null);
  if (ui.archMode !== 'Diagram') {
    while (main.children.length > 3) main.lastChild.remove();
    main.append(moduleCards(snapshot, git, ui));
    return main;
  }
  return el('div', { className: 'split' }, main, detailPanel(snapshot, git, ui, files, externals));
}
