// The whole project, folders and files, as a list or as a connected map.
function buildTree(snapshot, git, changesOnly) {
  const make = (name, path) => ({ name, path, dirs: new Map(), files: [], count: 0, violation: 0, suspect: 0, staged: 0, changed: 0, doc: null });
  const root = make(document.body.dataset.project, '');
  const info = new Map(snapshot.files.map(f => [f.path, f]));
  const docs = new Map(snapshot.docs.map(d => [d.folder, d]));
  for (const path of [...info.keys(), ...snapshot.others, ...snapshot.docs.map(d => d.path)]) {
    const g = git[path] || {};
    if (changesOnly && !g.s && !g.w) continue;
    const parts = path.split('/'), file = info.get(path);
    let node = root;
    const tally = n => {
      n.count++;
      n.violation += file ? file.issues.filter(i => i.level === 'violation').length : 0;
      n.suspect += file ? file.issues.filter(i => i.level === 'suspect').length : 0;
      n.staged += g.s ? 1 : 0;
      n.changed += g.w ? 1 : 0;
    };
    tally(root);
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts.slice(0, i + 1).join('/');
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], Object.assign(make(parts[i], key), { doc: docs.get(key) || null }));
      node = node.dirs.get(parts[i]);
      tally(node);
    }
    if (!node.files.some(f => f.path === path)) node.files.push({ name: parts[parts.length - 1], path, info: file });
  }
  // Chains of single folders, such as Java packages, are shown as one entry.
  const compact = node => {
    node.dirs = new Map([...node.dirs].map(([key, dir]) => {
      while (dir.dirs.size === 1 && !dir.files.length && !dir.doc) {
        const [only] = dir.dirs.values();
        dir = Object.assign(only, { name: dir.name + '/' + only.name });
      }
      compact(dir);
      return [key, dir];
    }));
  };
  compact(root);
  return root;
}

const sortedDirs = node => [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
const sortedFiles = node => [...node.files].sort((a, b) => a.name.localeCompare(b.name));
const allFolders = node => sortedDirs(node).flatMap(d => [d.path, ...allFolders(d)]);

function structureView(snapshot, git, ui) {
  const root = buildTree(snapshot, git, ui.changesOnly);
  const mode = name => el('button', { className: 'tab' + (ui.mode === name ? ' on' : ''), textContent: t(name), ariaPressed: String(ui.mode === name), onclick: () => { ui.mode = name; save(); render(); } });
  const bar = el('div', { className: 'toolbar' }, mode('List'), mode('Map'),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: ui.changesOnly, onchange: e => { ui.changesOnly = e.target.checked; render(); } }), ' ' + t('Changes only')));
  if (ui.changesOnly && !root.count) return el('div', {}, bar, el('p', { textContent: t('No changed files.') }));
  const chips = el('div', { className: 'toolbar' }, el('span', { className: 'muted', textContent: t('Overlays') }), ...OVERLAYS.map(name => el('button', {
    className: 'chiptoggle' + (ui.overlays.has(name) ? ' on' : ''), textContent: t(name), ariaPressed: String(ui.overlays.has(name)),
    onclick: () => { ui.overlays.has(name) ? ui.overlays.delete(name) : ui.overlays.add(name); save(); render(); },
  })));
  return split([el('div', { className: 'controls' }, bar, chips), ui.mode === 'Map' ? mapView(root, git, ui, bar) : listView(root, git, ui, snapshot)], structurePanel(snapshot, git, ui));
}

const toggle = (ui, path) => { ui.picked = path; ui.folders.has(path) ? ui.folders.delete(path) : ui.folders.add(path); save(); render(); };
const isOpen = (ui, dir) => ui.changesOnly || ui.folders.has(dir.path);

