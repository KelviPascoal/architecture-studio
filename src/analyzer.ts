import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { Cache, Cycle, FileInfo, Parsed, Root, Snapshot, Unit } from './types';
import { parseTs } from './tsparse';
import { javaParser } from './javaparse';
import { readTsAccess } from './tsaccess';
import { buildAccess } from './access';
import { workspaceLinks } from './workspace';
import { readNodeAccess } from './nodeaccess';
import { broken, readZones, type Zone } from './eslint';
import { DOCUMENTATION, applicationName, classify, connectionTo, fromConfig, type ConfigFile } from './connections';

const IGNORED = new Set(['node_modules', 'target', 'build', 'dist', '.git', 'coverage', 'out', '.gradle', '.idea', '.next']);
const SOURCE = /\.(tsx?|jsx?|mts|cts|java)$/;
const CONFIG = /^(application|bootstrap)[\w.-]*\.(ya?ml|properties)$|^pom\.xml$|^build\.gradle(\.kts)?$|^package\.json$/;
const ESLINT = /^(\.eslintrc(\.(js|cjs|json))?|eslint\.config\.(js|mjs|cjs|ts))$/;

interface Entry { file: string; name: string; root: Root; }
interface Found { others: string[]; sources: Entry[]; docs: Entry[]; configs: Entry[]; eslint: Entry[]; }

function isWorktree(dir: string) {
  try { return /[\\/]worktrees[\\/]/.test(fs.readFileSync(path.join(dir, '.git'), 'utf8')); } catch { return false; }
}

function walk(root: Root, dir: string, prefix: string, found: Found) {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const file = path.join(dir, e.name);
    const entry = () => ({ file, root, name: prefix + path.relative(root.path, file).split(path.sep).join('/') });
    if (e.isDirectory()) {
      // "build" and "out" are also legitimate Java package names.
      const inJava = /[\\/]src[\\/](main|test)[\\/]java([\\/]|$)/.test(dir);
      if (isWorktree(file)) continue;
      if (!IGNORED.has(e.name) || (inJava && (e.name === 'build' || e.name === 'out'))) walk(root, file, prefix, found);
    } else if (e.isFile()) {
      if (SOURCE.test(e.name) && !e.name.endsWith('.d.ts')) found.sources.push(entry());
      else if (e.name === path.basename(dir) + '.md') found.docs.push(entry());
      else if (found.others.length < 5000 && e.name !== '.DS_Store') found.others.push(entry().name);
      if (CONFIG.test(e.name)) found.configs.push(entry());
      if (ESLINT.test(e.name)) found.eslint.push(entry());
    }
  }
}

/** For TS, modules are relative to the nearest "src" folder, so each package of a monorepo keeps its own. */
export function moduleOf(rel: string): string {
  const p = rel.split('/');
  const src = p.lastIndexOf('src');
  const app = src > 0 ? p.slice(0, src).join('/') + ':' : '';
  const rest = p.slice(src + 1);
  const name = rest[0] === 'features' && rest.length > 2 ? 'features/' + rest[1] : rest.length > 1 ? rest[0] : '(root)';
  return app + name;
}

const split = (m: string) => { const i = m.indexOf(':'); return [m.slice(0, i + 1), m.slice(i + 1)]; };
const isTest = (f: string) => /(\.(test|spec)\.|\/__tests__\/|\/testing\/|\/src\/test\/|Tests?\.java$)/.test('/' + f);
const layer = (m: string) => m.startsWith('features/') ? 'feature'
  : ['app', 'pages'].includes(m) ? 'app'
  : ['shared', 'components', 'hooks', 'lib', 'utils', 'types', 'helpers'].includes(m) ? 'shared' : 'other';

/** Common conventions, not rules declared by the project, so these are reported as "suspect". */
function judgeTs(source: string, target: string): [string, string] | undefined {
  const [appA, from] = split(source), [appB, to] = split(target);
  if (appA !== appB || from === to) return;
  const a = layer(from), b = layer(to);
  if (a === 'feature' && b === 'feature') return ['imports from {0}', to.slice(9)];
  if (a === 'feature' && b === 'app') return ['feature imports from {0}', to];
  if (a === 'shared' && (b === 'feature' || b === 'app')) return ['shared imports from {0}', to.replace('features/', '')];
  return;
}

