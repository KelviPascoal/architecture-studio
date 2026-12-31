function connectionMap(snapshot, links, label) {
  const sources = new Set(links.map(c => c.from));
  const targets = new Set(links.filter(c => c.toUnit).map(c => c.to));
  const units = [...new Set([...snapshot.units.filter(u => u.app).map(u => u.id), ...sources, ...targets])];
  const callers = units.filter(u => sources.has(u) && !targets.has(u));
  const rest = units.filter(u => !callers.includes(u));
  const external = [...new Set(links.filter(c => !c.toUnit).map(c => c.to))];
  const columns = [callers, rest, external].filter(c => c.length);
  const W = 190, H = 34, GAPX = 120, GAPY = 12, pos = new Map();
  columns.forEach((list, x) => list.forEach((id, y) => pos.set((list === external ? 'x:' : 'u:') + id, { x: 8 + x * (W + GAPX), y: 24 + y * (H + GAPY), external: list === external, id })));
  const width = 90 + columns.length * (W + GAPX) - GAPX, height = 30 + Math.max(...columns.map(c => c.length)) * (H + GAPY);
  const image = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': t('Connections') });
  columns.forEach((list, x) => image.append(svg('text', { x: 8 + x * (W + GAPX), y: 14, class: 'col' }, list === external ? t('External') : x ? '' : t('Services'))));
  for (const c of links) {
    const a = pos.get('u:' + c.from), b = pos.get((c.toUnit ? 'u:' : 'x:') + c.to);
    if (!a || !b) continue;
    const same = a.x === b.x, x1 = same || b.x > a.x ? a.x + W : a.x, x2 = same || b.x < a.x ? b.x + W : b.x;
    const c1 = same ? x1 + 70 : (x1 + x2) / 2, c2 = same ? x2 + 70 : (x1 + x2) / 2;
    image.append(svg('path', { class: 'conn c-' + c.confidence, d: `M${x1} ${a.y + H / 2} C${c1} ${a.y + H / 2} ${c2} ${b.y + H / 2} ${x2} ${b.y + H / 2}` }, svg('title', {}, `${c.confidence}: ${c.evidence.code}`)),
      svg('circle', { class: 'end', cx: x2, cy: b.y + H / 2, r: 3 }));
  }
  for (const p of pos.values()) {
    const name = p.external ? p.id : label(p.id);
    image.append(svg('g', { class: 'node' + (p.external ? ' ext' : '') }, svg('rect', { x: p.x, y: p.y, width: W, height: H, rx: p.external ? 2 : 8 }),
      svg('text', { x: p.x + W / 2, y: p.y + H / 2 + 4 }, short(name, 28)), svg('title', {}, name)));
  }
  // A tall map of services is drawn small to keep the diagram below in view; a click shows it full size.
  image.addEventListener('click', () => { image.classList.toggle('large'); fit(); });
  image.prepend(svg('title', {}, t('Click to enlarge')));
  return el('div', { className: 'graph' }, image);
}

const findings = (snapshot, level) => snapshot.files.flatMap(f => f.issues.filter(i => i.level === level).map(i => ({ path: f.path, line: i.line, title: issueText(i), detail: i.code + (i.rule ? '  (' + i.rule + ')' : '') })));

