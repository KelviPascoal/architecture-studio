// The Access tab (pages, endpoints, calls, permissions) and the Services tab (who depends on whom).
const LEVELS = [['public', 'Public'], ['authenticated', 'Signed in'], ['restricted', 'Needs role or permission'], ['denied', 'Blocked'], ['unknown', 'Not determined']];
const level = key => el('span', { className: 'lvl l-' + key }, el('i', {}), t(LEVELS.find(l => l[0] === key)[1]));
const where = (path, line) => el('button', { className: 'link', textContent: path + ':' + line, onclick: e => { e.stopPropagation(); openFile(path, line); } });
const verbTag = verb => el('span', { className: 'verb v-' + verb.toLowerCase(), textContent: verb });
const noteText = n => t(n.key, ...n.args);
const segmented = (options, current, choose) => el('div', { className: 'segmented' }, ...options.map(([key, label, count]) =>
  el('button', { className: current === key ? 'on' : '', ariaPressed: String(current === key), onclick: () => choose(key) }, t(label), count === undefined ? null : el('b', { textContent: String(count) }))));

// "workpass.client.microfront" reads as "client" on a box.
const brief = name => name.replace(/^@[^/]+\//, '').replace(/^spring-(petclinic-)?/, '').replace(/[.-](microfront|mfe|mf)$/i, '').replace(/^[\w-]+\./, '');

// MANAGE_USERS reads as "Manage users"; the code stays in the tooltip and in the details.
const readable = name => { const s = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/[:.]/g, ': ').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
const chip = (name, cls = '', text = readable(name)) => el('span', { className: 'perm ' + cls, title: name, textContent: text });
const roleChip = name => chip(name, 'role', t('Role: {0}', readable(name)));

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
      && (!q || [i.route, i.url, i.name, i.path, i.target, ...(i.perms || []), ...(i.roles || []), ...(i.actions || []).flatMap(x => [x.name, readable(x.name), x.label]), ...(i.uses || []).map(u => u.path)].some(v => v && v.toLowerCase().includes(q))));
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

// ---------------------------------------------------------------- API documentation
const areaLabel = area => { const [kind, name] = (area || 'module:').split(':'); return kind === 'feature' ? t('Feature: {0}', name) : kind === 'shared' ? (name ? t('Shared: {0}', name) : t('Shared')) : name || '/'; };
const areaRank = area => ['feature', 'module', 'shared'].indexOf((area || '').split(':')[0]);
function apiGroups(items) {
  const groups = new Map();
  for (const i of items) { const key = (i.unit ? i.unit + ' ' : '') + i.area; (groups.get(key) || groups.set(key, { area: i.area, unit: i.unit || '', items: [] }).get(key)).items.push(i); }
  for (const g of groups.values()) g.items.sort((a, b) => (a.route || a.url).localeCompare(b.route || b.url) || ORDER.indexOf(a.verb) - ORDER.indexOf(b.verb));
  return [...groups.values()].sort((a, b) => a.unit.localeCompare(b.unit) || areaRank(a.area) - areaRank(b.area) || a.area.localeCompare(b.area));
}
const apiWho = i => i.route ? [...(i.roles || []), ...i.perms].map(readable).join(', ') || t((LEVELS.find(l => l[0] === i.access) || LEVELS[4])[1]) : i.service || '';

function apiMarkdown(snapshot) {
  const cell = x => String(x || '').replace(/\|/g, '\\|');
  const out = ['# ' + t('API documentation') + ': ' + document.body.dataset.project, ''];
  const section = (title, items, columns, row) => {
    if (!items.length) return;
    out.push('## ' + title + ' (' + items.length + ')', '');
    for (const g of apiGroups(items)) out.push('### ' + (g.unit ? g.unit + ' / ' : '') + areaLabel(g.area) + ' (' + g.items.length + ')', '', '| ' + columns.join(' | ') + ' |', '|' + columns.map(() => '---').join('|') + '|', ...g.items.map(i => '| ' + row(i).map(cell).join(' | ') + ' |'), '');
  };
  section(t('APIs exposed by this project'), snapshot.access.endpoints, [t('Method'), t('Path'), t('Handler'), t('Access'), t('File')], i => [i.verb, '`' + i.route + '`', i.name, apiWho(i), i.path + ':' + i.line]);
  section(t('APIs this project calls'), snapshot.access.calls, [t('Method'), t('Path'), t('Function'), t('Service'), t('File')], i => [i.verb, '`' + i.url + '`', i.name, i.service, i.path + ':' + i.line]);
  const documented = [...snapshot.access.endpoints, ...snapshot.access.calls].filter(i => i.doc);
  if (documented.length) out.push('## ' + t('Request and response'), '', ...documented.flatMap(docMarkdown));
  out.push('_' + t('Read from the code without running it. A URL assembled at run time may be missing.') + '_', '');
  return out.join('\n');
}

