// The Access tab (pages, endpoints, calls, permissions) and the Services tab (who depends on whom).
const LEVELS = [['public', 'Public'], ['authenticated', 'Signed in'], ['restricted', 'Needs permission'], ['denied', 'Blocked'], ['unknown', 'Not determined']];
const level = key => el('span', { className: 'lvl l-' + key }, el('i', {}), t(LEVELS.find(l => l[0] === key)[1]));
const where = (path, line) => el('button', { className: 'link', textContent: path + ':' + line, onclick: e => { e.stopPropagation(); openFile(path, line); } });
const verbTag = verb => el('span', { className: 'verb v-' + verb.toLowerCase(), textContent: verb });
const noteText = n => t(n.key, ...n.args);
const segmented = (options, current, choose) => el('div', { className: 'segmented' }, ...options.map(([key, label, count]) =>
  el('button', { className: current === key ? 'on' : '', ariaPressed: String(current === key), onclick: () => choose(key) }, t(label), count === undefined ? null : el('b', { textContent: String(count) }))));

// "workpass.client.microfront" reads as "client" on a box.
const brief = name => name.replace(/^@[^/]+\//, '').replace(/^spring-(petclinic-)?/, '').replace(/[.-](microfront|mfe|mf)$/i, '').replace(/^[\w-]+\./, '');

function accessView(snapshot, git, ui) {
  const a = snapshot.access;
  ui.accessTab ||= a.pages.length ? 'Pages' : 'Endpoints';
  ui.accessLevel ||= '';
  ui.accessQuery ||= '';
  const lists = { Pages: a.pages, Endpoints: a.endpoints, 'API calls': a.calls, Permissions: a.permissions };
  const items = lists[ui.accessTab], permissions = ui.accessTab === 'Permissions';
  const head = el('div', { className: 'pagehead' },
    el('div', {}, el('h2', { textContent: t('Who can reach what') }), el('p', { textContent: t('Read from the code without running it. Guards on the front-end only hide screens; the back-end is what protects data.') })), grow(),
    segmented(Object.keys(lists).map(name => [name, name, lists[name].length]), ui.accessTab, name => { ui.accessTab = name; ui.accessLevel = ''; ui.accessQuery = ''; ui.accessOpen = ''; render(); }));
  // The level cards are also the filter.
  const tiles = permissions || !items.length ? null : el('div', { className: 'tiles' }, ...[['', 'All'], ...LEVELS].map(([key, label]) => {
    const count = key ? items.filter(i => i.access === key).length : items.length;
    return key && !count ? null : el('button', { className: 'tile l-' + (key || 'all') + (ui.accessLevel === key ? ' on' : ''), ariaPressed: String(ui.accessLevel === key), onclick: () => { ui.accessLevel = key; render(); } },
      el('b', { textContent: String(count) }), el('span', {}, el('i', {}), t(label)));
  }).filter(Boolean));
  const body = el('div', { className: 'access' });
  const search = el('input', { type: 'search', className: 'search', placeholder: t('Filter by route, file or permission'), value: ui.accessQuery, ariaLabel: t('Filter by route, file or permission') });
  const draw = () => {
    const q = ui.accessQuery.toLowerCase();
    const shown = items.filter(i => (!ui.accessLevel || i.access === ui.accessLevel)
      && (!q || [i.route, i.url, i.name, i.path, i.target, ...(i.perms || []), ...(i.uses || []).map(u => u.path)].some(v => v && v.toLowerCase().includes(q))));
    const grouped = !permissions && ui.accessTab !== 'Pages' && !ui.accessFlat;
    const first = shown.slice(0, 500);
    const rows = permissions ? first.map(i => permissionRow(i, ui)) : grouped ? familyBlocks(first, ui, !!(q || ui.accessLevel))
      : first.length ? [el('div', { className: 'sheet' }, ...first.map(i => accessRow(i, ui)))] : [];
    if (shown.length > 500) rows.push(el('p', { className: 'muted', textContent: t('Only the first 500 are listed. Use the filter to narrow them.') }));
    body.replaceChildren(...(rows.length ? rows : [el('p', { className: 'empty', textContent: t(items.length ? 'Nothing matches this filter.' : EMPTY[ui.accessTab]) })]));
  };
  const grouping = permissions || ui.accessTab === 'Pages' || !items.length ? [] : [
    segmented([[false, 'By resource'], [true, 'Flat list']], !!ui.accessFlat, flat => { ui.accessFlat = flat; render(); }),
    ui.accessFlat ? null : el('button', { className: 'ghost', textContent: t(ui.families?.size ? 'Collapse all' : 'Expand all'), onclick: () => { ui.families = new Set(ui.families?.size ? [] : items.map(i => family(i).key)); render(); } })];
  search.oninput = () => { ui.accessQuery = search.value; draw(); };
  draw();
  return el('article', { className: 'board' }, head, ...a.notes.map(n => el('div', { className: 'banner' }, el('span', { textContent: noteText(n) }), where(n.path, n.line))),
    tiles, el('div', { className: 'bar-tools' }, search, ...grouping.filter(Boolean)), body);
}

const EMPTY = {
  Pages: 'No pages found. React Router, Next.js, Angular and Vue Router routes are read.',
  Endpoints: 'No endpoints found. Spring, JAX-RS, OpenAPI, NestJS, Express, Fastify, Koa and Next.js are read.',
  'API calls': 'No HTTP calls found. fetch, axios-like clients and Feign clients are read.',
  Permissions: 'No roles or permissions found.',
};

/** The resource a route belongs to: /api/v1/persons/{id} and /api/v1/persons share a family. */
function family(i) {
  const parts = (i.route || i.url).split('/').filter(Boolean);
  let n = 0;
  while (n < parts.length && /^(api|rest|v\d+(\.\d+)?|public|internal)$/i.test(parts[n])) n++;
  const name = parts[n] && !/^[{:*]/.test(parts[n]) ? parts[n] : '';
  const base = '/' + parts.slice(0, name ? n + 1 : n).join('/');
  return { key: (i.unit || i.host || '') + ' ' + base, name: name || '/', base, unit: i.unit || i.host || '' };
}
const ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY'];
function familyBlocks(items, ui, filtering) {
  ui.families ||= new Set();
  const groups = new Map();
  for (const i of items) { const f = family(i); (groups.get(f.key) || groups.set(f.key, { ...f, items: [] }).get(f.key)).items.push(i); }
  const several = new Set([...groups.values()].map(g => g.unit).filter(Boolean)).size > 1;
  return [...groups.values()].sort((a, b) => a.unit.localeCompare(b.unit) || a.name.localeCompare(b.name)).map(g => {
    const open = filtering || groups.size === 1 || ui.families.has(g.key);
    g.items.sort((a, b) => (a.route || a.url).localeCompare(b.route || b.url) || ORDER.indexOf(a.verb) - ORDER.indexOf(b.verb));
    const verbs = ORDER.map(v => [v, g.items.filter(i => i.verb === v).length]).filter(x => x[1]);
    const perms = [...new Set(g.items.flatMap(i => i.perms))];
    const levels = LEVELS.filter(l => g.items.some(i => i.access === l[0]));
    return el('section', { className: 'family' + (open ? ' open' : '') },
      el('button', { className: 'familyhead', ariaExpanded: String(open), onclick: () => { if (!ui.families.delete(g.key)) ui.families.add(g.key); render(); } },
        el('span', { className: 'avatar', textContent: (g.name.replace(/[^a-z0-9]/gi, '').slice(0, 2) || '/').toUpperCase() }),
        el('span', { className: 'who' }, el('strong', { textContent: g.name }), el('small', { textContent: g.base + (several && g.unit ? '  ' + g.unit : '') })),
        el('span', { className: 'verbs' }, ...verbs.map(([v, n]) => el('span', { className: 'verb v-' + v.toLowerCase() }, v, n > 1 ? el('b', { textContent: String(n) }) : null))),
        el('span', { className: 'perms' }, ...perms.slice(0, 2).map(p => el('span', { className: 'perm', textContent: p })), perms.length > 2 ? el('span', { className: 'perm', textContent: '+' + (perms.length - 2) }) : null),
        el('span', { className: 'levels' }, ...levels.map(l => level(l[0]))),
        el('span', { className: 'chevron', textContent: '›' })),
      open ? el('div', { className: 'members' }, ...g.items.map(i => accessRow(i, ui))) : null);
  });
}

function accessRow(i, ui) {
  const title = i.route || i.url, key = [i.verb, title, i.path, i.line].join(' ');
  const open = ui.accessOpen === key;
  const row = el('div', { className: 'entry' + (open ? ' open' : '') });
  row.append(el('button', { className: 'line', ariaExpanded: String(open), onclick: () => { ui.accessOpen = open ? '' : key; render(); } },
    i.verb === 'PAGE' ? null : verbTag(i.verb), el('code', { className: 'route', textContent: title }),
    el('span', { className: 'handler', textContent: i.verb === 'PAGE' ? i.name : i.target ? '→ ' + i.target : i.name || '' }), grow(),
    ...i.perms.slice(0, 3).map(p => el('span', { className: 'perm', textContent: p })), i.perms.length > 3 ? el('span', { className: 'perm', textContent: '+' + (i.perms.length - 3) }) : null, level(i.access)));
  if (!open) return row;
  const proof = (label, path, line, code) => el('div', { className: 'why' }, el('div', {}, el('b', { textContent: label }), where(path, line)), code ? el('pre', { textContent: code }) : null);
  const detail = el('div', { className: 'detail' }, proof(t('Declared at'), i.path, i.line));
  for (const p of i.proofs || []) detail.append(proof(p.label, p.path, p.line, p.code));
  for (const n of i.notes || []) detail.append(el('p', { className: 'muted', textContent: noteText(n) }));
  if (i.proofs && !i.proofs.length) detail.append(el('p', { className: 'muted', textContent: t(i.access === 'public' ? 'No guard was found on this route or its parents.' : 'No rule was found for this route.') }));
  if (!i.proofs && !i.target) detail.append(el('p', { className: 'muted', textContent: t('No endpoint of this workspace matches this call. Open the back-end folder in the same workspace to connect them.') }));
  row.append(detail);
  return row;
}

function permissionRow(p, ui) {
  const open = ui.accessOpen === p.name;
  const row = el('div', { className: 'family' + (open ? ' open' : '') });
  row.append(el('button', { className: 'familyhead', ariaExpanded: String(open), onclick: () => { ui.accessOpen = open ? '' : p.name; render(); } },
    el('span', { className: 'avatar', textContent: p.name.slice(0, 2).toUpperCase() }),
    el('span', { className: 'who' }, el('strong', { textContent: p.name }), el('small', { textContent: t(p.kind) })), grow(),
    !p.front && !p.back ? el('span', { className: 'lvl l-restricted' }, el('i', {}), t('Declared, no use found')) : null,
    el('span', { className: 'side' + (p.front ? '' : ' none') }, el('b', { textContent: String(p.front) }), 'Front-end'),
    el('span', { className: 'side' + (p.back ? '' : ' none') }, el('b', { textContent: String(p.back) }), 'Back-end'),
    el('span', { className: 'chevron', textContent: '›' })));
  if (open) row.append(el('div', { className: 'detail' }, ...p.uses.map(u => el('div', { className: 'why' }, el('div', {}, el('b', { textContent: (u.side === 'front' ? 'Front ' : 'Back ') + u.label }), where(u.path, u.line)), el('pre', { textContent: u.code })))));
  return row;
}

function servicesView(snapshot, git, ui) {
  ui.servicesMode ||= 'Map';
  const a = snapshot.access, units = snapshot.units;
  const nameOf = id => units.find(u => u.id === id)?.name ?? id;
  // localhost is not a dependency; a host named after a module of the workspace is that module.
  const links = snapshot.connections.filter(c => !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(c.to)).map(c => {
    const own = c.toUnit ? null : units.find(u => u.path && (u.name === c.to || u.name.endsWith('-' + c.to)));
    return own ? { ...c, to: own.id, toUnit: true } : c;
  }).filter(c => c.from !== c.to);
  const internal = links.filter(c => c.toUnit);
  const inside = (path, unit) => units.filter(u => path.startsWith(u.path ? u.path + '/' : '')).sort((x, y) => y.path.length - x.path.length)[0] === unit;
  const card = unit => {
    const out = links.filter(c => c.from === unit.id), back = internal.filter(c => c.to === unit.id);
    const folder = unit.path.split('/').pop() || unit.name;
    const channels = a.channels.flatMap(c => c.uses.filter(u => u.unit === folder || u.unit === unit.name).map(u => ({ ...u, channel: c.name })));
    const line = (label, text, proof) => el('p', {}, el('b', { textContent: label + ' ' }), text + ' ', proof ? where(proof.path, proof.line) : null);
    const lines = [
      ...out.map(c => line(t(c.toUnit ? 'Calls' : 'Uses'), `${c.toUnit ? nameOf(c.to) : c.to} (${t(c.type)}, ${t(c.confidence)})`, c.evidence)),
      ...back.map(c => line(t('Called by'), nameOf(c.from), c.evidence)),
      ...a.calls.filter(c => c.target && inside(c.path, unit)).map(c => line(t('Calls endpoint'), `${c.target}${c.host ? ' (' + c.host + ')' : ''}`, c)),
      ...channels.map(u => line(t(u.sends ? 'Sends to' : 'Listens to'), u.channel, u)),
    ];
    return el('section', { className: 'service' }, el('h3', { textContent: unit.name }), el('p', { className: 'muted', textContent: unit.path || '.' }),
      ...(lines.length ? lines : [el('p', { className: 'muted', textContent: t('No dependency was proven for this one.') })]));
  };
  const shared = a.shared.map(s => el('div', { className: 'entry open' },
    el('div', { className: 'row' }, el('span', { className: 'name', textContent: s.name }), grow(),
      el('span', { className: 'tag ' + (s.differs.length ? 'suspect' : 'w-c'), textContent: s.differs.length ? t('{0} fields differ', s.differs.length) : t('Same fields') })),
    el('div', { className: 'detail' }, ...s.places.map(p => el('p', {}, el('b', { textContent: p.unit + ' ' }), where(p.path, p.line),
      el('code', { textContent: s.differs.filter(f => p.fields.includes(f)).map(f => '+ ' + f).join(', ') }))))));
  const title = el('div', { className: 'pagehead' }, el('div', {}, el('h2', { textContent: t('Services and their dependencies') }), el('p', { textContent: t('One card for each application or micro front-end found. Only what a file proves is listed.') })), grow(),
    segmented([['Map', 'Map'], ['Details', 'Details']], ui.servicesMode, m => { ui.servicesMode = m; render(); }));
  if (ui.servicesMode === 'Map' && units.length) return serviceMap(snapshot, ui, links, inside, title);
  return el('article', { className: 'board' }, title,
    units.length ? el('div', { className: 'services' }, ...units.filter(u => units.length === 1 || u.path || snapshot.connections.some(c => c.from === u.id || c.to === u.id)).map(card)) : el('p', { className: 'muted', textContent: t('No build file was found.') }),
    snapshot.remotes.length ? el('div', {}, el('h3', { textContent: t('Micro front-end remotes') }), ...snapshot.remotes.map(r => el('p', {}, el('b', { textContent: r.name + ' ' }), where(r.path, r.line)))) : null,
    el('h3', { textContent: t('Objects repeated across services') }),
    el('p', { className: 'muted', textContent: t('DTOs, events and entities with the same name. Changing one may require changing the others.') }),
    ...(shared.length ? shared : [el('p', { className: 'muted', textContent: t('None found.') })]));
}

const INFRA = /(^|[-_.])(config|discovery|eureka|registry|admin|zipkin|tracing|prometheus|grafana)([-_.]|server|$)/i;

/** Boxes are services, arrows are proven calls. Details appear only for the box that is clicked. */
function serviceMap(snapshot, ui, links, inside, title) {
  const a = snapshot.access, units = snapshot.units;
  const unitAt = path => units.find(u => inside(path, u));
  const edges = new Map();
  const connect = (from, to, proof, kind, endpoint) => {
    if (!from || !to || from === to) return;
    const key = from + ' ' + to;
    const edge = edges.get(key) || edges.set(key, { from, to, kind, proof, endpoints: new Map() }).get(key);
    if (endpoint) edge.endpoints.set(endpoint, proof);
  };
  const style = type => type === 'shared library' ? 'library' : type === 'library import' ? 'import' : type === 'module federation' ? 'remote' : 'call';
  // A call says more than a library between the same two boxes, so libraries come last.
  for (const c of [...links].sort((x, y) => /library/.test(x.type) - /library/.test(y.type))) if (c.toUnit) connect(c.from, c.to, c.evidence, style(c.type));
  for (const c of a.calls) {
    if (!c.target) continue;
    const hits = a.endpoints.filter(e => `${e.verb} ${e.route}` === c.target);
    const hit = hits.find(e => c.host && e.unit && (c.host.includes(e.unit) || e.unit.includes(c.host))) || hits[0];
    if (hit) connect(unitAt(c.path)?.id, unitAt(hit.path)?.id, c, 'call', c.target);
  }
  for (const r of snapshot.federation.length ? [] : snapshot.remotes) connect(unitAt(r.path)?.id, units.find(u => u.name === r.name || u.name.endsWith('-' + r.name) || u.path.endsWith('/' + r.name))?.id, r, 'remote');
  const topics = a.channels.map(c => ({ id: 'topic:' + c.name, name: c.name, topic: true }));
  for (const c of a.channels) for (const u of c.uses) {
    const id = unitAt(u.path)?.id;
    connect(u.sends ? id : 'topic:' + c.name, u.sends ? 'topic:' + c.name : id, u, 'message');
  }

  const linked = new Set([...edges.values()].flatMap(e => [e.from, e.to]));
  const external = id => [...new Set(links.filter(c => !c.toUnit && c.from === id && !INFRA.test(c.to)).map(c => c.to))];
  const nodes = units.filter(u => units.length === 1 || u.path || linked.has(u.id) || external(u.id).length).map(u => ({ id: u.id, name: u.name, unit: u }));
  const isLibrary = e => e.kind === 'library' || e.kind === 'import';
  // A library is something other boxes only depend on as a package.
  const libraries = nodes.filter(n => { const touching = [...edges.values()].filter(e => e.from === n.id || e.to === n.id); return touching.every(e => isLibrary(e)) && (touching.some(e => e.to === n.id) || (!n.unit.app && touching.length > 0)); });
  const infra = nodes.filter(n => !libraries.includes(n) && INFRA.test(n.name));
  const loose = nodes.filter(n => !infra.includes(n) && !libraries.includes(n) && !linked.has(n.id) && !external(n.id).length);
  const main = [...nodes.filter(n => !infra.includes(n) && !libraries.includes(n) && !loose.includes(n)), ...topics];
  const inMain = new Set(main.map(n => n.id));
  const drawn = [...edges.values()].filter(e => inMain.has(e.from) && inMain.has(e.to));

  // Callers on the left. An edge that would close a cycle does not push its target further right.
  const rank = new Map(main.map(n => [n.id, 0])), forward = [], seen = new Set(), stack = new Set();
  const visit = id => { seen.add(id); stack.add(id); for (const e of drawn.filter(x => x.from === id)) { if (stack.has(e.to)) continue; forward.push(e); if (!seen.has(e.to)) visit(e.to); } stack.delete(id); };
  for (const n of [...main].sort((x, y) => drawn.filter(e => e.to === x.id).length - drawn.filter(e => e.to === y.id).length)) if (!seen.has(n.id)) visit(n.id);
  for (let i = 0; i < main.length; i++) for (const e of forward) rank.set(e.to, Math.max(rank.get(e.to), rank.get(e.from) + 1));

  const W = 244, H = 98, GX = 130, GY = 26, DUMMY = 18, PW = 190, PH = 36;
  // Long arrows get a lane of their own in each column they cross, so they never run behind a box.
  const columns = [], lane = new Map();
  for (const n of main) (columns[rank.get(n.id)] ||= []).push({ id: n.id, h: H });
  const hops = new Map();
  for (const e of drawn) {
    const from = rank.get(e.from), to = rank.get(e.to), path = [e.from];
    for (let r = from + 1; r < to; r++) { const id = `lane:${e.from}:${e.to}:${r}`; (columns[r] ||= []).push({ id, h: DUMMY }); lane.set(id, true); path.push(id); }
    path.push(e.to);
    hops.set(e, path);
  }
  const before = new Map(), after = new Map();
  for (const path of hops.values()) for (let i = 1; i < path.length; i++) { (before.get(path[i]) || before.set(path[i], []).get(path[i])).push(path[i - 1]); (after.get(path[i - 1]) || after.set(path[i - 1], []).get(path[i - 1])).push(path[i]); }
  // Order each column by where its neighbours are, to cross fewer arrows.
  const index = () => new Map(columns.flatMap(c => (c || []).map((n, i) => [n.id, i])));
  for (let pass = 0; pass < 4; pass++) for (const [list, links] of pass % 2 ? [[[...columns].reverse(), after]] : [[columns, before]]) for (const column of list) {
    const place = index(), score = n => { const near = links.get(n.id); return near ? near.reduce((sum, id) => sum + place.get(id), 0) / near.length : place.get(n.id); };
    column?.sort((a, b) => score(a) - score(b));
  }
  const tall = c => (c || []).reduce((sum, n) => sum + n.h + GY, -GY);
  const inner = Math.max(H, ...columns.map(tall));
  const span = Math.max(1, columns.length) * (W + GX) - GX;
  const perRow = Math.max(3, Math.floor((Math.max(span, 620) + 14) / (PW + 14)));
  const width = Math.max(span, Math.min(perRow, Math.max(infra.length, libraries.length, loose.length)) * (PW + 14) - 14, 620);
  const at = new Map();
  columns.forEach((column, x) => { let y = (inner - tall(column)) / 2; for (const n of column || []) { at.set(n.id, { x: (width - span) / 2 + x * (W + GX), y, w: W, h: n.h }); y += n.h + GY; } });
  let height = columns.length ? inner : 0;
  const strip = (list, label) => {
    if (!list.length) return [];
    const top = height + (height ? 40 : 14);
    list.forEach((n, i) => at.set(n.id, { x: (i % perRow) * (PW + 14), y: top + 12 + Math.floor(i / perRow) * (PH + 10), w: PW, h: PH }));
    height = top + 12 + Math.ceil(list.length / perRow) * (PH + 10);
    return [svg('text', { x: 0, y: top, class: 'svc-strip' }, t(label))];
  };
  const depth = new Map(libraries.map(n => [n.id, 0]));
  for (let pass = 0; pass < libraries.length; pass++) for (const e of edges.values()) if (depth.has(e.from) && depth.has(e.to) && depth.get(e.to) <= depth.get(e.from) && depth.get(e.from) + 1 < libraries.length) depth.set(e.to, depth.get(e.from) + 1);
  const layers = () => {
    if (!libraries.length) return [];
    const top = height + 46;
    const rows = [];
    for (const n of libraries) (rows[depth.get(n.id)] ||= []).push(n);
    let y = top + 14;
    for (const row of rows.filter(Boolean)) for (let i = 0; i < row.length; i += perRow) {
      const slice = row.slice(i, i + perRow), used = slice.length * (PW + 14) - 14;
      slice.forEach((n, k) => at.set(n.id, { x: (width - used) / 2 + k * (PW + 14), y, w: PW, h: PH }));
      y += PH + 46;
    }
    height = y - 46;
    return [svg('text', { x: 0, y: top - 8, class: 'svc-strip' }, t('Shared libraries'))];
  };
  const labels = [...layers(), ...strip(infra, 'Shared infrastructure'), ...strip(loose, 'No proven links')];

  if (ui.service && (!at.has(ui.service) || lane.has(ui.service))) ui.service = '';
  const selected = ui.service;
  const shown = selected ? [...edges.values()].filter(e => e.from === selected || e.to === selected) : [...edges.values()].filter(e => drawn.includes(e) || isLibrary(e));
  const near = new Set([selected, ...shown.flatMap(e => [e.from, e.to])]);
  const sharedOf = n => n.unit ? a.shared.filter(s => s.places.some(p => unitAt(p.path)?.id === n.id)) : [];
  const nameOf = id => id.startsWith('topic:') ? id.slice(6) : brief(units.find(u => u.id === id)?.name || id);
  const choose = id => () => { ui.service = ui.service === id ? '' : id; render(); };

  // Several arrows on one side of a box are spread along it instead of meeting at one point.
  const port = (list, edge) => { const p = at.get(list.id), all = shown.filter(e => e[list.side] === list.id).sort((x, y) => (at.get(x[list.other])?.y ?? 0) - (at.get(y[list.other])?.y ?? 0)); return p.y + p.h / 2 + (all.indexOf(edge) - (all.length - 1) / 2) * Math.min(14, (p.h - 24) / Math.max(1, all.length - 1)); };
  const marker = (id, cls) => svg('marker', { id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 9, markerHeight: 9, markerUnits: 'userSpaceOnUse', orient: 'auto' }, svg('path', { d: 'M0 0.5L8 4L0 7.5z', class: cls }));
  const pills = [];
  const lines = shown.filter(e => at.has(e.from) && at.has(e.to)).map(e => {
    const p = at.get(e.from), q = at.get(e.to), ahead = !isLibrary(e) && q.x > p.x;
    let d, mid;
    if (ahead) {
      let x = p.x + p.w, y = port({ id: e.from, side: 'from', other: 'to' }, e);
      d = `M${x} ${y}`;
      const points = [...(hops.get(e) || [e.from, e.to]).slice(1, -1).map(id => ({ x: at.get(id).x, y: at.get(id).y + DUMMY / 2, over: W })), { x: q.x, y: port({ id: e.to, side: 'to', other: 'from' }, e), over: 0 }];
      for (const next of points) {
        const bend = (next.x - x) / 2;
        d += `C${x + bend} ${y} ${next.x - bend} ${next.y} ${next.x} ${next.y}`;
        mid ||= { x: (x + next.x) / 2, y: (y + next.y) / 2 };
        if (next.over) d += `h${next.over}`;
        x = next.x + next.over; y = next.y;
      }
    } else if (isLibrary(e)) {
      const slot = (side, other) => { const all = shown.filter(x => isLibrary(x) && x[side] === e[side]).sort((x, y) => at.get(x[other]).x - at.get(y[other]).x), box = at.get(e[side]); return box.x + box.w * (all.indexOf(e) + 1) / (all.length + 1); };
      const x1 = slot('from', 'to'), x2 = slot('to', 'from'), y1 = p.y + p.h, y2 = q.y;
      d = `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
    } else {
      const x1 = p.x + p.w / 2, x2 = q.x + q.w / 2, down = q.y > p.y, y1 = down ? p.y + p.h : p.y, y2 = down ? q.y : q.y + q.h;
      d = `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
      mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    }
    const cls = 'link ' + e.kind + (selected ? ' hot' : '');
    if (e.endpoints.size) {
      const label = t(e.endpoints.size === 1 ? '1 endpoint' : '{0} endpoints', e.endpoints.size), w = label.length * 6 + 18;
      pills.push(svg('g', { class: 'pill' + (selected ? ' hot' : ''), transform: `translate(${mid.x - w / 2} ${mid.y - 10})` }, svg('rect', { width: w, height: 20, rx: 10 }), svg('text', { x: w / 2, y: 14, 'text-anchor': 'middle' }, label)));
    }
    return svg('path', { d, class: cls, 'marker-end': `url(#${selected ? 'tip-hot' : isLibrary(e) ? 'tip-lib' : 'tip'})` });
  });

  const isFront = n => { const mine = list => list.filter(e => unitAt(e.path)?.id === n.id).length; return n.unit.kind === 'node' && !(mine(a.endpoints) && !mine(a.pages)); };
  const boxes = [...main, ...libraries, ...infra, ...loose].map(n => {
    const p = at.get(n.id);
    const cls = 'svc' + (selected === n.id ? ' chosen' : '') + (selected && !near.has(n.id) ? ' faded' : '');
    const g = svg('g', { class: cls, tabindex: 0, role: 'button', 'aria-label': n.name, transform: `translate(${p.x} ${p.y})` });
    if (n.topic) g.append(svg('rect', { class: 'svc-box topic', y: (H - 40) / 2, width: W, height: 40, rx: 20 }), svg('text', { class: 'svc-name', x: W / 2, y: H / 2 + 4, 'text-anchor': 'middle' }, short(n.name, 28)));
    else if (p.h === PH) {
      g.append(svg('rect', { class: 'svc-box', width: PW, height: PH, rx: PH / 2 }), svg('circle', { class: libraries.includes(n) ? 'dot library' : isFront(n) ? 'dot front' : 'dot back', cx: 18, cy: PH / 2, r: 4 }),
        svg('text', { class: 'svc-name small', x: 30, y: PH / 2 + 4 }, short(brief(n.name), 22)));
    } else {
      const front = isFront(n), side = front ? 'front' : 'back';
      const count = a.endpoints.filter(e => unitAt(e.path)?.id === n.id).length, pages = a.pages.filter(e => unitAt(e.path)?.id === n.id).length;
      g.append(svg('rect', { class: 'svc-box', width: W, height: H, rx: 14 }),
        svg('rect', { class: 'icon ' + side, x: 14, y: 14, width: 36, height: 36, rx: 10 }), svg('text', { class: 'icon-text ' + side, x: 32, y: 37, 'text-anchor': 'middle' }, front ? 'UI' : 'API'),
        svg('text', { class: 'svc-name', x: 62, y: 29 }, short(brief(n.name), 21)),
        svg('text', { class: 'svc-sub', x: 62, y: 46 }, [pages ? t('{0} pages', pages) : '', count ? t(count === 1 ? '1 endpoint' : '{0} endpoints', count) : ''].filter(Boolean).join(', ') || t(front ? 'Front-end' : 'Back-end')));
      let x = 14;
      const all = external(n.id);
      for (const name of all) {
        const text = short(name, 13), w = text.length * 6 + 26;
        if (x + w > W - 36) { g.append(svg('text', { class: 'svc-sub', x, y: 79 }, '+' + (all.length - all.indexOf(name)))); break; }
        g.append(svg('rect', { class: 'svc-ext', x, y: 65, width: w, height: 21, rx: 10.5 }), svg('circle', { class: 'extdot', cx: x + 11, cy: 75.5, r: 3 }), svg('text', { class: 'svc-ext', x: x + 19, y: 79 }, text));
        x += w + 6;
      }
      const differs = sharedOf(n).filter(s => s.differs.length).length;
      if (differs) g.append(svg('circle', { class: 'warnmark', cx: W - 2, cy: 2, r: 11 }), svg('text', { class: 'warnmark', x: W - 2, y: 6, 'text-anchor': 'middle' }, String(differs)));
    }
    activate(g, choose(n.id));
    return g;
  });

  const picture = svg('svg', { class: 'servicemap', viewBox: `-16 -16 ${width + 32} ${height + 32}`, width: '100%', role: 'group', 'aria-label': t('Services and their dependencies') }, svg('defs', {}, marker('tip', 'tip'), marker('tip-lib', 'tip lib'), marker('tip-hot', 'tip hot')), ...labels, ...lines, ...boxes, ...pills);
  picture.style.maxWidth = (width + 32) * 1.2 + 'px';

  const section = (label, list) => list.length ? [el('h3', {}, t(label), el('b', { textContent: String(list.length) })), ...list] : [];
  const card = (title, note, proof, extra) => el('button', { className: 'ref', disabled: !proof, title: proof ? proof.path + ':' + proof.line : '', onclick: () => proof && openFile(proof.path, proof.line) },
    el('strong', { textContent: title }), note ? el('small', { textContent: note }) : null, extra || null);
  const endpointRows = e => [...e.endpoints].map(([name, proof]) => { const [verb, ...route] = name.split(' '); return el('button', { className: 'ref sub', title: proof.path + ':' + proof.line, onclick: () => openFile(proof.path, proof.line) }, verbTag(verb), el('code', { textContent: route.join(' ') })); });
  const fields = s => s.differs.length ? el('span', { className: 'fields' }, ...s.differs.slice(0, 4).map(f => el('code', { textContent: f })), s.differs.length > 4 ? el('code', { textContent: '+' + (s.differs.length - 4) }) : null) : null;
  const others = (s, self) => [...new Set(s.places.map(p => p.unit))].filter(u => u !== self).map(u => u.replace(/^spring-(petclinic-)?/, '')).join(', ');
  let side;
  if (selected) {
    const node = [...main, ...libraries, ...infra, ...loose].find(n => n.id === selected);
    const self = node.unit ? node.unit.path.split('/').pop() || node.name : '';
    side = [el('div', { className: 'panelhead' }, el('h2', { textContent: node.name }), el('small', { textContent: node.topic ? t('Topic or queue') : (node.unit.path || '.') })),
      ...section(node.topic ? 'Listened by' : 'Calls', shown.filter(e => e.from === selected && !isLibrary(e)).flatMap(e => [card(nameOf(e.to), '', e.proof), ...endpointRows(e)])),
      ...section(node.topic ? 'Sent by' : 'Called by', shown.filter(e => e.to === selected && !isLibrary(e)).flatMap(e => [card(nameOf(e.from), '', e.proof), ...endpointRows(e)])),
      ...section('Imports', shown.filter(e => e.from === selected && isLibrary(e)).map(e => card(nameOf(e.to), e.kind === 'library' ? t('Library installed, no import found') : '', e.proof))),
      ...section('Imported by', shown.filter(e => e.to === selected && isLibrary(e)).map(e => card(nameOf(e.from), e.kind === 'library' ? t('Library installed, no import found') : '', e.proof))),
      ...section('Exposes', (snapshot.federation.find(f => f.unit === selected)?.exposes || []).map(key => { const used = snapshot.federation.find(f => f.unit === selected).used.filter(u => u.key === key); return card(key, used.length ? t('Used by {0}', [...new Set(used.map(u => u.by))].join(', ')) : '', used[0]); })),
      ...section('Library versions', node.unit ? snapshot.versions.flatMap(v => v.uses.filter(u => u.unit === node.unit.name).map(u => card(v.name, u.version + (v.differs ? ', ' + t('others use a different version') : ''), u))) : []),
      ...section('Uses', node.unit ? links.filter(c => !c.toUnit && c.from === selected).map(c => card(c.to, t(c.type), c.evidence)) : []),
      ...section('Shared objects', sharedOf(node).map(s => card(s.name, others(s, self), s.places.find(p => p.unit !== self), fields(s))))];
    if (side.length === 1) side.push(el('p', { className: 'muted', textContent: t('No dependency was proven for this one.') }));
  } else {
    const differ = a.shared.filter(s => s.differs.length);
    const stat = (value, label, warn) => el('div', { className: 'stat2' + (warn && value ? ' warn' : '') }, el('b', { textContent: String(value) }), el('span', { textContent: t(label) }));
    side = [el('div', { className: 'panelhead' }, el('h2', { textContent: t('Overview') }), el('small', { textContent: t('Click a box to see its connections') })),
      el('div', { className: 'stats2' }, stat(nodes.length - libraries.length, 'Services'), stat(drawn.length, 'Connections'), stat(differ.length + snapshot.versions.filter(v => v.differs).length, 'To check', true)),
      ...section('Check before changing', differ.map(s => card(s.name, others(s), s.places[0], fields(s)))),
      ...section('Different library versions', snapshot.versions.filter(v => v.differs).map(v => card(v.name, '', v.uses[0], el('span', { className: 'fields' }, ...v.uses.map(u => el('code', { textContent: u.unit.replace(/^workpass\.|\.microfront$/g, '') + ' ' + u.version }))))))];
  }
  const legend = el('div', { className: 'maplegend' }, ...[['front', 'Front-end'], ['back', 'Back-end'], ['topic', 'Topic or queue'], ['warn', 'Shared objects with different fields'], ['remote', 'Service or micro front-end connection'], ['import', 'Library imported in the code'], ['library', 'Library installed, no import found']].map(([cls, label]) => el('span', {}, el('i', { className: 'k-' + cls }), t(label))));
  return el('div', { className: 'board wideboard' }, title, split([legend, el('div', { className: 'mapcanvas' }, picture)], side));
}
