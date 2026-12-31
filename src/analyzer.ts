import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

export interface Issue { level: 'violation' | 'suspect'; text: string; line: number; code: string; }
export interface FileInfo { path: string; module: string; issues: Issue[]; }
export interface Doc { folder: string; path: string; summary: string; }
export interface Snapshot { docs: Doc[]; files: FileInfo[]; imports: number; unresolved: number; links: Record<string, number>; }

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
  const snapshot: Snapshot = { docs: [], files: [], imports: 0, unresolved: 0, links: {} };
  const caches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();

  for (const file of all) {
    const name = rel(file);
    const info: FileInfo = { path: name, module: moduleOf(name), issues: [] };
    snapshot.files.push(info);
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const options = optionsFor(path.dirname(file));
    let cache = caches.get(options);
    if (!cache) caches.set(options, cache = ts.createModuleResolutionCache(root, x => x, options));

    for (const imp of ts.preProcessFile(text, true, true).importedFiles) {
      const spec = imp.fileName;
      if (/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)(\?.*)?$/.test(spec)) continue;
      const hit = ts.resolveModuleName(spec, file, options, ts.sys, cache).resolvedModule;
      if (!hit || hit.isExternalLibraryImport || hit.resolvedFileName.includes('/node_modules/')) {
        const local = spec.startsWith('.') || Object.keys(options.paths ?? {}).some(k => k !== '*' && spec.startsWith(k.replace('*', '')));
        if (!hit && local) snapshot.unresolved++;
        continue;
      }
      const target = rel(hit.resolvedFileName);
      if (target.startsWith('..')) continue;
      snapshot.imports++;
      const to = moduleOf(target);
      if (to !== info.module) {
        const key = info.module + '>' + to;
        snapshot.links[key] = (snapshot.links[key] ?? 0) + 1;
      }
      const why = isTest(name) ? undefined : judge(info.module, to);
      if (why) {
        const line = text.slice(0, imp.pos).split('\n').length;
        info.issues.push({ level: 'suspect', text: why, line, code: text.split('\n')[line - 1].trim() });
      }
    }
  }
  for (const file of docFiles) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const summary = text.split('\n').map(l => l.trim()).find(l => l && !/^(#|<!--|---|!\[)/.test(l)) ?? '';
    snapshot.docs.push({ folder: rel(path.dirname(file)), path: rel(file), summary: summary.slice(0, 200) });
  }
  return snapshot;
}