function apiRow(i, ui) {
  const key = [i.verb, i.route || i.url, i.path, i.line].join(' '), open = ui.apiRow === key;
  const toggle = () => { ui.apiRow = open ? '' : key; render(); };
  return el('div', { className: 'entry' + (open ? ' open' : '') },
    el('div', { className: 'line api', role: 'button', tabIndex: 0, ariaExpanded: String(open), onclick: toggle, onkeydown: e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } } },
      verbTag(i.verb), el('code', { className: 'route', textContent: i.route || i.url }), el('span', { className: 'handler', textContent: i.name || '' }), grow(),
      apiWho(i) ? el('span', { className: 'perm', textContent: apiWho(i) }) : null, where(i.path, i.line), el('span', { className: 'chevron', textContent: '›' })),
    open ? el('div', { className: 'detail' }, docPanel(i) || el('p', { className: 'muted', textContent: t('Nothing found in the code.') })) : null);
}

function apisView(snapshot, git, ui) {
  const a = snapshot.access;
  ui.apiSide ||= a.calls.length || !a.endpoints.length ? 'Consumed' : 'Exposed';
  ui.apiQuery ||= '';
  ui.apiOpen ||= new Set();
  const items = ui.apiSide === 'Consumed' ? a.calls : a.endpoints;
  const head = el('div', { className: 'pagehead' },
    el('div', {}, el('h2', { textContent: t('API documentation') }), el('p', { textContent: t('Every API the project calls and every API it opens, grouped by feature or module.') })), grow(),
    segmented([['Consumed', 'APIs this project calls', a.calls.length], ['Exposed', 'APIs this project exposes', a.endpoints.length]], ui.apiSide, side => { ui.apiSide = side; ui.apiQuery = ''; ui.apiOpen = new Set(); render(); }));
  const body = el('div', { className: 'access' });
  const search = el('input', { type: 'search', className: 'search', placeholder: t('Filter by path, function, service or file'), value: ui.apiQuery, ariaLabel: t('Filter by path, function, service or file') });
  const draw = () => {
    const q = ui.apiQuery.toLowerCase();
    const shown = items.filter(i => !q || [i.verb, i.route, i.url, i.name, i.path, i.service, areaLabel(i.area)].some(v => v && v.toLowerCase().includes(q)));
    const groups = apiGroups(shown);
    body.replaceChildren(...(groups.length ? groups.map(g => {
      const key = g.unit + g.area, open = !!q || groups.length === 1 || ui.apiOpen.has(key);
      return el('section', { className: 'family' + (open ? ' open' : '') },
        el('button', { className: 'familyhead', ariaExpanded: String(open), onclick: () => { if (!ui.apiOpen.delete(key)) ui.apiOpen.add(key); render(); } },
          el('span', { className: 'who' }, el('strong', { textContent: areaLabel(g.area) }), el('small', { textContent: g.unit })), grow(),
          el('span', { className: 'verbs' }, ...ORDER.map(v => [v, g.items.filter(i => i.verb === v).length]).filter(x => x[1]).map(([v, n]) => el('span', { className: 'verb v-' + v.toLowerCase() }, v, el('b', { textContent: String(n) })))),
          el('span', { className: 'chevron', textContent: '›' })),
        open ? el('div', { className: 'members' }, ...g.items.map(i => apiRow(i, ui))) : null);
    }) : [el('p', { className: 'empty', textContent: t(items.length ? 'Nothing matches this filter.' : ui.apiSide === 'Consumed' ? EMPTY['API calls'] : EMPTY.Endpoints) })]));
  };
  search.oninput = () => { ui.apiQuery = search.value; draw(); };
  draw();
  const all = new Set(apiGroups(items).map(g => g.unit + g.area));
  return el('article', { className: 'board' }, head, el('div', { className: 'bar-tools' }, search,
    el('button', { className: 'ghost', textContent: t(ui.apiOpen.size ? 'Collapse all' : 'Expand all'), onclick: () => { ui.apiOpen = ui.apiOpen.size ? new Set() : all; render(); } }),
    el('button', { textContent: t('Export Markdown'), onclick: () => api.postMessage({ type: 'export', text: apiMarkdown(snapshot) }) })), body);
}