const FORBIDDEN: Record<string, string[]> = {
  controller: ['repository'], advice: ['repository'], service: ['controller'],
  repository: ['service', 'controller'], entity: ['service', 'repository', 'controller'],
};

function roleOfTs(name: string, file: string): string {
  if (isTest(name)) return 'test';
  if (/\.[jt]sx$/.test(file)) return 'component';
  if (/(^|\/)use[-A-Z]|\/hooks\//.test(name)) return 'hook';
  if (/[.-]service\.|\/services\//.test(name)) return 'service';
  if (/(\.|-)controller\./.test(name)) return 'controller';
  if (/(\.|-)repository\./.test(name)) return 'repository';
  return 'ts';
}

function roleOfJava(j: NonNullable<Parsed['java']>, name: string): string {
  const has = (...a: string[]) => a.some(x => j.annotations.includes(x));
  if (isTest(name)) return 'test';
  if (has('RestController', 'Controller')) return 'controller';
  if (has('ControllerAdvice', 'RestControllerAdvice')) return 'advice';
  if (has('Service')) return 'service';
  if (has('Entity', 'Document', 'MappedSuperclass', 'Embeddable')) return 'entity';
  if (has('Repository') || (j.kind === 'interface' && j.supertypes.some(s => /Repository$/.test(s)))) return 'repository';
  if (has('SpringBootApplication')) return 'app';
  if (has('Configuration', 'ConfigurationProperties')) return 'config';
  if (has('Mapper') || /Mapper$/.test(j.name)) return 'mapper';
  if (has('FeignClient')) return 'client';
  if (/(Dto|DTO|Request|Response)$/.test(j.name)) return 'dto';
  if (/Controller$/.test(j.name)) return 'controller';
  if (/Service(Impl)?$/.test(j.name)) return 'service';
  if (/Repository(Impl)?$/.test(j.name)) return 'repository';
  if (has('Component')) return 'component';
  return j.kind === 'interface' ? 'interface' : j.kind === 'enum' ? 'enum' : 'class';
}

/** Tarjan's strongly connected components, iterative so that long import chains cannot overflow the stack. */
function cycles(graph: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], on = new Set<string>();
  const found: string[][] = [];
  let next = 0;
  for (const start of graph.keys()) {
    if (index.has(start)) continue;
    const work: [string, Iterator<string>][] = [];
    const visit = (v: string) => {
      index.set(v, next); low.set(v, next++); stack.push(v); on.add(v);
      work.push([v, (graph.get(v) ?? new Set<string>()).values()]);
    };
    visit(start);
    while (work.length) {
      const [v, edges] = work[work.length - 1];
      const step = edges.next();
      if (!step.done) {
        const w = step.value;
        if (!index.has(w)) visit(w);
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p)!, low.get(v)!)); }
      if (low.get(v) === index.get(v)) {
        const group: string[] = [];
        let w: string;
        do { w = stack.pop()!; on.delete(w); group.push(w); } while (w !== v);
        if (group.length > 1) found.push(group.sort());
      }
    }
  }
  return found.sort((a, b) => b.length - a.length);
}

const add = (map: Map<string, Set<string>>, key: string, value: string) => {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key)!.add(value);
};

export interface Options { wasmDir: string; cache?: Cache; progress?: (phase: string, done: number, total: number) => void; }