function report(snapshot) {
  const source = snapshot.files.filter(f => !f.test);
  const java = source.filter(f => f.lang === 'java'), web = source.filter(f => f.lang === 'ts');
  const patterns = [], points = [];
  let predominant = 'No predominant pattern found';
  const folders = files => new Set(files.flatMap(f => f.path.split('/').slice(0, -1)));
  const dirs = folders(snapshot.files), has = (...names) => names.filter(n => dirs.has(n));
  const hex = has('domain', 'ports', 'adapters', 'adapter', 'port', 'infrastructure', 'usecases', 'usecase', 'application');
  const folderPattern = (name, list, min) => patterns.push([name, list.length >= min ? 'Detected' : list.length ? 'Partial' : 'Not found', list.length ? ['Folders: {0}', list.join(', ')] : ['No matching folders.']]);
  if (web.length >= java.length && web.length) {
    const count = { features: 0, app: 0, shared: 0, other: 0 };
    for (const f of web) count[layerOf(f.module)]++;
    const total = count.features + count.app + count.shared || 1;
    const features = new Set(web.map(f => f.module).filter(m => layerOf(m) === 'features'));
    const typed = has('components', 'hooks', 'utils', 'helpers', 'services', 'types');
    predominant = features.size >= 3 && count.features / total >= 0.25 ? 'Feature-based' : features.size ? 'Mixed: features and technical types' : typed.length >= 3 ? 'Grouped by technical type' : predominant;
    patterns.push(['Feature-based', features.size ? 'Detected' : 'Not found', features.size ? ['{0} feature modules hold {1} of the application code.', features.size, Math.round(count.features * 100 / total) + '%'] : ['No matching folders.']]);
    folderPattern('Grouped by type', typed, 3);
    folderPattern('Feature-Sliced Design', has('entities', 'widgets'), 2);
    folderPattern('Atomic Design', has('atoms', 'molecules', 'organisms'), 2);
    if (features.size && count.shared) points.push(['Mixed organization: feature modules live next to shared code grouped by type. Keep shared code free of feature knowledge.']);
  }
  if (java.length) {
    const role = name => java.filter(f => f.role === name).length;
    const [c, s, r] = [role('controller'), role('service'), role('repository')];
    const grouped = new Map();
    for (const f of java) if (['controller', 'service', 'repository'].includes(f.role)) (grouped.get(f.module) || grouped.set(f.module, new Set()).get(f.module)).add(f.role);
    const byFeature = [...grouped.values()].filter(x => x.size >= 2).length;
    if (java.length > web.length) predominant = byFeature >= 2 ? 'Package by feature' : c && (s || r) ? 'Layered' : predominant;
    patterns.push(['Layered', c && (s || r) ? 'Detected' : 'Not found', ['{0} controllers, {1} services, {2} repositories.', c, s, r]],
      ['Package by feature', byFeature >= 2 ? 'Detected' : byFeature ? 'Partial' : 'Not found', ['{0} packages group their own controllers, services or repositories.', byFeature]]);
    if (snapshot.spring.modulith) patterns.push(['Spring Modulith', 'Detected', ['Declared in the build file.']]);
    if (snapshot.spring.fieldInjection) points.push(['{0} fields use @Autowired. Spring recommends constructor injection for required dependencies.', snapshot.spring.fieldInjection]);
    for (const m of snapshot.spring.manyDependencies) points.push(['{0} receives {1} dependencies. Check whether it has more than one responsibility.', m.path.split('/').pop(), m.count]);
    if (snapshot.spring.controllerEntity) points.push(['{0} direct dependencies from controllers to entities. Consider returning DTOs.', snapshot.spring.controllerEntity]);
  }
  folderPattern('Hexagonal / Clean', hex, 3);
  patterns.push(['Microservices', snapshot.architecture.type === 'Microservices' ? 'Detected' : 'Not found', [snapshot.architecture.reasons[0]?.key ?? '', ...(snapshot.architecture.reasons[0]?.args ?? [])]]);
  const violations = findings(snapshot, 'violation').length, suspects = findings(snapshot, 'suspect').length;
  if (violations) points.unshift(['{0} rule violations. See Validation.', violations]);
  if (suspects) points.push(['{0} imports cross a common boundary. See Validation.', suspects]);
  if (snapshot.cycles.length) points.push(['{0} import cycles (acyclic dependencies principle).', snapshot.cycles.length]);
  const big = source.filter(f => f.lines > 300).length;
  if (big) points.push(['{0} files have more than 300 lines. Check whether they do more than one thing.', big]);
  if (!snapshot.files.some(f => f.test)) points.push(['No test files were found.']);
  return { predominant, patterns, points };
}