function listView(root, git, ui, snapshot) {
  const show = name => ui.overlays.has(name);
  const note = dir => {
    if (!show('Architecture')) return null;
    if (dir.name === 'features' && dir.dirs.size) return tag(t('{0} modules', dir.dirs.size));
    return null;
  };
  const box = el('div', { className: 'tree' });
  // Closed folders are not drawn, which keeps large projects light.
  const draw = (node, depth) => {
    for (const dir of sortedDirs(node)) {
      const open = isOpen(ui, dir);
      box.append(el('div', { className: 'line' },
        el('button', { className: 'row d' + Math.min(depth, 8), ariaExpanded: String(open), onclick: () => toggle(ui, dir.path) },
          el('span', { textContent: open ? '▾' : '▸' }), image(folderIcon(dir.name, open)), el('span', { textContent: dir.name + '/' }), grow(), note(dir), ...(show('Problems') ? counts(dir) : []), el('span', { className: 'muted count', textContent: String(dir.count) })),
        show('Documentation') && dir.doc && el('button', { className: 'docmark', textContent: 'DOC', title: dir.doc.summary || t('Documentation'), onclick: () => openDoc(dir.doc.path) })));
      if (open) draw(dir, depth + 1);
    }
    for (const f of sortedFiles(node)) {
      const info = f.info && !show('Problems') ? { ...f.info, issues: [] } : f.info;
      const row = fileRow(f.path, info, git, f.name, depth);
      row.classList.toggle('on', ui.picked === f.path);
      row.onclick = () => { ui.picked = f.path; render(); openFile(f.path, f.info?.issues[0]?.line); };
      if (show('Tests') && f.info?.test) row.append(tag(t('test'), 's-c'));
      if (show('Dependencies') && f.info?.usedBy) row.append(tag(t('used by {0}', f.info.usedBy)));
      if (show('Architecture') && f.info) row.append(el('span', { className: 'muted', textContent: f.info.role }));
      box.append(row);
    }
  };
  draw(root, 0);
  return box;
}