const ENTITY_ROLES = { entity: 'Entity', request: 'Request', response: 'Response', enum: 'Enum', other: 'Other' };
const FAMILY_PAGE = 80;
/** The other types a field points to, so a relation can be followed. */
const pointsTo = (e, names) => [...new Set(e.fields.flatMap(f => (f.type + ' ' + (f.note?.startsWith('ref ') ? f.note.slice(4) : '')).match(/[A-Z]\w*/g) || []))].filter(n => n !== e.name && names.has(n));
const fieldNote = n => !n ? null : n === 'key' ? t('key') : n.startsWith('from ') ? t('from {0}', n.slice(5)) : n;

function entityBlock(e, names, go) {
  const links = pointsTo(e, names);
  return el('div', { className: 'docblock entity' },
    el('div', { className: 'entityhead' }, el('strong', { textContent: e.name }), el('span', { className: 'role r-' + e.role, textContent: t(ENTITY_ROLES[e.role]) }), el('small', { textContent: e.source }), grow(), where(e.path, e.line)),
    e.extends ? el('p', { className: 'muted', textContent: t('Extends {0}', e.extends) }) : null,
    ...e.fields.map(f => el('div', { className: 'field' }, el('code', { textContent: f.name }), el('span', { className: 'type', textContent: f.type }),
      f.required ? el('span', { className: 'req', textContent: t('required') }) : null, f.note ? el('span', { className: 'muted', textContent: fieldNote(f.note) }) : null)),
    links.length ? el('div', { className: 'field' }, el('small', { textContent: t('Related to') }), ...links.map(n => el('button', { className: 'ghost', textContent: n, onclick: () => go(n) }))) : null,
    e.usedBy.length ? el('div', { className: 'usedby' }, el('small', { textContent: t('Used by') }), ...e.usedBy.map(u => el('div', { className: 'field' }, verbTag(u.verb), el('code', { textContent: u.route }), el('span', { className: 'muted', textContent: t(u.as === 'request' ? 'Request body' : 'Response body') })))) : null);
}

function entityGroups(list) {
  const groups = new Map();
  for (const e of list) (groups.get(e.unit + '|' + e.family) || groups.set(e.unit + '|' + e.family, { unit: e.unit, family: e.family, items: [] }).get(e.unit + '|' + e.family)).items.push(e);
  const order = Object.keys(ENTITY_ROLES);
  for (const g of groups.values()) g.items.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.name.localeCompare(b.name));
  return [...groups.values()].sort((a, b) => a.family.localeCompare(b.family));
}

function entityMarkdown(snapshot) {
  const out = ['# ' + t('Entities') + ': ' + document.body.dataset.project, ''];
  for (const g of entityGroups(snapshot.access.entities)) {
    out.push('## ' + g.family + (g.unit ? ' (' + g.unit + ')' : ''), '');
    for (const e of g.items) out.push('### ' + e.name + ' · ' + t(ENTITY_ROLES[e.role]), '', e.path + ':' + e.line, '', ...e.fields.map(f => '- `' + f.name + '`: ' + f.type.replace(/</g, '&lt;') + (f.required ? ' (' + t('required') + ')' : '') + (f.note ? ', ' + fieldNote(f.note) : '')), '',
      ...e.usedBy.map(u => '- ' + t('Used by') + ' ' + u.verb + ' `' + u.route + '`'), '');
  }
  return out.join('\n');
}