export async function analyze(roots: Root[] | string, options: Options): Promise<Snapshot> {
  if (typeof roots === 'string') roots = [{ name: path.basename(roots), path: roots }];
  const multi = roots.length > 1;
  const found: Found = { others: [], sources: [], docs: [], configs: [], eslint: [] };
  options.progress?.('Finding files', 0, 0);
  for (const root of roots) walk(root, root.path, multi ? root.name + '/' : '', found);

  // 1. Read and parse. Unchanged files come from the cache.
  const cache: Cache = options.cache ?? new Map();
  const parsed = new Map<string, Parsed>();
  let parseJava: Awaited<ReturnType<typeof javaParser>> | undefined;
  let done = 0;
  // Names of guards that a project declares for itself.
  const guards: string[] = [];
  for (const root of roots) {
    try { guards.push(...(JSON.parse(fs.readFileSync(path.join(root.path, '.architecture-studio.json'), 'utf8')).guards ?? []).filter((g: unknown) => typeof g === 'string')); } catch { /* optional file */ }
  }
  // A parser that fails to start must stop the analysis, not leave Java files empty.
  if (found.sources.some(e => e.file.endsWith('.java'))) parseJava = await javaParser(options.wasmDir);
  for (const e of found.sources) {
    if (done++ % 100 === 0) options.progress?.('Reading files', done, found.sources.length);
    try {
      const stat = fs.statSync(e.file);
      let p = cache.get(e.file);
      if (!p || p.mtime !== stat.mtimeMs || p.size !== stat.size) {
        const text = stat.size > 2_000_000 ? '' : fs.readFileSync(e.file, 'utf8');
        const lines = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
        const body = e.file.endsWith('.java') ? parseJava!(text) : { ...parseTs(text), ts: readTsAccess(text, e.file, guards), node: readNodeAccess(text, e.file) };
        p = { mtime: stat.mtimeMs, size: stat.size, lines, ...body };
        cache.set(e.file, p);
      }
      parsed.set(e.file, p);
    } catch { /* unreadable files are listed without details */ }
  }
  const present = new Set(found.sources.map(e => e.file));
  for (const key of cache.keys()) if (!present.has(key)) cache.delete(key);

  const snapshot: Snapshot = {
    linkEvidence: {}, mentions: {}, remotes: [], scopes: [],
    access: { entities: [], shared: [], channels: [], pages: [], endpoints: [], calls: [], permissions: [], notes: [] },
    federation: [], versions: [], others: found.others, files: [], docs: [], imports: 0, unresolved: [], links: {}, suspectLinks: [], externals: [], cycles: [], units: [], connections: [], endpoints: [],
    architecture: { type: 'Not identified', confidence: 'low', reasons: [] }, rules: 0,
    spring: { fieldInjection: 0, manyDependencies: [], controllerEntity: 0, modulith: false },
  };

  // 2. Units: each build file is a unit (a service or application).
  options.progress?.('Finding services', 0, 0);
  const configs: ConfigFile[] = [];
  const unitDirs = new Map<string, Unit>();
  for (const e of found.configs) {
    let text = '';
    try { text = fs.readFileSync(e.file, 'utf8'); } catch { continue; }
    const base = path.basename(e.file), dir = path.dirname(e.file);
    if (/^(pom\.xml|build\.gradle(\.kts)?|package\.json)$/.test(base)) {
      const node = base === 'package.json';
      let name = path.basename(dir), app = false;
      if (node) {
        try {
          const json = JSON.parse(text);
          app = !!(json.scripts?.start || json.scripts?.dev) && !json.workspaces;
          name = json.name ?? name;
        } catch { continue; }
      }
      if (/spring-modulith/.test(text)) snapshot.spring.modulith = true;
      if (!unitDirs.has(dir) || !node) unitDirs.set(dir, { id: e.name, name, path: e.name.slice(0, -base.length).replace(/\/$/, ''), kind: node ? 'node' : 'java', app });
    }
    if (base !== 'package.json') configs.push({ path: e.name, unit: dir, text });
  }
  const unitOf = (file: string): Unit | undefined => {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const unit = unitDirs.get(dir);
      if (unit) return unit;
      if (path.dirname(dir) === dir) return;
    }
  };
  for (const c of configs) c.unit = unitOf(path.join(c.unit, 'x'))?.id ?? '';
  const unitNames = new Map<string, string>();
  for (const unit of unitDirs.values()) unitNames.set(unit.name.toLowerCase(), unit.id);
  for (const c of configs) {
    const name = applicationName(c.text);
    const unit = [...unitDirs.values()].find(u => u.id === c.unit);
    if (name && unit) { unit.name = name; unitNames.set(name.toLowerCase(), unit.id); }
  }
  for (const e of found.sources) {
    const j = parsed.get(e.file)?.java;
    const unit = j?.appLine && !isTest(e.name) ? unitOf(e.file) : undefined;
    if (unit) Object.assign(unit, { app: true, kind: 'spring', evidence: { path: e.name, line: j!.appLine, code: '@SpringBootApplication' } });
  }

  // 3. Java index: package and class names, and the base package of each unit.
  const classes = new Map<string, Entry>();
  const packages = new Map<string, Set<string>>();
  for (const e of found.sources) {
    const j = parsed.get(e.file)?.java;
    if (!j || !j.name) continue;
    const full = (j.pkg ? j.pkg + '.' : '') + j.name;
    classes.set(full, e);
    add(packages, unitOf(e.file)?.id ?? '', j.pkg);
  }
  const basePackage = new Map<string, string[]>();
  for (const e of found.sources) {
    const j = parsed.get(e.file)?.java;
    if (!j || isTest(e.name)) continue;
    const key = unitOf(e.file)?.id ?? '', parts = j.pkg.split('.'), current = basePackage.get(key);
    if (!current) basePackage.set(key, parts);
    else { let i = 0; while (i < current.length && current[i] === parts[i]) i++; current.length = i; }
  }
  const internalBases = [...basePackage.values()].map(b => b.slice(0, 3).join('.')).filter(b => b.includes('.'));
  const javaUnits = [...basePackage.keys()];

  // 4. One entry per source file, with its module and role.
  const info = new Map<string, FileInfo>();
  const tsUnitsCount = [...unitDirs.values()].length;
  for (const e of found.sources) {
    const p = parsed.get(e.file), j = p?.java, unit = unitOf(e.file);
    let module: string;
    if (e.file.endsWith('.java')) {
      const base = basePackage.get(unit?.id ?? '') ?? [];
      const rest = (j?.pkg ?? '').split('.').slice(base.length);
      const name = rest[0] === 'features' && rest[1] ? 'features/' + rest[1] : rest[0] || '(root)';
      module = (javaUnits.length > 1 && unit ? (unit.path || unit.name) + ':' : multi ? e.root.name + ':' : '') + name;
    } else {
      module = moduleOf(e.name);
    }
    const file: FileInfo = { path: e.name, module, lang: e.file.endsWith('.java') ? 'java' : 'ts', role: j ? roleOfJava(j, e.name) : roleOfTs(e.name, e.file), issues: [], lines: p?.lines ?? 0, test: isTest(e.name), usedBy: 0 };
    info.set(e.file, file);
    snapshot.files.push(file);
  }

  // 5. Dependencies.
  options.progress?.('Resolving dependencies', 0, 0);
  const zones: Zone[] = [];
  for (const e of found.eslint) { try { zones.push(...readZones(e.file)); } catch { /* unreadable config */ } }
  snapshot.rules = zones.length;
  const externals = new Set<string>(), fileGraph = new Map<string, Set<string>>(), packageGraph = new Map<string, Set<string>>();
  const usedBy = new Map<string, Set<string>>(), packageFile = new Map<string, string>();

  const tsOptions = new Map<string, ts.CompilerOptions>();
  const readOptions = (file: string): ts.CompilerOptions => {
    const json = ts.readConfigFile(file, ts.sys.readFile).config ?? {};
    const result = ts.parseJsonConfigFileContent(json, { ...ts.sys, readDirectory: () => [] }, path.dirname(file), undefined, file);
    if (result.options.paths) return result.options;
    for (const ref of result.projectReferences ?? []) {
      const target = ts.sys.directoryExists(ref.path) ? path.join(ref.path, 'tsconfig.json') : ref.path;
      if (ts.sys.fileExists(target) && target !== file) {
        const nested = readOptions(target);
        if (nested.paths) return nested;
      }
    }
    return result.options;
  };
  const optionsFor = (dir: string, top: string): ts.CompilerOptions => {
    let value = tsOptions.get(dir);
    if (value) return value;
    const file = ['tsconfig.json', 'jsconfig.json'].map(n => path.join(dir, n)).find(f => fs.existsSync(f));
    value = file ? readOptions(file) : dir === top || path.dirname(dir) === dir ? {} : optionsFor(path.dirname(dir), top);
    value = { ...value, allowJs: true };
    if (!value.moduleResolution) value.moduleResolution = ts.ModuleResolutionKind.Node10;
    tsOptions.set(dir, value);
    return value;
  };
  const resolutionCaches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();

  const link = (from: FileInfo, to: FileInfo, suspect: boolean, at: { line: number; code: string }) => {
    if (from.module === to.module) return;
    const key = from.module + '>' + to.module;
    snapshot.links[key] = (snapshot.links[key] ?? 0) + 1;
    const proof = { path: from.path, line: at.line, code: at.code };
    if (!snapshot.linkEvidence[key] || (suspect && !snapshot.suspectLinks.includes(key))) snapshot.linkEvidence[key] = proof;
    if (suspect && !snapshot.suspectLinks.includes(key)) snapshot.suspectLinks.push(key);
  };

  for (const e of found.sources) {
    const p = parsed.get(e.file), file = info.get(e.file)!;
    if (!p) continue;
    const j = p.java;
    if (j) {
      const targets = new Map<string, { line: number; code: string }>();
      const wildcards = [j.pkg];
      for (const imp of p.imports) {
        if (imp.spec.endsWith('.*')) { wildcards.push(imp.spec.slice(0, -2)); continue; }
        let full = imp.spec;
        while (!classes.has(full) && /\.[A-Z]\w*\.[A-Z]\w*$/.test(full)) full = full.slice(0, full.lastIndexOf('.'));
        if (classes.has(full)) targets.set(full, imp);
        else if (internalBases.some(b => imp.spec.startsWith(b + '.'))) snapshot.unresolved.push({ path: e.name, spec: imp.spec, line: imp.line });
        else if (!/^(java|javax|jakarta)\./.test(imp.spec)) externals.add(imp.spec.split('.').slice(0, 3).join('.'));
      }
      // Classes in the same package or behind a wildcard need no import line.
      for (const type of j.types) {
        if (type === j.name || p.imports.some(i => i.spec.endsWith('.' + type))) continue;
        for (const pkg of wildcards) {
          const full = (pkg ? pkg + '.' : '') + type;
          if (classes.has(full)) {
            const from = p.imports.find(i => i.spec === pkg + '.*');
            targets.set(full, from ?? { line: 1, code: 'same package' });
            break;
          }
        }
      }
      for (const [full, at] of targets) {
        const hit = classes.get(full)!;
        if (hit.file === e.file) continue;
        const target = info.get(hit.file)!;
        snapshot.imports++;
        add(usedBy, hit.file, e.file);
        if (file.test) continue;
        const tj = parsed.get(hit.file)!.java!;
        if (j.pkg !== tj.pkg) { add(packageGraph, j.pkg, tj.pkg); packageFile.set(j.pkg, e.name); }
        const bad = FORBIDDEN[file.role]?.includes(target.role);
        if (file.role === 'controller' && target.role === 'entity') snapshot.spring.controllerEntity++;
        link(file, target, !!bad, at);
        if (bad) {
          const used = p.imports.find(i => i.spec === full) ?? at;
          file.issues.push({ level: 'suspect', key: `${file.role} uses ${target.role} {0}`, args: [tj.name], line: used.line, code: used.code });
        }
      }
      if (!file.test) {
        snapshot.spring.fieldInjection += j.fieldInjection;
        const dependencies = j.injected.filter(t => [...targets.keys()].some(k => k.endsWith('.' + t) && ['service', 'repository', 'component', 'client'].includes(info.get(classes.get(k)!.file)!.role))
          || /(Repository|Service|Client)$/.test(t));
        if (dependencies.length > 5) snapshot.spring.manyDependencies.push({ path: e.name, count: dependencies.length });
        for (const ep of j.endpoints) if (file.role === 'controller') snapshot.endpoints.push({ ...ep, path: e.name, unit: unitOf(e.file)?.name ?? '' });
      }
    } else {
      const o = optionsFor(path.dirname(e.file), e.root.path);
      let resolution = resolutionCaches.get(o);
      if (!resolution) resolutionCaches.set(o, resolution = ts.createModuleResolutionCache(e.root.path, x => x, o));
      for (const imp of p.imports) {
        const spec = imp.spec;
        if (/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)(\?.*)?$/.test(spec)) continue;
        const hit = ts.resolveModuleName(spec, e.file, o, ts.sys, resolution).resolvedModule;
        if (!hit || hit.isExternalLibraryImport || hit.resolvedFileName.includes('/node_modules/')) {
          const local = spec.startsWith('.') || Object.keys(o.paths ?? {}).some(k => k !== '*' && spec.startsWith(k.replace('*', '')));
          if (!hit && local) snapshot.unresolved.push({ path: e.name, spec, line: imp.line });
          else if (!local) externals.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
          continue;
        }
        const resolved = path.resolve(hit.resolvedFileName);
        const target = info.get(resolved);
        if (!target) continue;
        snapshot.imports++;
        add(usedBy, resolved, e.file);
        if (file.test) continue;
        if (!imp.typeOnly) add(fileGraph, e.name, target.path);
        const zone = broken(zones, e.file, resolved);
        const why = judgeTs(file.module, target.module);
        link(file, target, !!zone || !!why, imp);
        if (zone) file.issues.push({ level: 'violation', key: why?.[0] ?? 'restricted import of {0}', args: [why?.[1] ?? target.path], line: imp.line, code: imp.code, rule: path.basename(zone.file) });
        else if (why) file.issues.push({ level: 'suspect', key: why[0], args: [why[1]], line: imp.line, code: imp.code });
      }
    }
  }
  for (const [file, set] of usedBy) info.get(file)!.usedBy = set.size;
  snapshot.externals = [...externals].sort();
  snapshot.cycles = [
    ...cycles(fileGraph).map((items): Cycle => ({ items, path: items[0], packages: false })),
    ...cycles(packageGraph).map((items): Cycle => ({ items, path: packageFile.get(items[0]) ?? '', packages: true })),
  ];

  // 6. Connections between units and to external systems.
  snapshot.units = [...unitDirs.values()].filter(u => u.app || u.kind !== 'node' || tsUnitsCount === 1);
  for (const c of configs) snapshot.connections.push(...fromConfig(c, unitNames));
  for (const e of found.sources) {
    const p = parsed.get(e.file);
    if (!p || isTest(e.name) || /\.(stories|config)\.|\/mocks?\//.test(e.name)) continue;
    const from = unitOf(e.file)?.id ?? '';
    const evidence = (l: { line: number; code: string }) => ({ path: e.name, line: l.line, code: l.code });
    for (const u of p.urls) {
      const m = u.value.match(/^(\w+):\/\/([\w.-]+)/);
      if (m && !DOCUMENTATION.test(m[2])) snapshot.connections.push(connectionTo(from, m[1], m[2], unitNames, evidence(u)));
    }
    for (const f of p.java?.feign ?? []) snapshot.connections.push(connectionTo(from, 'feign', f.value, unitNames, evidence(f)));
    for (const v of p.envs) snapshot.connections.push({ from, to: v.value, toUnit: false, type: 'environment variable', confidence: 'probable', evidence: evidence(v) });
  }
  const seen = new Set<string>();
  snapshot.connections = snapshot.connections.filter(c => {
    const key = c.from + '>' + c.to.toLowerCase();
    return !(c.toUnit && c.to === c.from) && !seen.has(key) && seen.add(key);
  });
  const javaModules = new Map<string, Set<string>>();
  for (const f of snapshot.files) if (f.lang === 'java' && !f.test && ['controller', 'service', 'repository'].includes(f.role)) add(javaModules, f.module, f.role);
  const featurePackages = [...javaModules.values()].filter(r => r.size >= 2).length >= 2;

  repositoryFacts(snapshot, roots, found.sources);

  // 7. How the applications opened together connect to each other.
  const links = workspaceLinks({
    units: [...unitDirs].map(([dir, u]) => ({ ...u, dir: path.resolve(dir) })),
    files: found.sources.map(e => ({ file: e.file, name: e.name, test: isTest(e.name), imports: parsed.get(e.file)?.imports ?? [] })),
    configs,
    roots: roots.map(r => ({ path: r.path, prefix: multi ? r.name + '/' : '' })),
  });
  snapshot.connections.push(...links.connections);
  // A library is not an application, but it belongs on the map once something uses it.
  const linked = new Set(links.connections.flatMap(c => [c.from, c.to]));
  snapshot.units.push(...[...unitDirs.values()].filter(u => linked.has(u.id) && !snapshot.units.includes(u)));
  snapshot.federation = links.federation;
  snapshot.versions = links.versions;
  // A remote whose repository is open is part of this workspace, not an external system.
  const opened = new Set(links.federation.map(f => f.name));
  snapshot.remotes = snapshot.remotes.filter(r => !opened.has(r.name));
  snapshot.architecture = classify(snapshot.units, snapshot.connections, featurePackages, snapshot.spring.modulith);

  // 8. Who can reach what.
  options.progress?.('Reading access rules', 0, 0);
  const next = new Set<string>();
  for (const c of found.configs) {
    if (path.basename(c.file) !== 'package.json') continue;
    try { const json = JSON.parse(fs.readFileSync(c.file, 'utf8')); if (json.dependencies?.next || json.devDependencies?.next) next.add(unitDirs.get(path.dirname(c.file))?.id ?? ''); } catch { /* invalid package.json */ }
  }
  const byName = new Map(found.sources.map(e => [e.file, e]));
  snapshot.access = buildAccess({
    sources: found.sources.flatMap(e => {
      const p = parsed.get(e.file), unit = unitOf(e.file);
      return p ? [{ name: e.name, file: e.file, unit: unit?.id ?? '', dir: unit ? path.join(e.root.path, multi ? unit.path.replace(new RegExp('^' + e.root.name.replace(/[^\w-]/g, '.') + '/?'), '') : unit.path) : e.root.path, test: isTest(e.name), parsed: p }] : [];
    }),
    resolve: (from, spec) => {
      const o = optionsFor(path.dirname(from), byName.get(from)!.root.path);
      const hit = ts.resolveModuleName(spec, from, o, ts.sys).resolvedModule;
      return hit && !hit.resolvedFileName.includes('/node_modules/') ? path.resolve(hit.resolvedFileName) : undefined;
    },
    configs, next, guards,
    specs: found.others.filter(n => /(openapi|swagger|api)[\w.-]*\.(ya?ml|json)$/i.test(n) && !n.includes('/test/')).map(n => {
      const root = multi ? roots.find(r => n.startsWith((r as Root).name + '/'))! : (roots as Root[])[0];
      const file = path.join(root.path, multi ? n.slice(root.name.length + 1) : n);
      return { unit: unitOf(file)?.id ?? '', path: n, file };
    }),
  });

  for (const e of found.docs) {
    let text = '';
    try { text = fs.readFileSync(e.file, 'utf8'); } catch { continue; }
    const summary = text.split('\n').map(l => l.trim()).find(l => l && !/^(#|<!--|---|!\[)/.test(l)) ?? '';
    snapshot.docs.push({ folder: e.name.slice(0, e.name.lastIndexOf('/')), path: e.name, summary: summary.slice(0, 200) });
  }
  return snapshot;
}

/** Proof found outside the import graph: module federation remotes, private package scopes and mentions in project docs. */
function repositoryFacts(snapshot: Snapshot, roots: Root[], sources: { file: string; name: string }[]) {
  const read = (file: string) => { try { return fs.statSync(file).size < 500_000 ? fs.readFileSync(file, 'utf8') : ''; } catch { return ''; } };
  for (const e of sources) {
    if (!/(webpack|vite|rsbuild|rspack|federation|remotes|craco)[\w.-]*\.(c|m)?[jt]s$/i.test(path.basename(e.file))) continue;
    const text = read(e.file);
    if (!text.includes('remotes')) continue;
    const tree = ts.createSourceFile(e.file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && node.name.getText(tree) === 'remotes' && ts.isObjectLiteralExpression(node.initializer)) {
        for (const p of node.initializer.properties) {
          const name = p.name?.getText(tree).replace(/["'`]/g, '');
          const line = tree.getLineAndCharacterOfPosition(p.getStart(tree)).line;
          if (name && !snapshot.remotes.some(r => r.name === name)) snapshot.remotes.push({ name, path: e.name, line: line + 1, code: text.split('\n')[line].trim().slice(0, 160) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  const modules = [...new Set(snapshot.files.map(f => f.module))];
  for (const root of roots) {
    const prefix = roots.length > 1 ? root.name + '/' : '';
    // Only the registry scope names are kept; .npmrc can hold tokens, which are never stored.
    for (const m of read(path.join(root.path, '.npmrc')).matchAll(/^\s*(@[\w.-]+):registry\s*=/gm)) if (!snapshot.scopes.includes(m[1])) snapshot.scopes.push(m[1]);
    for (const doc of ['CLAUDE.md', 'AGENTS.md', 'README.md']) {
      read(path.join(root.path, doc)).split('\n').forEach((row, i) => {
        for (const module of modules) {
          const name = module.split(/[:/]/).pop()!;
          if (snapshot.mentions[module] || name.length < 4 || !row.includes('|') && !row.includes('`')) continue;
          if (new RegExp('(^|[^\\w-])' + name.replace(/[^\w-]/g, '') + '([^\\w-]|$)').test(row)) snapshot.mentions[module] = { path: prefix + doc, line: i + 1, code: row.trim().slice(0, 160) };
        }
      });
    }
  }
}