function mapView(root, git, ui, bar) {
  const W = 236, H = 32, GAPX = 46, GAPY = 8, LIMIT = 1200;
  const nodes = [], edges = [];
  let row = 0, deepest = 0, cut = false;
  const place = (item, depth, isDir) => {
    const node = { item, isDir, x: 8 + depth * (W + GAPX), y: 0 };
    nodes.push(node);
    deepest = Math.max(deepest, depth);
    const children = [];
    if (isDir && (!item.path || isOpen(ui, item))) {
      for (const child of [...sortedDirs(item).map(d => [d, true]), ...sortedFiles(item).map(f => [f, false])]) {
        if (nodes.length >= LIMIT) { cut = true; break; }
        children.push(place(child[0], depth + 1, child[1]));
      }
    }
    // Parents sit in the middle of their children, like a JSON viewer.
    if (children.length) node.y = (children[0].y + children[children.length - 1].y) / 2;
    else node.y = 8 + row++ * (H + GAPY);
    for (const child of children) edges.push([node, child]);
    return node;
  };
  const top = place(root, 0, true);
  const width = 16 + (deepest + 1) * (W + GAPX) - GAPX, height = 16 + Math.max(1, row) * (H + GAPY);
  const image = svg('svg', { viewBox: `0 0 ${width} ${height}`, width: width * ui.zoom, height: height * ui.zoom, role: 'tree', 'aria-label': t('Map') });
  for (const [a, b] of edges) {
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mid = x1 + GAPX / 2;
    image.append(svg('path', { d: `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`, class: 'wire' }));
  }
  for (const { item, isDir, x, y } of nodes) {
    const g = isDir ? { w: item.changed, s: item.staged } : git[item.path] || {};
    const issues = isDir ? [] : item.info ? item.info.issues : [];
    const level = isDir ? (item.violation ? 'violation' : item.suspect ? 'suspect' : '') : issues.some(i => i.level === 'violation') ? 'violation' : issues.length ? 'suspect' : '';
    const label = isDir ? `${item.name} (${item.count})` : item.name;
    const doc = isDir && ui.overlays.has('Documentation') && item.doc;
    const marks = [!isDir && g.s && 'S:' + g.s, !isDir && g.w && g.w, level && '!'].filter(Boolean).join(' ');
    const open = isDir && (!item.path || isOpen(ui, item));
    const role = isDir ? '' : springRole(item.info);
    const start = x + (role ? 52 : 32);
    // Room on the right for the arrow, the documentation mark and the Git and problem marks.
    const right = (isDir ? 24 : 10) + (doc ? 34 : 0) + (marks ? marks.length * 7 + 6 : 0);
    const node = svg('g', { class: 'item ' + (isDir ? 'dir ' : '') + gitClass(g) + ' ' + level, tabindex: '0', role: 'treeitem', 'aria-label': label },
      svg('title', {}, isDir ? item.path || item.name : item.info ? issueTitle(item.info) : item.path),
      svg('rect', { class: 'box', x, y, width: W, height: H, rx: 6 }),
      svg('image', { href: isDir ? folderIcon(item.name, open) : fileIcon(item.path), x: x + 8, y: y + 7, width: 18, height: 18 }),
      svg('text', { class: 'label', x: start, y: y + 20 }, short(label, Math.floor((x + W - right - start) / 6.8))));
    if (role) node.append(svg('rect', { class: 'chip r-' + role, x: x + 30, y: y + 8, width: 18, height: 16, rx: 3 }), svg('text', { class: 'letter', x: x + 39, y: y + 20 }, ROLES[role]));
    if (isDir) node.append(svg('text', { class: 'arrow', x: x + W - 14, y: y + 21 }, open ? '▾' : '▸'));
    if (marks) node.append(svg('text', { class: 'mark ' + level, x: x + W - (isDir ? 26 : 8) - (doc ? 36 : 0), y: y + 20 }, marks));
    activate(node, () => { if (!isDir) { ui.picked = item.path; openFile(item.path, issues[0] && issues[0].line); render(); } else if (item.path) toggle(ui, item.path); });
    if (doc) {
      const mark = svg('g', { class: 'docchip', tabindex: '0', role: 'button', 'aria-label': t('Documentation: {0}', item.name) },
        svg('title', {}, item.doc.summary || t('Documentation')), svg('rect', { x: x + W - 58, y: y + 8, width: 30, height: 16, rx: 3 }), svg('text', { x: x + W - 43, y: y + 20 }, 'DOC'));
      node.append(activate(mark, () => openDoc(item.doc.path)));
    }
    image.append(node);
  }
  // Zooming only resizes the drawing, keeping the point under the pointer in place.
  const zoom = (factor, atX = canvas.clientWidth / 2, atY = canvas.clientHeight / 2) => {
    const next = Math.min(2.5, Math.max(0.2, ui.zoom * factor)), k = next / ui.zoom;
    const left = (canvas.scrollLeft + atX) * k - atX, up = (canvas.scrollTop + atY) * k - atY;
    ui.zoom = next;
    image.setAttribute('width', width * next);
    image.setAttribute('height', height * next);
    canvas.scrollLeft = left;
    canvas.scrollTop = up;
  };
  bar.append(el('button', { textContent: t('Expand all'), onclick: () => { allFolders(root).forEach(p => ui.folders.add(p)); save(); render(); } }),
    el('button', { textContent: t('Collapse all'), onclick: () => { ui.folders.clear(); save(); render(); } }),
    el('button', { textContent: '−', title: t('Zoom out'), ariaLabel: t('Zoom out'), onclick: () => zoom(0.8) }),
    el('button', { textContent: '+', title: t('Zoom in'), ariaLabel: t('Zoom in'), onclick: () => zoom(1.25) }));
  const canvas = el('div', { className: 'canvas' }, image);
  // Ctrl (or Cmd) with the wheel, and trackpad pinch, zoom like a design canvas.
  canvas.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const at = canvas.getBoundingClientRect();
    zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004), e.clientX - at.left, e.clientY - at.top);
  }, { passive: false });
  canvas.addEventListener('scroll', () => { ui.scroll = [canvas.scrollLeft, canvas.scrollTop]; });
  let from;
  canvas.addEventListener('pointerdown', e => { if (!e.target.closest('.item')) { from = [e.clientX + canvas.scrollLeft, e.clientY + canvas.scrollTop]; canvas.setPointerCapture(e.pointerId); } });
  canvas.addEventListener('pointermove', e => { if (from) { canvas.scrollLeft = from[0] - e.clientX; canvas.scrollTop = from[1] - e.clientY; } });
  canvas.addEventListener('pointerup', () => { from = undefined; });
  // The first view is centered on the project folder.
  requestAnimationFrame(() => {
    if (!ui.scroll) ui.scroll = [0, Math.max(0, top.y * ui.zoom - canvas.clientHeight / 2)];
    canvas.scrollLeft = ui.scroll[0]; canvas.scrollTop = ui.scroll[1];
  });
  return el('div', {},
    cut && el('p', { className: 'notice', textContent: t('Only the first {0} items are drawn. Close some folders to see the rest.', LIMIT) }),
    el('div', { className: 'holder' }, canvas, el('span', { className: 'hint muted', textContent: t('Click a folder to open it, a file to edit it, and DOC to read the folder documentation. Drag to move. Ctrl + scroll to zoom.') })));
}
