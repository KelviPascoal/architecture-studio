import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

export interface Issue { level: 'violation' | 'suspect'; text: string; line: number; code: string; }
export interface FileInfo { path: string; module: string; issues: Issue[]; lines: number; test: boolean; usedBy: number; }
export interface Unresolved { path: string; spec: string; line: number; }
export interface Doc { folder: string; path: string; summary: string; }
export interface Snapshot { docs: Doc[]; files: FileInfo[]; imports: number; unresolved: Unresolved[]; links: Record<string, number>; suspectLinks: string[]; externals: string[]; cycles: string[][]; }

const IGNORED = new Set(['node_modules', 'target', 'build', 'dist', '.git', 'coverage', 'out']);
const SOURCE = /\.(tsx?|jsx?|mts|cts)$/;

function walk(dir: string, out: string[], docs: string[]) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!IGNORED.has(e.name)) walk(path.join(dir, e.name), out, docs); }
    else if (e.isFile() && e.name === path.basename(dir) + '.md') docs.push(path.join(dir, e.name));
    else if (e.isFile() && SOURCE.test(e.name) && !e.name.endsWith('.d.ts')) out.push(path.join(dir, e.name));
  }
}

/** Modules are relative to the nearest "src" folder, so each package of a monorepo keeps its own. */
export function moduleOf(rel: string): string {
  const p = rel.split('/');
  const src = p.lastIndexOf('src');
  const app = src > 0 ? p.slice(0, src).join('/') + ':' : '';
  const rest = p.slice(src + 1);
  const name = rest[0] === 'features' && rest.length > 2 ? 'features/' + rest[1] : rest.length > 1 ? rest[0] : '(root)';
  return app + name;
}

const split = (m: string) => { const i = m.indexOf(':'); return [m.slice(0, i + 1), m.slice(i + 1)]; };

const isTest = (f: string) => /(\.(test|spec)\.|\/__tests__\/|\/testing\/)/.test('/' + f);
const layer = (m: string) => m.startsWith('features/') ? 'feature'
  : ['app', 'pages'].includes(m) ? 'app'
  : ['shared', 'components', 'hooks', 'lib', 'utils', 'types', 'helpers'].includes(m) ? 'shared' : 'other';

/** These are conventions, not rules declared by the project, so they are reported as "suspect". */
function judge(source: string, target: string): string | undefined {
  const [appA, from] = split(source), [appB, to] = split(target);
  if (appA !== appB || from === to) return;
  const a = layer(from), b = layer(to);
  if (a === 'feature' && b === 'feature') return 'imports from ' + to.slice(9);
  if (a === 'feature' && b === 'app') return 'feature imports from ' + to;
  if (a === 'shared' && (b === 'feature' || b === 'app')) return 'shared imports from ' + to.replace('features/', '');
  return;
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

export function analyze(root: string): Snapshot {
  const all: string[] = [];
  const docFiles: string[] = [];
  walk(root, all, docFiles);
  const configs = new Map<string, ts.CompilerOptions>();

  const readOptions = (file: string): ts.CompilerOptions => {
    const json = ts.readConfigFile(file, ts.sys.readFile).config ?? {};
    const parsed = ts.parseJsonConfigFileContent(json, { ...ts.sys, readDirectory: () => [] }, path.dirname(file), undefined, file);
    if (parsed.options.paths) return parsed.options;
    for (const ref of parsed.projectReferences ?? []) {
      const target = ts.sys.directoryExists(ref.path) ? path.join(ref.path, 'tsconfig.json') : ref.path;
      if (ts.sys.fileExists(target) && target !== file) {
        const options = readOptions(target);
        if (options.paths) return options;
      }
    }
    return parsed.options;
  };

  const optionsFor = (dir: string): ts.CompilerOptions => {
    let found = configs.get(dir);
    if (found) return found;
    const file = ['tsconfig.json', 'jsconfig.json'].map(n => path.join(dir, n)).find(f => fs.existsSync(f));
    found = file ? readOptions(file)
      : dir === root || path.dirname(dir) === dir ? {} : optionsFor(path.dirname(dir));
    found = { ...found, allowJs: true };
    if (!found.moduleResolution) found.moduleResolution = ts.ModuleResolutionKind.Node10;
    configs.set(dir, found);
    return found;
  };

  const rel = (f: string) => path.relative(root, f).split(path.sep).join('/');
  const snapshot: Snapshot = { docs: [], files: [], imports: 0, unresolved: [], links: {}, suspectLinks: [], externals: [], cycles: [] };
  const externals = new Set<string>();
  const graph = new Map<string, Set<string>>();
  const usedBy = new Map<string, Set<string>>();
  const caches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();

  for (const file of all) {
    const name = rel(file);
    const info: FileInfo = { path: name, module: moduleOf(name), issues: [], lines: 0, test: isTest(name), usedBy: 0 };
    snapshot.files.push(info);
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    info.lines = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
    const options = optionsFor(path.dirname(file));
    let cache = caches.get(options);
    if (!cache) caches.set(options, cache = ts.createModuleResolutionCache(root, x => x, options));

    for (const imp of ts.preProcessFile(text, true, true).importedFiles) {
      const spec = imp.fileName;
      if (/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)(\?.*)?$/.test(spec)) continue;
      const hit = ts.resolveModuleName(spec, file, options, ts.sys, cache).resolvedModule;
      if (!hit || hit.isExternalLibraryImport || hit.resolvedFileName.includes('/node_modules/')) {
        const local = spec.startsWith('.') || Object.keys(options.paths ?? {}).some(k => k !== '*' && spec.startsWith(k.replace('*', '')));
        const line = text.slice(0, imp.pos).split('\n').length;
        if (!hit && local) snapshot.unresolved.push({ path: name, spec, line });
        else if (!local) externals.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
        continue;
      }
      const target = rel(hit.resolvedFileName);
      if (target.startsWith('..')) continue;
      snapshot.imports++;
      const to = moduleOf(target);
      if (!usedBy.has(target)) usedBy.set(target, new Set());
      usedBy.get(target)!.add(name);
      if (info.test) continue;
      // Type-only imports disappear at build time, so they cannot form a runtime cycle.
      const before = text.slice(0, imp.pos);
      const statement = before.slice(Math.max(before.lastIndexOf('import'), before.lastIndexOf('export')));
      if (!/^(import|export)\s+type\s/.test(statement)) {
        if (!graph.has(name)) graph.set(name, new Set());
        graph.get(name)!.add(target);
      }
      const why = judge(info.module, to);
      if (to !== info.module) {
        const key = info.module + '>' + to;
        snapshot.links[key] = (snapshot.links[key] ?? 0) + 1;
        if (why && !snapshot.suspectLinks.includes(key)) snapshot.suspectLinks.push(key);
      }
      if (why) {
        const line = text.slice(0, imp.pos).split('\n').length;
        info.issues.push({ level: 'suspect', text: why, line, code: text.split('\n')[line - 1].trim() });
      }
    }
  }
  for (const info of snapshot.files) info.usedBy = usedBy.get(info.path)?.size ?? 0;
  snapshot.externals = [...externals].sort();
  snapshot.cycles = cycles(graph);
  for (const file of docFiles) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const summary = text.split('\n').map(l => l.trim()).find(l => l && !/^(#|<!--|---|!\[)/.test(l)) ?? '';
    snapshot.docs.push({ folder: rel(path.dirname(file)), path: rel(file), summary: summary.slice(0, 200) });
  }
  return snapshot;
}