function entitiesView(snapshot, git, ui) {
  const all = snapshot.access.entities || [];
  ui.entityQuery ||= '';
  ui.entityOpen ||= new Set();
  ui.entityShown ||= FAMILY_PAGE;
  const names = new Set(all.map(e => e.name));
  const head = el('div', { className: 'pagehead' }, el('div', {}, el('h2', { textContent: t('Entities') }), el('p', { textContent: t('The data types of the back-end, grouped by family: entities, requests and responses.') })), grow(),
    el('span', { className: 'muted', textContent: t('{0} types in {1} families', all.length, entityGroups(all).length) }));
  const body = el('div', { className: 'access' });
  const search = el('input', { type: 'search', className: 'search', placeholder: t('Filter by name or field'), value: ui.entityQuery, ariaLabel: t('Filter by name or field') });
  const go = name => { const e = all.find(x => x.name === name); ui.entityQuery = e.family; ui.entityOpen.add(e.unit + '|' + e.family); render(); };
  const draw = () => {
    const q = ui.entityQuery.toLowerCase();
    // A match shows the whole family, so the request and response stay next to their entity.
    const groups = entityGroups(all).filter(g => !q || g.family.toLowerCase().includes(q) || g.items.some(e => e.name.toLowerCase().includes(q) || e.fields.some(f => f.name.toLowerCase().includes(q))));
    body.replaceChildren(...(groups.length ? groups.slice(0, ui.entityShown).map(g => {
      const key = g.unit + '|' + g.family, open = ui.entityOpen.has(key) || groups.length === 1;
      return el('section', { className: 'family' + (open ? ' open' : '') },
        el('button', { className: 'familyhead', ariaExpanded: String(open), onclick: () => { if (!ui.entityOpen.delete(key)) ui.entityOpen.add(key); render(); } },
          el('span', { className: 'avatar', textContent: g.family.slice(0, 2).toUpperCase() }),
          el('span', { className: 'who' }, el('strong', { textContent: g.family }), el('small', { textContent: g.unit })), grow(),
          ...Object.keys(ENTITY_ROLES).map(r => [r, g.items.filter(e => e.role === r).length]).filter(x => x[1]).map(([r, n]) => el('span', { className: 'role r-' + r }, t(ENTITY_ROLES[r]), el('b', { textContent: String(n) }))),
          el('span', { className: 'chevron', textContent: '›' })),
        open ? el('div', { className: 'detail entities' }, ...g.items.map(e => entityBlock(e, names, go))) : null);
    }) : [el('p', { className: 'empty', textContent: t(all.length ? 'Nothing matches this filter.' : 'No back-end types found. Java classes and records, TypeORM, Prisma, Mongoose, zod, DTO classes and OpenAPI schemas are read.') })]),
      ...(groups.length > ui.entityShown ? [el('button', { className: 'ghost', textContent: t('Show more'), onclick: () => { ui.entityShown += FAMILY_PAGE; render(); } })] : []));
  };
  search.oninput = () => { ui.entityQuery = search.value; draw(); };
  draw();
  return el('article', { className: 'board' }, head, el('div', { className: 'bar-tools' }, search,
    el('button', { className: 'ghost', textContent: t(ui.entityOpen.size ? 'Collapse all' : 'Expand all'), onclick: () => { ui.entityOpen = ui.entityOpen.size ? new Set() : new Set(entityGroups(all).slice(0, ui.entityShown).map(g => g.unit + '|' + g.family)); render(); } }),
    el('button', { textContent: t('Export Markdown'), onclick: () => api.postMessage({ type: 'export', text: entityMarkdown(snapshot) }) })), body);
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

const PLACES = [['path', 'Path parameters'], ['query', 'Query parameters'], ['header', 'Headers'], ['cookie', 'Cookies']];
/** Fields of a body as an indented list. */
const fieldList = (fields, depth = 0) => fields.flatMap(f => [
  el('div', { className: 'field', style: `padding-left:${depth * 18}px` }, el('code', { textContent: t(f.name) }), el('span', { className: 'type', textContent: t(f.type) }),
    f.required ? el('span', { className: 'req', textContent: t('required') }) : null, f.from ? el('span', { className: 'muted', textContent: t(f.from.replace(/ by .*/, ' by {0}'), f.from.split(' by ')[1]) }) : null),
  ...(f.fields ? fieldList(f.fields, depth + 1) : [])]);
const block = (title, ...content) => el('section', { className: 'docblock' }, el('h4', { textContent: title }), ...content);
const none = () => el('p', { className: 'muted', textContent: t('Nothing found in the code.') });
const bodyBlock = shape => shape ? [el('div', { className: 'field' }, el('span', { className: 'type whole', textContent: shape.type })), ...fieldList(shape.fields || [])] : [none()];

/** What goes in and what comes back, as read from the code. Nothing is sent. */
function docPanel(i) {
  const d = i.doc;
  if (!d) return null;
  const inPlace = (list, place) => list.filter(p => p.in === place);
  const group = list => PLACES.flatMap(([place, title]) => inPlace(list, place).length ? [el('h5', { textContent: t(title) }), ...fieldList(inPlace(list, place))] : []);
  const sent = group(d.params), back = group(d.returns);
  return el('div', { className: 'doc' },
    block(t('Who can call it'), el('div', { className: 'field' }, level(i.access), ...(i.perms || []).map(p => chip(p, 'need')))),
    el('div', { className: 'docsides' },
      el('div', {}, block(t('Request'), ...(sent.length ? sent : [none()])), block(t('Request body'), ...bodyBlock(d.body))),
      el('div', {}, block(t('Response'), !d.statuses.length && !back.length ? none() : null, d.statuses.length ? el('div', { className: 'field' }, ...d.statuses.map(s => el('span', { className: 'status s' + String(s)[0], textContent: s }))) : null, ...back), block(t('Response body'), ...bodyBlock(d.response)))),
    d.spec ? el('p', { className: 'muted', textContent: t('Completed with the API description file of this project.') }) : null);
}

/** The same panel as Markdown lines. */
function docMarkdown(i) {
  const d = i.doc, out = [];
  const add = (fields, depth) => { for (const f of fields) { out.push('  '.repeat(depth) + '- `' + t(f.name) + '`: ' + t(f.type) + (f.required ? ' (' + t('required') + ')' : '')); if (f.fields) add(f.fields, depth + 1); } };
  out.push('#### ' + i.verb + ' `' + (i.route || i.url) + '`', '');
  out.push('**' + t('Who can call it') + ':** ' + (apiWho({ ...i, service: undefined }) || t('Not determined')), '');
  for (const [list, title] of [[d.params, 'Request'], [d.returns, 'Response']]) for (const [place, label] of PLACES) {
    const found = list.filter(p => p.in === place);
    if (found.length) { out.push('**' + t(title) + ', ' + t(label) + '**', ''); add(found, 0); out.push(''); }
  }
  if (d.statuses.length) out.push('**Status:** ' + d.statuses.join(', '), '');
  for (const [shape, title] of [[d.body, 'Request body'], [d.response, 'Response body']]) if (shape) { out.push('**' + t(title) + ':** ' + shape.type.replace(/[<>]/g, c => c === '<' ? '&lt;' : '&gt;'), ''); add(shape.fields || [], 0); out.push(''); }
  return out;
}

function accessRow(i, ui) {
  const title = i.route || i.url, key = [i.verb, title, i.path, i.line].join(' ');
  const open = ui.accessOpen === key;
  const row = el('div', { className: 'entry' + (open ? ' open' : '') });
  row.append(el('button', { className: 'line', ariaExpanded: String(open), onclick: () => { ui.accessOpen = open ? '' : key; render(); } },
    i.verb === 'PAGE' ? null : verbTag(i.verb), el('code', { className: 'route', textContent: title }),
    el('span', { className: 'handler', textContent: i.verb === 'PAGE' ? i.name : i.target ? '→ ' + i.target : i.name || '' }), grow(),
    ...(i.roles || []).map(roleChip), ...i.perms.slice(0, 4).map(p => chip(p, 'need')), i.perms.length > 4 ? el('span', { className: 'perm', textContent: '+' + (i.perms.length - 4) }) : null, level(i.access)));
  // What the page lets each permission do, visible without opening the row.
  if (i.actions?.length) {
    const shown = open ? i.actions : i.actions.slice(0, 6);
    row.append(el('div', { className: 'inside' }, el('small', { textContent: t('Inside this page') }),
      ...shown.map(x => el('button', { className: 'action', title: x.name + '  ' + x.path + ':' + x.line, onclick: () => openFile(x.path, x.line) }, chip(x.name), x.label ? el('span', { textContent: x.label }) : null)),
      i.actions.length > shown.length ? el('span', { className: 'perm', textContent: '+' + (i.actions.length - shown.length) }) : null));
  }
  if (!open) return row;
  const proof = (label, path, line, code) => el('div', { className: 'why' }, el('div', {}, el('b', { textContent: label }), where(path, line)), code ? el('pre', { textContent: code }) : null);
  const detail = el('div', { className: 'detail' }, docPanel(i), proof(t('Declared at'), i.path, i.line));
  for (const p of i.proofs || []) detail.append(proof(p.label, p.path, p.line, p.code));
  for (const x of i.actions || []) detail.append(proof(readable(x.name) + (x.label ? ' → ' + x.label : ''), x.path, x.line, x.code));
  for (const n of i.notes || []) if (!i.actions?.length || n.key !== 'Parts of the page require {0}') detail.append(el('p', { className: 'muted', textContent: noteText(n) }));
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
