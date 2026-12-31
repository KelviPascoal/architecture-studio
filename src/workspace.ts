// Links between the applications opened together: module federation, internal libraries,
// addresses and ports written in the code, and docker compose. Every link keeps the line that proves it.
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { Connection, Evidence, Federation, Unit, Versions } from './types';

export interface WorkspaceInput {
  units: (Unit & { dir: string })[];
  files: { file: string; name: string; test: boolean; imports: { spec: string; line: number; code: string }[] }[];
  configs: { path: string; unit: string; text: string }[];
  roots: { path: string; prefix: string }[];
}

const read = (file: string) => { try { return fs.statSync(file).size < 500_000 ? fs.readFileSync(file, 'utf8') : ''; } catch { return ''; } };
const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|local\..*)$/;

export function workspaceLinks(input: WorkspaceInput) {
  const connections: Connection[] = [], federation: Federation[] = [], versions: Versions[] = [];
  const units = input.units;
  const unitOf = (file: string) => units.filter(u => file === u.dir || file.startsWith(u.dir + path.sep)).sort((a, b) => b.dir.length - a.dir.length)[0];
  const proof = (name: string, text: string, index: number): Evidence => {
    const line = text.slice(0, index).split('\n').length;
    return { path: name, line, code: text.split('\n')[line - 1].trim().slice(0, 160) };
  };
  const link = (from: Unit, to: Unit, type: string, evidence: Evidence, confidence: Connection['confidence'] = 'identified') => {
    if (from.id !== to.id && !connections.some(c => c.from === from.id && c.to === to.id && c.type === type))
      connections.push({ from: from.id, to: to.id, toUnit: true, type, confidence, evidence });
  };

  // ---- Names, packages and ports each application answers to.
  const aliases = new Map<string, Set<Unit>>(), ports = new Map<string, Set<Unit>>(), packages = new Map<string, Unit>();
  const index = (map: Map<string, Set<Unit>>, key: string, unit: Unit) => { if (key) (map.get(key.toLowerCase()) ?? map.set(key.toLowerCase(), new Set()).get(key.toLowerCase())!).add(unit); };
  const manifests = new Map<Unit, { text: string; json: any; name: string }>();
  for (const u of units) {
    const folder = path.basename(u.dir);
    for (const name of [u.name, folder, folder.replace(/^.*?[-.](?=[\w]+-service$)/, '')]) index(aliases, name, u);
    const text = read(path.join(u.dir, 'package.json'));
    if (text) try {
      const json = JSON.parse(text);
      const file = input.files.find(f => unitOf(f.file) === u);
      const prefix = file ? file.name.slice(0, file.name.length - path.relative(u.dir, file.file).length) : u.path ? u.path + '/' : '';
      manifests.set(u, { text, json, name: prefix + 'package.json' });
      if (json.name) { packages.set(json.name, u); index(aliases, json.name.replace(/^@[^/]+\//, ''), u); }
      const script = Object.values(json.scripts ?? {}).join(' ').match(/(?:--port[= ]|PORT=)(\d{2,5})/);
      if (script) index(ports, script[1], u);
    } catch { /* invalid package.json */ }
    for (const example of ['.env.example', '.env.sample', '.env.template']) {
      const port = read(path.join(u.dir, example)).match(/^PORT\s*=\s*(\d{2,5})/m)?.[1];
      if (port) index(ports, port, u);
    }
  }
  for (const c of input.configs) {
    const u = units.find(x => x.id === c.unit);
    if (!u || !/(application|bootstrap)[\w-]*\.(ya?ml|properties)$/.test(c.path)) continue;
    index(aliases, c.text.match(/spring\.application\.name\s*=\s*([\w-]+)/)?.[1] ?? c.text.match(/application:\s*\n\s+name:\s*["']?([\w-]+)/)?.[1] ?? '', u);
    const port = c.text.match(/server\.port\s*=\s*(\d+)/)?.[1] ?? c.text.match(/^server:\s*(?:\n\s+.*)*?\n\s+port:\s*(\d+)/m)?.[1];
    if (port) index(ports, port, u);
  }

  // ---- Module federation.
  const feds = new Map<string, Federation & { unit: string; u: Unit }>();
  const remoteUses: { from: Unit; key: string; evidence: Evidence }[] = [];
  for (const f of input.files) {
    if (!/(webpack|vite|rsbuild|rspack|federation|remotes|craco|module-federation)[\w.-]*\.(c|m)?[jt]s$/i.test(path.basename(f.file))) continue;
    const text = read(f.file), u = unitOf(f.file);
    if (!u) continue;
    const port = text.match(/\bport\s*:\s*(\d{2,5})/)?.[1]
      ?? text.match(new RegExp(`\\b(?:const|let)\\s+${text.match(/\bport\s*:\s*([A-Z_a-z]\w*)/)?.[1] ?? 'no_port'}\\s*=\\s*(\\d{2,5})`))?.[1];
    if (port) index(ports, port, u);
    if (!/federation|remotes|exposes/i.test(text)) continue;
    const tree = ts.createSourceFile(f.file, text, ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      if (ts.isObjectLiteralExpression(n)) {
        const get = (key: string) => n.properties.find(p => p.name?.getText(tree).replace(/["']/g, '') === key);
        const remotes = get('remotes'), exposes = get('exposes');
        if (remotes || exposes) {
          const named = get('name');
          const name = named && ts.isPropertyAssignment(named) && ts.isStringLiteralLike(named.initializer) ? named.initializer.text : '';
          const fed = feds.get(u.id) ?? feds.set(u.id, { unit: u.id, u, name: '', exposes: [], used: [] }).get(u.id)!;
          fed.name ||= name;
          if (exposes && ts.isPropertyAssignment(exposes) && ts.isObjectLiteralExpression(exposes.initializer))
            for (const p of exposes.initializer.properties) { const key = p.name?.getText(tree).replace(/["'`]/g, ''); if (key && !fed.exposes.includes(key)) fed.exposes.push(key); }
          if (remotes && ts.isPropertyAssignment(remotes) && ts.isObjectLiteralExpression(remotes.initializer))
            for (const p of remotes.initializer.properties) { const key = p.name?.getText(tree).replace(/["'`]/g, ''); if (key) remoteUses.push({ from: u, key, evidence: proof(f.name, text, p.getStart(tree)) }); }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(tree);
  }
  // exposes: getAllExposes lives in another file, written as './name': './src/...'.
  for (const f of input.files) {
    if (!/expose|federation/i.test(f.file)) continue;
    const fed = feds.get(unitOf(f.file)?.id ?? '');
    if (!fed) continue;
    for (const m of read(f.file).matchAll(/['"](\.\/[\w./-]+)['"]\s*:\s*['"](?:\.{1,2}\/|src\/)/g)) if (!fed.exposes.includes(m[1])) fed.exposes.push(m[1]);
  }
  const provider = (key: string) => [...feds.values()].find(f => f.name === key)?.u ?? one(aliases.get(key.toLowerCase())) ?? one(aliases.get(key.toLowerCase().replace(/^(mf|mfe|remote)[-_]/, '')))
    ?? one(new Set(units.filter(u => u.kind === 'node' && new RegExp(`(^|[-._])${key.replace(/^(mf|mfe|remote)[-_]/i, '').replace(/[^\w-]/g, '')}([-._]|$)`, 'i').test(path.basename(u.dir)))));
  for (const r of remoteUses) {
    const to = provider(r.key);
    if (to) link(r.from, to, 'module federation', r.evidence);
  }
  // import('mf-client/vacancies') tells which exposed module is really used.
  for (const f of input.files) {
    const from = unitOf(f.file);
    if (!from || f.test) continue;
    for (const i of f.imports) {
      const slash = i.spec.indexOf('/');
      const fed = slash > 0 ? [...feds.values()].find(x => x.name === i.spec.slice(0, slash) && x.u !== from) : undefined;
      if (!fed) continue;
      link(from, fed.u, 'module federation', { path: f.name, line: i.line, code: i.code });
      const key = './' + i.spec.slice(slash + 1);
      const use = fed.used.find(x => x.key === key && x.by === from.name);
      if (!use) fed.used.push({ key, by: from.name, path: f.name, line: i.line });
    }
  }
  // Remotes loaded at runtime name the module as data: load('mf-client', 'vacancies') or { remote: 'mf-client', expose: 'vacancies' }.
  for (const f of input.files) {
    const from = unitOf(f.file);
    if (!from || f.test) continue;
    const text = read(f.file);
    for (const fed of feds.values()) {
      if (!fed.name || fed.u === from || !text.includes(fed.name)) continue;
      const name = fed.name.replace(/[^\w-]/g, '');
      for (const m of text.matchAll(new RegExp(`['"]${name}['"]\\s*,\\s*(?:\\w+\\s*:\\s*)?['"](?:\\./)?([\\w/-]+)['"]`, 'g'))) {
        const key = './' + m[1];
        if (!fed.exposes.includes(key)) continue;
        const at = proof(f.name, text, m.index!);
        link(from, fed.u, 'module federation', at);
        if (!fed.used.some(x => x.key === key && x.by === from.name)) fed.used.push({ key, by: from.name, path: at.path, line: at.line });
      }
    }
  }
  for (const { u, ...f } of feds.values()) federation.push(f);

  // ---- Internal libraries: declared in a build file, imported in the code, or both.
  const internal = new Map<string, Versions['uses']>();
  const declared: { from: Unit; to: Unit; evidence: Evidence }[] = [], imported: { from: Unit; to: Unit; evidence: Evidence }[] = [];
  const declare = (u: Unit, name: string, version: string, target: Unit | undefined, evidence: Evidence) => {
    if (target) declared.push({ from: u, to: target, evidence });
    (internal.get(name) ?? internal.set(name, []).get(name)!).push({ unit: u.name, version, path: evidence.path, line: evidence.line });
  };
  const scopes = new Set([...packages.keys()].filter(n => n.startsWith('@')).map(n => n.split('/')[0]));
  for (const [u, m] of manifests) {
    for (const [name, version] of Object.entries<string>({ ...m.json.dependencies, ...m.json.devDependencies, ...m.json.peerDependencies })) {
      const target = packages.get(name);
      if (!target && !scopes.has(name.split('/')[0])) continue;
      declare(u, name, String(version), target, proof(m.name, m.text, Math.max(0, m.text.indexOf(`"${name}"`))));
    }
  }

  // Maven and Gradle: a dependency on the coordinates another opened project publishes.
  const builds = input.configs.flatMap(c => {
    const u = units.find(x => x.id === c.unit);
    return u && /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/.test(c.path) ? [{ ...c, u }] : [];
  });
  // Comments and sections that do not describe the project itself are blanked, keeping line numbers.
  const blank = (text: string, pattern: RegExp) => text.replace(pattern, part => part.replace(/[^\n]/g, ' '));
  const tag = (text: string, name: string) => text.match(new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`))?.[1] ?? '';
  const coordinates = new Map<string, Unit>(), projects = new Map<string, Unit>();
  for (const b of builds) {
    if (b.path.endsWith('pom.xml')) {
      const own = blank(b.text, /<!--[\s\S]*?-->|<(parent|dependencyManagement|dependencies|build|profiles)>[\s\S]*?<\/\1>/g);
      const group = tag(own, 'groupId') || tag(b.text.match(/<parent>[\s\S]*?<\/parent>/)?.[0] ?? '', 'groupId');
      if (tag(own, 'artifactId')) coordinates.set(group + ':' + tag(own, 'artifactId'), b.u);
    } else {
      const settings = read(path.join(b.u.dir, 'settings.gradle')) || read(path.join(b.u.dir, 'settings.gradle.kts'));
      const artifact = settings.match(/rootProject\.name\s*=\s*['"]([\w.-]+)/)?.[1] ?? path.basename(b.u.dir);
      coordinates.set((b.text.match(/^\s*group\s*=?\s*['"]([\w.-]+)/m)?.[1] ?? '') + ':' + artifact, b.u);
      projects.set(path.basename(b.u.dir), b.u);
    }
  }
  const groups = new Set([...coordinates.keys()].map(k => k.split(':')[0]).filter(Boolean));
  for (const b of builds) {
    if (b.path.endsWith('pom.xml')) {
      const text = blank(b.text, /<!--[\s\S]*?-->|<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g);
      for (const m of text.matchAll(/<dependency>[\s\S]*?<\/dependency>/g)) {
        const group = tag(m[0], 'groupId').replace('${project.groupId}', () => [...coordinates].find(([, u]) => u === b.u)?.[0].split(':')[0] ?? '');
        const key = group + ':' + tag(m[0], 'artifactId'), target = coordinates.get(key);
        if (target || groups.has(group)) declare(b.u, key, tag(m[0], 'version') || '*', target, proof(b.path, b.text, m.index! + Math.max(0, m[0].indexOf('<artifactId>'))));
      }
    } else {
      const text = blank(b.text, /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm);
      for (const m of text.matchAll(/['"]([\w.-]+):([\w.-]+)(?::([^'"]+))?['"]/g)) {
        const key = m[1] + ':' + m[2], target = coordinates.get(key);
        if (target || groups.has(m[1])) declare(b.u, key, m[3] ?? '*', target, proof(b.path, b.text, m.index!));
      }
      for (const m of text.matchAll(/\bproject\s*\(\s*(?:path\s*[:=]\s*)?['"]:([\w.:-]+)['"]/g)) {
        const target = projects.get(m[1].split(':').pop()!);
        if (target) declared.push({ from: b.u, to: target, evidence: proof(b.path, b.text, m.index!) });
      }
    }
  }

  // Imports: by package name, by a relative path into another project, or by a Java class only that project has.
  const classes = new Map<string, Set<Unit>>();
  const java: { file: string; u: Unit; pkg: string }[] = [];
  for (const f of input.files) {
    const u = unitOf(f.file);
    if (!u || !f.file.endsWith('.java')) continue;
    const pkg = read(f.file).match(/^\s*package\s+([\w.]+)/m)?.[1] ?? '';
    java.push({ file: f.file, u, pkg });
    if (!f.test) for (const key of [pkg + '.' + path.basename(f.file, '.java'), pkg + '.*']) index(classes, key, u);
  }
  const own = new Map(java.map(j => [j.file, j]));
  for (const f of input.files) {
    const from = unitOf(f.file);
    if (!from || f.test) continue;
    for (const i of f.imports) {
      let to: Unit | undefined;
      if (f.file.endsWith('.java')) {
        const names = [i.spec, i.spec.replace(/\.[^.]+$/, '')].map(n => n.toLowerCase());
        const owners = names.map(n => classes.get(n)).find(Boolean);
        if (own.has(f.file) && owners && !owners.has(from)) to = one(owners);
      } else if (i.spec.startsWith('.')) {
        const target = unitOf(path.resolve(path.dirname(f.file), i.spec));
        if (target && !from.dir.startsWith(target.dir + path.sep)) to = target;
      } else {
        const parts = i.spec.split('/');
        to = packages.get(i.spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
      }
      if (to && to !== from) imported.push({ from, to, evidence: { path: f.name, line: i.line, code: i.code } });
    }
  }
  for (const x of imported) link(x.from, x.to, 'library import', x.evidence);
  for (const x of declared) if (!imported.some(i => i.from === x.from && i.to === x.to)) link(x.from, x.to, 'shared library', x.evidence);
  for (const [name, uses] of internal) {
    const distinct = new Set(uses.filter(x => !/^(workspace:|file:|link:|\*|\$)/.test(x.version)).map(x => x.version.replace(/^[\^~]/, '')));
    if (uses.length > 1) versions.push({ name, uses, differs: distinct.size > 1 });
  }
  versions.sort((a, b) => Number(b.differs) - Number(a.differs) || a.name.localeCompare(b.name));

  // ---- Addresses written in code and configuration.
  const address = (from: Unit, name: string, text: string) => {
    if (!/:\/\/|host\s*:|proxy/i.test(text)) return;
    for (const m of text.matchAll(/(?:\b(https?|lb|tcp|amqp|grpc|nats|redis):\/\/([\w.-]+)(?::(\d{2,5}))?)|\bhost\s*:\s*['"]([\w.-]+)['"]/g)) {
      const before = text.slice(text.lastIndexOf('\n', m.index!) + 1, m.index!);
      if (/^\s*(\/\/|\*|#)/.test(before)) continue;
      const host = (m[2] ?? m[4]).toLowerCase(), port = m[3];
      const to = LOCAL.test(host) ? one(ports.get(port ?? '')) : one(aliases.get(host));
      if (to) link(from, to, /proxy|target/i.test(before) ? 'proxy' : 'HTTP', proof(name, text, m.index!), LOCAL.test(host) ? 'probable' : 'identified');
    }
  };
  for (const f of input.files) {
    const u = unitOf(f.file);
    if (u && !f.test && !/\.stories\.|\/mocks?\//.test(f.name)) address(u, f.name, read(f.file));
  }
  for (const u of units) for (const example of ['.env.example', '.env.sample', '.env.template']) address(u, (u.path ? u.path + '/' : '') + example, read(path.join(u.dir, example)));

  // ---- docker compose: who depends on whom, and addresses passed by environment.
  for (const root of input.roots) {
    let folders = [root.path];
    try { folders = folders.concat(fs.readdirSync(root.path, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map(e => path.join(root.path, e.name))); } catch { /* unreadable */ }
    for (const folder of folders) for (const file of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
      const text = read(path.join(folder, file));
      if (!text) continue;
      const name = root.prefix + path.relative(root.path, path.join(folder, file)).split(path.sep).join('/');
      const services = new Map<string, { unit?: Unit; needs: { name: string; at: number }[]; from: number; to: number }>();
      let inside = false, current = '', depends = -1, at = 0;
      for (const row of text.split('\n')) {
        const offset = at; at += row.length + 1;
        if (/^services\s*:/.test(row)) { inside = true; continue; }
        if (!inside || /^\s*(#|$)/.test(row)) continue;
        if (/^\S/.test(row)) { inside = false; continue; }
        const head = row.match(/^ {2}([\w.-]+)\s*:\s*$/);
        if (head) { current = head[1]; services.set(current, { unit: one(aliases.get(current.toLowerCase())), needs: [], from: offset, to: at }); depends = -1; continue; }
        const s = services.get(current);
        if (!s) continue;
        s.to = at;
        const build = row.match(/^\s*(?:build|context)\s*:\s*["']?(\.[^"'\s]*)/);
        if (build) s.unit = units.find(u => u.dir === path.resolve(folder, build[1])) ?? s.unit;
        const indent = row.length - row.trimStart().length;
        if (/^\s*(depends_on|links)\s*:/.test(row)) { depends = indent; continue; }
        if (depends >= 0 && indent <= depends) depends = -1;
        const item = depends >= 0 && indent <= depends + 2 ? row.match(/^\s*(?:-\s*)?["']?([\w.-]+)["']?\s*:?\s*$/) : null;
        if (item) s.needs.push({ name: item[1], at: offset });
      }
      for (const [key, s] of services) if (s.unit) index(aliases, key, s.unit);
      for (const s of services.values()) {
        if (!s.unit) continue;
        for (const need of s.needs) { const to = services.get(need.name)?.unit; if (to) link(s.unit, to, 'docker compose', proof(name, text, need.at)); }
        for (const m of text.slice(s.from, s.to).matchAll(/:\/\/([\w.-]+)/g)) { const to = services.get(m[1])?.unit; if (to) link(s.unit, to, 'HTTP', proof(name, text, s.from + m.index!)); }
      }
    }
  }
  return { connections, federation, versions };
}

function one<T>(set: Set<T> | undefined): T | undefined { return set?.size === 1 ? [...set][0] : undefined; }
