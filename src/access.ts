// Combines the facts of every file into pages, endpoints, HTTP calls and permissions.
// Rule of thumb: what cannot be proven is "unknown"; it is never reported as public.
import * as fs from 'fs';
import * as path from 'path';
import { splitArgs } from './javaaccess';
import { DECLARES } from './tsaccess';
import { buildNode } from './nodeaccess';
import { documentApis } from './docs';
import { buildEntities } from './entities';
import type { NodeAccess, Doc, DocParam, Field, Action, Access, Call, Channel, Shared, Gate, Guard, JavaType, Level, Note, Parsed, Permission, Proof, Route, TsAccess } from './types';

export interface Source { name: string; file: string; unit: string; dir: string; test: boolean; parsed: Parsed; }
export interface Input {
  sources: Source[]; resolve: (from: string, spec: string) => string | undefined;
  configs: { unit: string; path: string; text: string }[]; specs: { unit: string; path: string; file: string }[];
  next: Set<string>; guards: string[];
}

type Kind = Permission['kind'];
interface Perm { name: string; kind: Kind; }
interface Verdict { access: Level; perms: Perm[]; custom?: boolean; }

const RANK: Record<Level, number> = { unknown: 0, public: 1, authenticated: 2, restricted: 3, denied: 4 };
const unique = <T>(list: T[]) => [...new Set(list)];
const clean = (name: string): Perm => /^ROLE_/.test(name) ? { name: name.slice(5), kind: 'role' } : /^SCOPE_/.test(name) ? { name: name.slice(6), kind: 'scope' } : { name, kind: 'authority' };
const joinPath = (a: string, b: string) => ('/' + a + '/' + b).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
const KEY = /(role|permission|authorit|scope)s?(name|constant)?s?$/i;

export function buildAccess(input: Input): Access {
  const access: Access = { entities: [], shared: [], channels: [], pages: [], endpoints: [], calls: [], permissions: [], notes: [] };
  const found = new Map<string, Permission>();
  const use = (p: Perm, side: 'front' | 'back', proof: Proof, declared = false) => {
    if (!p.name || p.name.length > 80) return;
    const key = p.name.toLowerCase();
    let entry = found.get(key);
    if (!entry) found.set(key, entry = { name: p.name, kind: p.kind, front: 0, back: 0, uses: [] });
    // The way a name is checked says more about it than the way it is declared.
    if (!declared && entry.uses.every(u => u.label === 'declared')) entry.kind = p.kind;
    if (entry.uses.some(u => u.path === proof.path && u.line === proof.line)) return;
    entry.uses.push({ ...proof, side });
    if (!declared) entry[side]++;
  };
  const live = input.sources.filter(s => !s.test);
  const javaDocs = new Map<Route, Doc>();
  java(input, live, access, use, javaDocs);
  front(input, live, access, use);
  const node = live.flatMap(s => s.parsed.node ? [{ file: s.file, name: s.name, unit: s.unit, dir: path.basename(s.dir), facts: s.parsed.node }] : []);
  buildNode(node, input.resolve, input.guards, access, (name, proof) => { const p = clean(name); use({ name: p.name, kind: p.kind === 'scope' || /scope/i.test(proof.label) ? 'scope' : /permission|polic|abilit/i.test(proof.label) || name.includes(':') ? 'permission' : 'role' }, 'back', proof); });
  // A route registration such as apiRouter.get('/x') is not a call to another service.
  const registered = new Set(node.flatMap(f => f.facts.routes.map(r => f.name + ':' + r.line)));
  access.calls = access.calls.filter(c => !registered.has(c.path + ':' + c.line));
  objects(live, access, node);
  match(access);
  for (const e of access.endpoints) e.area = areaOf(e.path);
  documentApis(access, input, javaDocs);
  access.entities = buildEntities(access, input);
  access.permissions = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const list of [access.pages, access.endpoints]) list.sort((a, b) => a.route.localeCompare(b.route) || a.verb.localeCompare(b.verb));
  access.calls.sort((a, b) => a.url.localeCompare(b.url));
  return access;
}

/** canCreateCompanyUser reads as "Create company user". */
const words = (name: string) => {
  const text = name.replace(/^(can|has|is|should|show|allow(ed)?(To)?)(?=[A-Z_])/, '').replace(/(Permission|Access|Allowed)s?$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const LAYER = /^(src|main|java|kotlin|app|apps|packages|api|apis|service|services|controller|controllers|route|routes|router|routers|web|rest|http|resource|resources|handler|handlers|endpoint|endpoints|presentation|infrastructure|adapter|adapters|in|out)$/i;
/** Where a call or an endpoint belongs: its feature or module, shared code, or its own folder or file. */
export function areaOf(file: string): string {
  const parts = file.split('/');
  const name = parts.pop()!.replace(/\.\w+$/, '');
  // Whichever comes first decides: shared/features/chat is shared, features/kanban/shared is the feature.
  const at = parts.findIndex(p => /^(features?|modules?|domains?|shared|common|core|lib|libs)$/i.test(p));
  if (at >= 0) {
    const inner = parts.slice(at + 1).filter(p => !LAYER.test(p) && !/^(features?|modules?|domains?)$/i.test(p))[0];
    if (/^(features?|modules?|domains?)$/i.test(parts[at])) { if (inner) return 'feature:' + inner; }
    else return 'shared:' + (inner ?? '');
  }
  // A controller or route file names the resource: UserController.java, orders.routes.ts.
  const resource = name.replace(/V\d+$/, '').replace(/(Rest)?(Controller|Resource|Api|Router|Routes|Handler)$/, '').replace(/[.-](controller|routes?|router|handler|api)$/i, '');
  if (resource && resource !== name && !/^(index|main)$/i.test(resource)) return 'module:' + resource;
  const folder = [...parts].reverse().find(p => !LAYER.test(p) && !/^v\d+$/i.test(p));
  return 'module:' + (folder ?? resource);
}

type Use = (p: Perm, side: 'front' | 'back', proof: Proof, declared?: boolean) => void;

// ---------------------------------------------------------------- Java

interface Declared { type: JavaType; source: Source; }

function java(input: Input, live: Source[], access: Access, use: Use, docs: Map<Route, Doc>) {
  const types = new Map<string, Declared>();
  const files = live.filter(s => s.parsed.java?.access);
  for (const source of files) for (const type of source.parsed.java!.access.types) types.set(type.name, { type, source });
  if (!files.length) return;

  const beans = new Map<string, string>();
  for (const { type } of types.values()) {
    const named = type.annotations.find(a => a.name === 'Component' || a.name === 'Service')?.args.match(/"(\w+)"/)?.[1];
    beans.set(named ?? type.name.charAt(0).toLowerCase() + type.name.slice(1), type.name);
  }
  /** Text of a Java expression such as "a", Roles.ADMIN, BASE + "/x" or @roles.ADMIN. */
  const value = (expr: string, owner?: JavaType, depth = 0): string | undefined => {
    expr = expr.trim();
    if (depth > 6 || !expr) return;
    const parts = expr.split(/\+(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (parts.length > 1) {
      const all = parts.map(p => value(p, owner, depth + 1));
      return all.every(x => x !== undefined) ? all.join('') : undefined;
    }
    let m = expr.match(/^"(.*)"$|^'(.*)'$/);
    if (m) return m[1] ?? m[2];
    m = expr.match(/^@(\w+)\.(\w+)$/);
    const segments = m ? [beans.get(m[1]) ?? m[1], m[2]] : expr.replace(/^T\(([\w.]+)\)/, '$1').replace(/\.(name\(\)|getValue\(\)|value)$/, '').split('.');
    const field = segments.pop()!;
    let holder = segments.length ? types.get(segments[segments.length - 1])?.type : owner;
    if (!segments.length && owner && !(field in owner.constants)) {
      const from = types.get(owner.name)?.source.parsed.java!.access.imports[field];
      if (from?.includes('.')) holder = types.get(from.split('.')[0])?.type;
    }
    if (!holder) return;
    if (field in holder.constants) return value(holder.constants[field], holder, depth + 1);
    const item = holder.enums.find(e => e.name === field);
    return item ? item.value ?? item.name : undefined;
  };

  /** A Spring security expression or verdict method. */
  const expression = (text: string, owner?: JavaType): Verdict => {
    const perms: Perm[] = [];
    let custom = false;
    for (const m of text.matchAll(/\b(hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|hasPermission)\s*\(((?:[^()]|\([^()]*\))*)\)/g)) {
      const args = splitArgs(m[2]);
      for (const arg of m[1] === 'hasPermission' ? args.slice(-1) : args) {
        const name = value(arg, owner) ?? arg.replace(/^.*\./, '').replace(/['"]/g, '');
        const p = clean(name);
        perms.push(m[1].includes('Role') ? { name: p.name, kind: 'role' } : m[1] === 'hasPermission' ? { name: p.name, kind: 'permission' } : p);
      }
    }
    if (/@\w+\.\w+\s*\(/.test(text)) custom = true;
    const verdict: Level = perms.length ? 'restricted' : /\bdenyAll\b/.test(text) ? 'denied' : /\bpermitAll\b/.test(text) ? 'public'
      : /\b(isAuthenticated|isFullyAuthenticated|authenticated|fullyAuthenticated)\b/.test(text) ? 'authenticated' : 'unknown';
    return { access: verdict, perms, custom };
  };

  const meta = new Map<string, Note[]>();
  for (const { type } of types.values()) if (type.kind === 'annotation') meta.set(type.name, type.annotations);
  const declaredBy = (note: Note, owner: JavaType, depth = 0): Verdict | undefined => {
    if (note.name === 'PreAuthorize') {
      const text = splitArgs(note.args)[0]?.replace(/^value\s*=\s*/, '') ?? '';
      return expression(value(text, owner) ?? text.replace(/^"|"$/g, ''), owner);
    }
    if (note.name === 'Secured' || note.name === 'RolesAllowed') {
      const perms = splitArgs(note.args.replace(/^value\s*=\s*/, '').replace(/^\{|\}$/g, '')).map(a => {
        const p = clean(value(a, owner) ?? a.replace(/^.*\./, ''));
        return note.name === 'RolesAllowed' ? { name: p.name, kind: 'role' as Kind } : p;
      });
      return { access: 'restricted', perms };
    }
    if (note.name === 'PermitAll') return { access: 'public', perms: [] };
    if (note.name === 'DenyAll') return { access: 'denied', perms: [] };
    if (note.name === 'Authenticated') return { access: 'authenticated', perms: [] };
    if (depth < 2) for (const inner of meta.get(note.name) ?? []) { const v = declaredBy(inner, owner, depth + 1); if (v) return v; }
  };

  // Configuration values, to tell whether a conditional security setup is active today.
  const properties = new Map<string, string>();
  for (const c of input.configs) {
    if (!/(application|bootstrap)\.(ya?ml|properties)$/.test(c.path) || c.path.includes('src/test/')) continue;
    const stack: [number, string][] = [];
    for (const row of c.text.split('\n')) {
      if (/^\s*(#|$)/.test(row)) continue;
      if (c.path.endsWith('.properties')) { const m = row.match(/^\s*([\w.\-]+)\s*[=:]\s*(.*)$/); if (m) properties.set(c.unit + '|' + m[1], m[2].trim()); continue; }
      const m = row.match(/^(\s*)([\w.\-]+):\s*(.*)$/);
      if (!m) continue;
      while (stack.length && stack[stack.length - 1][0] >= m[1].length) stack.pop();
      const key = [...stack.map(s => s[1]), m[2]].join('.');
      if (m[3]) properties.set(c.unit + '|' + key, m[3].replace(/^["']|["']$/g, '').trim()); else stack.push([m[1].length, m[2]]);
    }
  }

  // HTTP calls written by hand in Java.
  for (const source of files) for (const c of source.parsed.java!.access.calls) {
    const owner = source.parsed.java!.access.types[0];
    const pieces = c.url.split(/\s*\+\s*/).map(p => value(p, owner) ?? (p.startsWith('"') ? '' : '{' + p.split('.').pop()!.replace(/\W/g, '') + '}'));
    const url = pieces.join('').replace(/^\{[^}]*\}(?=\/|[a-z])/i, '');
    if (!/^(\w+:\/\/|\/)|^[\w-]+\//.test(url)) continue;
    const host = url.match(/^\w+:\/\/([\w.-]+)/)?.[1];
    access.calls.push({ verb: c.verb, url: joinPath('', url.replace(/^\w+:\/\/[^/]*/, '').replace(/[?#].*$/, '')), path: source.name, line: c.line, access: 'unknown', perms: [], host });
  }
  // Topic names may come from configuration; resolve them while the properties are at hand.
  for (const source of files) for (const m of source.parsed.java!.access.messages) {
    const key = m.channel.match(/^"\$\{([^}:]+)/)?.[1];
    m.channel = (key && properties.get(source.unit + '|' + key)) || value(m.channel, source.parsed.java!.access.types[0]) || m.channel;
  }

  // URL rules of each unit, in the order Spring reads them.
  interface Rule { patterns: (string | undefined)[]; verb?: string; verdict: Verdict; proof: Proof; condition?: string[]; }
  const chains = new Map<string, Rule[]>();
  const enabled = new Set<string>();
  const groups = new Map<string, { unit: string; rules: Rule[]; open: boolean }>();
  for (const source of files) {
    const a = source.parsed.java!.access;
    if (a.types.some(t => t.annotations.some(n => /^Enable(Global|Reactive)?MethodSecurity$/.test(n.name)))) enabled.add(source.unit);
    for (const r of [...a.rules].sort((x, y) => x.order - y.order)) {
      const owner = types.get(r.type)?.type;
      const conditional = owner?.annotations.find(n => n.name === 'ConditionalOnProperty');
      let condition: string[] | undefined;
      if (conditional) {
        const name = conditional.args.match(/(?:name|value)\s*=\s*"([^"]+)"/)?.[1] ?? conditional.args.match(/^"([^"]+)"/)?.[1] ?? '';
        const prefix = conditional.args.match(/prefix\s*=\s*"([^"]+)"/)?.[1];
        const key = prefix ? prefix + '.' + name : name;
        const wanted = conditional.args.match(/havingValue\s*=\s*"([^"]*)"/)?.[1] ?? 'true';
        const current = properties.get(source.unit + '|' + key);
        if (current !== wanted) condition = [key + '=' + wanted, current === undefined ? key : key + '=' + current];
      }
      const profile = owner?.annotations.find(n => n.name === 'Profile');
      if (profile) condition = ['@Profile(' + profile.args + ')', ''];
      const rule: Rule = {
        patterns: r.patterns.map(p => value(p, owner)), verb: r.verb, condition,
        verdict: expression(r.verdict === 'access' ? r.args : `${r.verdict}(${r.args})`, owner),
        proof: { label: 'SecurityFilterChain', path: source.name, line: r.line, code: r.code },
      };
      const id = source.unit + '|' + source.name + '|' + r.type;
      const group = groups.get(id) ?? { unit: source.unit, rules: [], open: true };
      group.rules.push(rule);
      if (rule.verdict.access !== 'public') group.open = false;
      groups.set(id, group);
      for (const p of rule.verdict.perms) use(p, 'back', rule.proof);
    }
    for (const c of a.checks) {
      const owner = a.types[0];
      for (const arg of splitArgs(c.args)) {
        const name = value(arg, owner);
        if (name) use(c.method.includes('Role') || c.method === 'isUserInRole' ? { name: clean(name).name, kind: 'role' } : clean(name), 'back', { label: 'code', path: source.name, line: c.line, code: c.code });
      }
    }
    // Every declared role or permission, even the ones nothing checks yet.
    for (const type of a.types) {
      if (!KEY.test(type.name)) continue;
      const declared = (name: string, line: number, code: string) => { const p = clean(name); use({ name: p.name, kind: /permission/i.test(type.name) ? 'permission' : /authorit/i.test(type.name) ? p.kind : /scope/i.test(type.name) ? 'scope' : 'role' }, 'back', { label: 'declared', path: source.name, line, code }, true); };
      for (const e of type.enums) declared(e.value ?? e.name, e.line, e.name);
      for (const [name, expr] of Object.entries(type.constants)) { const v = value(expr, type); if (v && /^[\w:.\-]+$/.test(v)) declared(v, type.line, `${name} = ${expr}`.slice(0, 200)); }
    }
  }
  for (const unit of unique([...groups.values()].map(g => g.unit))) {
    const all = [...groups.values()].filter(g => g.unit === unit);
    // A setup that only opens everything is the "security off" variant when another one protects the routes.
    const protecting = all.filter(g => !g.open);
    chains.set(unit, (protecting.length ? protecting : all).flatMap(g => g.rules));
  }

  const ant = (pattern: string) => new RegExp('^' + pattern.replace(/\/\*\*$/, '(/**)?').replace(/[.+^$|[\]\\]/g, '\\$&').replace(/\{[^/]*?\}/g, '*').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\?/g, m => m) + '$');

  const gate = (unit: string, verb: string, route: string, owner: JavaType, notes: Note[], classNotes: Note[], source: Source, classSource: Source): Gate => {
    const proofs: Proof[] = [], perms: Perm[] = [], info: Gate['notes'] = [];
    let level: Level = 'unknown', custom = false;
    const raise = (v: Verdict) => { if (RANK[v.access] > RANK[level]) level = v.access; perms.push(...v.perms); custom ||= !!v.custom; };
    const sample = route.replace(/\{[^}]*\}/g, 'x');
    for (const rule of chains.get(unit) ?? []) {
      if (rule.verb && verb !== 'ANY' && rule.verb !== verb) continue;
      if (rule.patterns.some(p => p === undefined) && !info.some(n => n.key.startsWith('A URL'))) info.push({ key: 'A URL rule uses a pattern that could not be read', args: [] });
      if (!rule.patterns.some(p => p !== undefined && ant(p.startsWith('/') ? p : '/' + p).test(sample))) continue;
      raise(rule.verdict);
      proofs.push(rule.proof);
      for (const p of rule.verdict.perms) use(p, 'back', rule.proof);
      if (rule.condition) info.push({ key: 'Only when {0}', args: [rule.condition[0]] });
      break;
    }
    for (const [list, from] of [[notes, source], [classNotes, classSource]] as const) {
      const hits = list.map(n => ({ n, v: declaredBy(n, owner) })).filter(h => h.v);
      if (!hits.length) continue;
      for (const { n, v } of hits) {
        raise(v!);
        const proof = { label: '@' + n.name, path: from.name, line: n.line, code: n.code };
        proofs.push(proof);
        for (const p of v!.perms) use(p, 'back', proof);
      }
      if (hits.some(h => ['PreAuthorize', 'Secured', 'RolesAllowed'].includes(h.n.name)) && !enabled.has(unit) && chains.has(unit))
        info.push({ key: '@EnableMethodSecurity was not found, so this annotation may not be enforced', args: [] });
      break;   // The method's own annotation replaces the one on the class.
    }
    if (custom) info.push({ key: 'Also runs a custom check that cannot be read here', args: [] });
    return { access: level, perms: unique(perms.map(p => p.name)), proofs, notes: info };
  };

  // Paths of a mapping annotation.
  const paths = (note: Note | undefined, owner: JavaType): string[] => {
    if (!note?.args) return [''];
    const parts = splitArgs(note.args);
    const chosen = parts.find(p => /^(value|path)\s*=/.test(p))?.replace(/^\w+\s*=\s*/, '') ?? (parts[0] && !/^\w+\s*=/.test(parts[0]) ? parts[0] : '');
    if (!chosen) return [''];
    return splitArgs(chosen.replace(/^\{|\}$/g, '')).map(p => value(p, owner) ?? '{' + p.replace(/\W+/g, '.') + '}');
  };
  const VERBS: Record<string, string> = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH' };
  const mapping = (notes: Note[], owner: JavaType) => {
    const jax = notes.filter(n => /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(n.name));
    if (jax.length) return { verbs: jax.map(n => n.name), routes: paths(notes.find(n => n.name === 'Path'), owner) };
    const note = notes.find(n => VERBS[n.name] || n.name === 'RequestMapping');
    if (!note) return;
    const methods = [...note.args.matchAll(/RequestMethod\.(\w+)|method\s*=\s*\{?\s*(GET|POST|PUT|DELETE|PATCH)\b/g)].map(m => m[1] ?? m[2]);
    return { verbs: VERBS[note.name] ? [VERBS[note.name]] : methods.length ? methods : ['ANY'], routes: paths(note, owner) };
  };

  // OpenAPI files describe the routes of generated interfaces such as OwnersApi.
  const spec = new Map<string, { unit: string; verb: string; route: string; tag: string; path: string; line: number }>();
  for (const s of input.specs) {
    let text = '';
    try { text = fs.statSync(s.file).size < 3_000_000 ? fs.readFileSync(s.file, 'utf8') : ''; } catch { continue; }
    if (!/["']?(openapi|swagger)["']?\s*:/.test(text)) continue;
    if (s.path.endsWith('.json')) {
      try {
        for (const [route, item] of Object.entries<any>(JSON.parse(text).paths ?? {})) for (const [verb, op] of Object.entries<any>(item)) if (op?.operationId)
          spec.set(s.unit + '|' + op.operationId, { unit: s.unit, verb: verb.toUpperCase(), route, tag: op.tags?.[0] ?? '', path: s.path, line: 1 });
      } catch { /* invalid JSON */ }
      continue;
    }
    let inside = false, route = '', verb = '', depth = -1, line = 0;
    let current: { unit: string; verb: string; route: string; tag: string; path: string; line: number } | undefined, tags = false;
    for (const row of text.split('\n')) {
      line++;
      if (/^paths\s*:/.test(row)) { inside = true; continue; }
      if (!inside || /^\s*(#|$)/.test(row)) continue;
      const indent = row.length - row.trimStart().length;
      if (indent === 0) break;
      const p = row.match(/^\s*['"]?(\/[^'":]*)['"]?\s*:/);
      if (p && (depth < 0 || indent === depth)) { depth = indent; route = p[1]; continue; }
      const v = row.match(/^\s*(get|post|put|delete|patch)\s*:/);
      if (v) { verb = v[1].toUpperCase(); current = { unit: s.unit, verb, route, tag: '', path: s.path, line }; tags = false; continue; }
      if (!current) continue;
      const id = row.match(/^\s*operationId\s*:\s*['"]?([\w-]+)/);
      if (id) spec.set(s.unit + '|' + id[1], current);
      const tag = row.match(/^\s*tags\s*:\s*(\[\s*['"]?([\w-]+))?/);
      if (tag) { tags = !tag[2]; if (tag[2]) current.tag = tag[2]; continue; }
      if (tags) { const item = row.match(/^\s*-\s*['"]?([\w-]+)/); if (item && !current.tag) current.tag = item[1]; tags = false; }
    }
  }

  /** The fields of a Java type, as they travel in JSON. */
  const shape = (written: string, env = new Map<string, Field>(), depth = 0, seen = new Set<string>()): Field | undefined => {
    const text = written.replace(/@\w+(\([^)]*\))?\s*/g, '').replace(/^\?\s*(extends|super)\s+/, '').trim();
    if (!text || text === 'void' || text === 'Void') return;
    if (text.endsWith('[]')) { const item = shape(text.slice(0, -2), env, depth, seen); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    const m = text.match(/^([\w.]+)\s*(?:<([\s\S]*)>)?$/);
    if (!m) return { name: '', type: text };
    const name = m[1].split('.').pop()!, args: string[] = [];
    let level = 0, last = 0;
    const inner = m[2] ?? '';
    for (let i = 0; i <= inner.length; i++) {
      if (inner[i] === '<') level++; else if (inner[i] === '>') level--;
      else if ((i === inner.length || inner[i] === ',') && !level) { if (inner.slice(last, i).trim()) args.push(inner.slice(last, i).trim()); last = i + 1; }
    }
    if (env.has(name)) return env.get(name);
    if (/^(ResponseEntity|HttpEntity|Optional|Mono|CompletableFuture|Callable|DeferredResult|EntityModel)$/.test(name)) return args[0] ? shape(args[0], env, depth, seen) : undefined;
    if (/^(List|Set|Collection|Iterable|Flux|ArrayList|Stream)$/.test(name)) { const item = args[0] ? shape(args[0], env, depth, seen) : undefined; return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    const generics = args.map(a => shape(a, env, depth, seen));
    const label = name + (generics.length ? '<' + generics.map(g => g?.type ?? '?').join(', ') + '>' : '');
    if (/^(Page|Slice)$/.test(name) && !types.has(name)) return { name: '', type: label, fields: [{ name: 'content', type: (generics[0]?.type ?? 'unknown') + '[]', fields: generics[0]?.fields }, { name: 'totalElements', type: 'long' }, { name: 'totalPages', type: 'int' }, { name: 'number', type: 'int' }, { name: 'size', type: 'int' }] };
    const found = types.get(name)?.type;
    if (!found || /^(String|Integer|Long|Boolean|Double|BigDecimal|Object|Map|UUID)$/.test(name)) return { name: '', type: label };
    if (found.kind === 'enum') return { name: '', type: found.enums.map(e => e.value ?? e.name).slice(0, 12).join(' | ') };
    if (depth >= 3 || seen.has(label)) return { name: '', type: label };
    const next = new Set([...seen, label]), params = new Map<string, Field>();
    found.typeParams?.forEach((p, i) => { if (generics[i]) params.set(p, generics[i]!); });
    const inherited = found.superclass ? shape(found.superclass, params, depth, next)?.fields ?? [] : [];
    const own = (found.members ?? []).filter(f => !f.annotations.some(a => a.name === 'JsonIgnore') && f.name !== 'serialVersionUID').slice(0, 60).map(f => {
      const value = shape(f.type, params, depth + 1, next);
      const renamed = f.annotations.find(a => a.name === 'JsonProperty')?.args.match(/"([^"]+)"/)?.[1];
      return { name: renamed ?? f.name, type: value?.type ?? 'unknown', fields: value?.fields, required: f.annotations.some(a => /^(NotNull|NotBlank|NotEmpty)$/.test(a.name)) || /^(int|long|boolean|double|float)$/.test(f.type) };
    });
    return { name: '', type: label, fields: [...inherited, ...own] };
  };
  type Method = JavaType['methods'][number];
  /** What one controller method receives and answers. Annotations may sit on the interface it implements. */
  const describe = (method: Method, twins: Method[], route: string, verb: string): Doc => {
    const doc: Doc = { params: [], returns: [], statuses: [] };
    for (const m of route.matchAll(/\{(\w+)\}/g)) doc.params.push({ name: m[1], in: 'path', type: 'string', required: true });
    (method.params ?? []).forEach((p, i) => {
      const notes = [...p.annotations, ...twins.flatMap(t => t.params?.[i]?.annotations ?? [])];
      const has = (n: string) => notes.find(a => a.name === n);
      const value = shape(p.type);
      const optional = (a: Note) => /required\s*=\s*false|defaultValue/.test(a.args) || /^Optional</.test(p.type);
      const called = (a: Note) => a.args.match(/^"([^"]+)"|(?:value|name)\s*=\s*"([^"]+)"/)?.slice(1).find(Boolean) ?? p.name;
      const put = (param: DocParam) => { const same = doc.params.find(x => x.in === param.in && x.name === param.name); if (same) Object.assign(same, param); else doc.params.push(param); };
      const path = has('PathVariable') ?? has('PathParam'), query = has('RequestParam') ?? has('QueryParam'), header = has('RequestHeader') ?? has('HeaderParam'), cookie = has('CookieValue');
      const single = (a: Note, place: DocParam['in']) => put({ name: called(a), in: place, type: value?.type ?? p.type, required: place === 'path' || !optional(a) });
      if (path) single(path, 'path');
      else if (query && /MultipartFile/.test(p.type)) doc.body = { name: '', type: 'FormData', fields: [...(doc.body?.fields ?? []), { name: called(query), type: 'file', required: !optional(query) }] };
      else if (query) single(query, 'query');
      else if (header) single(header, 'header');
      else if (cookie) single(cookie, 'cookie');
      else if (has('RequestBody')) doc.body = value ?? { name: '', type: p.type };
      else if (/^Pageable$/.test(p.type)) for (const [name, type] of [['page', 'int'], ['size', 'int'], ['sort', 'string']]) put({ name, in: 'query', type });
      else if (has('ModelAttribute')) for (const f of value?.fields ?? []) put({ ...f, in: 'query' });
    });
    for (const w of method.wire ?? []) (w.out ? doc.returns : doc.params).push({ name: w.name, in: w.in, type: 'string' });
    for (const a of [method, ...twins].flatMap(m => m.annotations).filter(a => /Mapping$|^(Consumes|Produces)$/.test(a.name))) {
      const media = (key: string) => a.args.match(new RegExp(key + '\\s*=\\s*\\{?\\s*(?:MediaType\\.(\\w+)|"([^"]+)")'))?.slice(1).find(Boolean)?.replace(/_VALUE$/, '').toLowerCase().replace('_', '/');
      const sent = media('consumes'), answered = media('produces');
      if (sent && !doc.params.some(p => p.name === 'Content-Type')) doc.params.push({ name: 'Content-Type', in: 'header', type: sent });
      if (answered && !doc.returns.some(p => p.name === 'Content-Type')) doc.returns.push({ name: 'Content-Type', in: 'header', type: answered });
    }
    const returned = method.returns ? shape(method.returns) : undefined;
    if (returned && returned.type !== 'unknown' && returned.type !== '?') doc.response = returned;
    const codes: Record<string, string> = { ok: '200', OK: '200', created: '201', CREATED: '201', accepted: '202', ACCEPTED: '202', noContent: '204', NO_CONTENT: '204', badRequest: '400', BAD_REQUEST: '400', UNAUTHORIZED: '401', FORBIDDEN: '403', notFound: '404', NOT_FOUND: '404', CONFLICT: '409', unprocessableEntity: '422', UNPROCESSABLE_ENTITY: '422' };
    const declared = [method, ...twins].flatMap(m => m.annotations).find(a => a.name === 'ResponseStatus')?.args.match(/HttpStatus\.(\w+)/)?.[1];
    doc.statuses = [...new Set([...(declared ? [declared] : []), ...(method.statuses ?? [])].map(s => codes[s] ?? s))];
    if (!doc.statuses.some(s => /^2/.test(s)) && !declared) doc.statuses.push('200');
    return doc;
  };

  const covered = new Set<string>();
  const add = (source: Source, verb: string, route: string, handler: string, line: number, g: Gate) =>
    access.endpoints.push({ verb, route, name: handler, path: source.name, line, unit: path.basename(source.dir), ...g });
  for (const { type, source } of types.values()) {
    const has = (re: RegExp) => type.annotations.some(a => re.test(a.name));
    if (has(/^FeignClient$/)) {
      for (const m of type.methods) {
        const mapped = mapping(m.annotations, type);
        if (mapped) for (const verb of mapped.verbs) for (const route of mapped.routes) {
          const prefix = paths(type.annotations.find(a => a.name === 'RequestMapping'), type)[0];
          access.calls.push({ verb, url: joinPath(prefix, route), path: source.name, line: m.line, access: 'unknown', perms: [] });
        }
      }
      continue;
    }
    if (type.kind !== 'class' || !(has(/^(RestController|Controller|Path|RepositoryRestController)$/))) continue;
    const parents = type.supertypes.map(s => types.get(s)).filter((x): x is Declared => !!x);
    const classNotes = type.annotations;
    const classMapping = classNotes.find(a => a.name === 'RequestMapping' || a.name === 'Path') ?? parents.flatMap(p => p.type.annotations).find(a => a.name === 'RequestMapping' || a.name === 'Path');
    const bases = paths(classMapping, type);
    const methods = [...type.methods, ...parents.filter(p => p.type.kind === 'class').flatMap(p => p.type.methods.filter(m => !type.methods.some(x => x.name === m.name)))];
    const generated = type.supertypes.some(s => /(Api|Delegate)$/.test(s) && !types.has(s));
    for (const method of methods) {
      let mapped = mapping(method.annotations, type), from = source, line = method.line, inherited: Note[] = [];
      for (const parent of parents) {
        const twin = parent.type.methods.find(m => m.name === method.name);
        if (!twin) continue;
        inherited = twin.annotations;
        if (!mapped) mapped = mapping(twin.annotations, parent.type);
      }
      let routes = mapped ? bases.flatMap(b => mapped!.routes.map(r => joinPath(b, r))) : [];
      let verbs = mapped?.verbs ?? [];
      if (!mapped && generated) {
        const operation = spec.get(source.unit + '|' + method.name);
        if (!operation) continue;
        covered.add(source.unit + '|' + method.name);
        routes = bases.map(b => joinPath(b, operation.route)); verbs = [operation.verb];
      }
      const twins = parents.flatMap(p => p.type.methods.filter(m => m.name === method.name && m !== method));
      for (const verb of verbs) for (const route of routes) {
        add(from, verb, route, type.name + '.' + method.name, line, gate(source.unit, verb, route, type, [...method.annotations, ...inherited], classNotes, source, source));
        docs.set(access.endpoints[access.endpoints.length - 1], describe(method, twins, route, verb));
      }
    }
  }
  // Operations in the API description that no controller method was found for.
  for (const [id, op] of spec) {
    if (covered.has(id) || !files.some(f => f.unit === op.unit)) continue;
    if (access.endpoints.some(e => e.verb === op.verb && e.route.endsWith(op.route))) continue;
    access.endpoints.push({ verb: op.verb, route: op.route, name: id.split('|')[1], path: op.path, line: op.line, unit: '', access: 'unknown', perms: [], proofs: [], notes: [{ key: 'Declared in the API description; no controller method was found', args: [] }] });
  }
  // Functional routes (RouterFunction) have only URL rules.
  for (const source of files) for (const f of source.parsed.java!.access.functional)
    add(source, f.verb, joinPath('', f.route), 'RouterFunction', f.line, gate(source.unit, f.verb, joinPath('', f.route), source.parsed.java!.access.types[0], [], [], source, source));

  for (const unit of unique(access.endpoints.filter(e => e.access === 'unknown').map(e => e.unit)).filter(Boolean)) {
    const all = access.endpoints.filter(e => e.unit === unit);
    if (all.every(e => !e.proofs.length)) access.notes.push({ key: 'No security rule was found in {0}. Its routes may be protected elsewhere, such as a gateway.', args: [unit], path: all[0].path, line: all[0].line });
  }
  for (const [unit, rules] of chains) {
    const off = rules.find(r => r.condition);
    if (off?.condition) access.notes.push({ key: off.condition[1] ? 'These rules only apply when {0}. Today {1}.' : 'These rules only apply with {0}.', args: off.condition, path: off.proof.path, line: off.proof.line });
  }
}

/** Data objects repeated in more than one service, and topics or queues. */
function objects(live: Source[], access: Access, node: { name: string; unit: string; dir: string; facts: NodeAccess }[]) {
  const data = new Map<string, Shared['places']>(), channels = new Map<string, Channel['uses']>();
  const add = (name: string, place: Shared['places'][number]) => (data.get(name) ?? data.set(name, []).get(name)!).push(place);
  const talk = (name: string, u: Channel['uses'][number]) => (channels.get(name) ?? channels.set(name, []).get(name)!).push(u);
  for (const source of live) {
    const unit = path.basename(source.dir);
    for (const type of source.parsed.java?.access.types ?? []) {
      const entity = type.annotations.some(a => /^(Entity|Document|Table)$/.test(a.name));
      if (source.unit && (entity || /(Dto|DTO|Request|Response|Event|Message|Payload|Command)$/.test(type.name))) add(type.name, { unit, path: source.name, line: type.line, fields: type.fields });
    }
    for (const m of source.parsed.java?.access.messages ?? []) talk(m.channel, { unit, sends: m.sends, path: source.name, line: m.line, code: m.code });
  }
  for (const f of node) {
    for (const d of f.facts.data) if (f.unit) add(d.name, { unit: f.dir, path: f.name, line: d.line, fields: d.fields });
    for (const m of f.facts.messages) talk(m.channel, { unit: f.dir, sends: m.sends, path: f.name, line: m.line, code: m.code });
  }
  for (const [name, places] of data) {
    if (new Set(places.map(p => p.unit)).size < 2) continue;
    const every = unique(places.flatMap(p => p.fields));
    access.shared.push({ name, places, differs: every.filter(f => !places.every(p => p.fields.includes(f))) });
  }
  access.shared.sort((a, b) => b.differs.length - a.differs.length || a.name.localeCompare(b.name));
  access.channels = [...channels].map(([name, uses]) => ({ name, uses })).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- TypeScript and JavaScript

function front(input: Input, live: Source[], access: Access, use: Use) {
  const facts = new Map<string, TsAccess>(), byFile = new Map<string, Source>();
  for (const s of live) if (s.parsed.ts) { facts.set(s.file, s.parsed.ts); byFile.set(s.file, s); }
  if (!facts.size) return;
  const global = new Map<string, Set<string>>();
  for (const f of facts.values()) for (const [k, v] of Object.entries(f.constants)) (global.get(k) ?? global.set(k, new Set()).get(k)!).add(v);
  const target = (file: string, spec: string) => input.resolve(file, spec);

  const constant = (name: string, file: string): string | undefined => {
    const own = facts.get(file);
    if (own && name in own.constants) return own.constants[name];
    const from = own?.imports[name.replace(/^call:/, '').split('.')[0]];
    const other = from ? facts.get(target(file, from) ?? '') : undefined;
    if (other && name in other.constants) return other.constants[name];
    const all = global.get(name);
    return all?.size === 1 ? [...all][0] : undefined;
  };
  const permission = (v: string, file: string): Perm => {
    // A variable such as user.role is not the name of a permission.
    if (v.startsWith('$') && constant(v.slice(1), file) === undefined && !/(^\$|\.)[A-Z][A-Z0-9_]*$|^\$[A-Z]\w*\.[A-Z]\w*$/.test(v)) return { name: '', kind: 'permission' };
    const name = v.startsWith('$') ? constant(v.slice(1), file) ?? v.split('.').pop()!.replace('$', '') : v;
    const p = clean(name);
    return { name: p.name, kind: /role/i.test(v) || p.kind === 'role' ? 'role' : p.kind === 'scope' ? 'scope' : /scope/i.test(v) ? 'scope' : 'permission' };
  };
  const text = (value: string, file: string, depth = 0): string => value.replace(/\$\{([^}]+)\}/g, (_, name) => {
    const found = depth < 4 ? constant(name, file) : undefined;
    return found !== undefined ? text(found, file, depth + 1) : '{' + name.split('.').pop() + '}';
  });
  const proof = (file: string, label: string, at: { line: number; code: string }): Proof => ({ label, path: byFile.get(file)!.name, line: at.line, code: at.code });

  // Uses found anywhere in the code.
  for (const [file, f] of facts) {
    for (const c of f.checks) for (const v of c.perms) use(permission(v, file), 'front', proof(file, c.name, c));
    for (const g of [...f.guards, ...f.wrappers]) for (const v of g.perms) use(permission(v, file), 'front', proof(file, g.name, g));
    for (const d of f.declared) if (/^[\w:.\-*]+$/.test(d.name) && DECLARES.test(d.group)) use({ name: clean(d.name).name, kind: /role/i.test(d.group) ? 'role' : /scope/i.test(d.group) ? 'scope' : 'permission' }, 'front', proof(file, 'declared', d), true);
    for (const c of f.calls) {
      // The base of the URL says which service answers: {VITE_MS_AUTH}/users.
      const raw = c.url.replace(/\$\{(call:[^}]+)\}/g, (all, name) => constant(name, file) ?? all);
      const host = text(raw, file).match(/^https?:\/\/([\w.-]+)/)?.[1];
      const service = raw.match(/^\$\{(?:env\.)?([A-Za-z_][\w.]*)\}(?=\/)/)?.[1].split('.').pop() ?? host;
      let url = text(raw, file).replace(/^\{[^}]*\}(?=\/)/, '').replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '');
      url = url.replace(/(?<!\/)\{(query|params|qs|search)\w*\}$/i, '');
      if (!url.startsWith('/') && !/^[\w-]+\//.test(url)) continue;
      access.calls.push({ host, service, name: c.name, area: areaOf(byFile.get(file)!.name), verb: c.verb || 'ANY', url: joinPath('', url), path: byFile.get(file)!.name, line: c.line, access: 'unknown', perms: [] });
    }
  }

  // What a list of guards means for a route.
  const gate = (guards: { guard: Guard; file: string }[], unguarded: Level, inside: { guard: Guard; file: string }[] = []): Gate => {
    const perms: string[] = [], proofs: Proof[] = [], notes: Gate['notes'] = [];
    let level: Level = unguarded;
    const open = guards.find(g => g.guard.public);
    const closed = guards.filter(g => !g.guard.public);
    for (const { guard, file } of guards) {
      proofs.push(proof(file, guard.name, guard));
      for (const v of guard.perms) { const p = permission(v, file); if (p.name) perms.push(p.name); use(p, 'front', proof(file, guard.name, guard)); }
    }
    if (closed.length) level = perms.length ? 'restricted' : 'authenticated';
    else if (open) { level = 'public'; notes.push({ key: 'Meant for visitors who are not signed in', args: [] }); }
    const partial = unique(inside.flatMap(({ guard, file }) => guard.perms.map(v => permission(v, file).name))).filter(Boolean);
    if (partial.length) notes.push({ key: 'Parts of the page require {0}', args: [partial.join(', ')] });
    return { access: level, perms: unique(perms), proofs, notes };
  };
  /** Guards written inside a page component. */
  const within = (file: string | undefined) => {
    const f = file ? facts.get(file) : undefined;
    const whole: { guard: Guard; file: string }[] = [], inside: { guard: Guard; file: string }[] = [];
    if (!f || !file) return { whole, inside };
    for (const guard of f.wrappers) whole.push({ guard, file });
    for (const guard of f.guards) if (!guard.hook) (guard.root ? whole : inside).push({ guard, file });
    for (const c of f.checks) inside.push({ guard: { name: c.name, perms: c.perms, public: false, line: c.line, code: c.code }, file });
    return { whole, inside };
  };

  /** Guards a layout puts around its children, in its own file or in the components it renders. */
  const around = (file: string | undefined, depth = 0, seen = new Set<string>()): { guard: Guard; file: string }[] => {
    const f = file ? facts.get(file) : undefined;
    if (!f || !file || seen.has(file)) return [];
    seen.add(file);
    const own = [...f.wrappers, ...f.guards.filter(g => !g.hook && (g.wraps || g.root))].map(guard => ({ guard, file }));
    return depth < 3 ? [...own, ...f.renders.flatMap(spec => around(target(file, spec), depth + 1, seen))] : own;
  };

  /** A role the guard's own name states: CompanyRoleGuard, RequireAdminRole, AdminRoute. */
  const namedRole = (name: string) => {
    const m = name.match(/^(?:Require)?([A-Z]\w*?)Role(?:Guard|Route|Gate)?$/) ?? name.match(/^(?:Require)?(Admin|SuperAdmin|Manager|Owner|Staff)(?:Route|Guard|Gate|Only)?$/);
    return m && !/^(User|Has|With|Check|Required?|Permission|Auth|Any|Allowed)$/.test(m[1]) ? m[1] : undefined;
  };

  // Every file's imports, to find the permission checks a page reaches through its components and hooks.
  const all = new Map(live.filter(s => s.parsed.links).map(s => [s.file, s]));
  const resolved = new Map<string, string | undefined>();
  const resolveOnce = (file: string, spec: string) => {
    const key = file + '\n' + spec;
    if (!resolved.has(key)) resolved.set(key, target(file, spec));
    return resolved.get(key);
  };
  /** The files that hold the wanted names, going through index files that only re-export. */
  const holders = (file: string, names: string[] | '*', seen = new Set<string>()): string[] => {
    const parsed = all.get(file)?.parsed;
    if (!parsed || seen.has(file)) return [];
    seen.add(file);
    const again = parsed.links!.filter(l => l.reexport);
    if (names === '*' || !again.length) return [file];
    return unique(names.flatMap(name => {
      if (parsed.defines!.includes(name)) return [file];
      const direct = again.filter(l => l.names !== '*' && l.names.includes(name));
      const from = direct.length ? direct : again.filter(l => l.names === '*');
      return from.flatMap(l => { const next = resolveOnce(file, l.spec); return next ? holders(next, [name], new Set(seen)) : []; });
    }));
  };
  // Navigation is shared by every page, so its permission checks are not actions of one page.
  const CHROME = /(^|[\/-])(menu|sidebar|side-bar|navbar|nav-bar|header|footer|breadcrumbs?|navigation)([\/.-]|$)/i;
  // The service that implements the check is not an action of the page that calls it.
  const RULE_ENGINE = /(^|[\\/])(permissions?|auth|authorization|access|acl|abilit(y|ies))([\\/.-]?(service|utils?|helpers?|manager|policy))?\.[jt]s$|(permissions?|auth|access)[.-]?(service|utils?|helpers?)\.[jt]s$/i;
  const NOT_RULES = /(schema|types?|mocks?|fixtures?|examples?|constants?|debug)[\/.-]/i;
  const actionsOf = (start: string | undefined, open: string[]): Action[] => {
    if (!start) return [];
    const found = new Map<string, Action>(), seen = new Set<string>(), queue = [start];
    while (queue.length && seen.size < 400) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = all.get(file), f = facts.get(file);
      if (!source || (file !== start && CHROME.test(source.name))) continue;
      if (f && !NOT_RULES.test(source.name) && !RULE_ENGINE.test(source.name)) {
        const uses = [...f.checks, ...f.guards.filter(g => !g.hook && !(file === start && g.root))];
        for (const c of uses) for (const v of c.perms) {
          const p = permission(v, file);
          if (!p.name || (file === start && open.includes(p.name))) continue;
          const label = words(c.context ?? ''), key = p.name + ' ' + label;
          if (!found.has(key)) found.set(key, { name: p.name, kind: p.kind, label, path: source.name, line: c.line, code: c.code });
        }
      }
      for (const link of source.parsed.links!) {
        const next = resolveOnce(file, link.spec);
        if (next) queue.push(...holders(next, link.names));
      }
    }
    // The same permission with and without a description: keep the described ones.
    const list = [...found.values()];
    return list.filter(a => a.label || !list.some(b => b.name === a.name && b.label)).slice(0, 40);
  };
  const extra = (file: string | undefined, guards: { guard: Guard; file: string }[], open: Gate) => ({
    roles: unique(guards.flatMap(g => g.guard.perms.length ? [] : namedRole(g.guard.name) ?? [])),
    actions: actionsOf(file, open.perms),
  });

  // Routers written in code: React Router, Angular, Vue Router.
  const mounted = new Set<string>();
  for (const [file, f] of facts) for (const r of f.routes) if (r.lazy) { const t = target(file, r.lazy); if (t && t !== file && facts.get(t)?.routes.length) mounted.add(t); }
  const guarded = [...facts.values()].some(f => f.routes.some(r => r.guards.some(g => !g.public))) || [...facts.values()].some(f => f.guards.some(g => !g.hook));
  const walk = (file: string, parent: number, prefix: string, inherited: { guard: Guard; file: string }[], seen: Set<string>) => {
    const f = facts.get(file)!;
    f.routes.forEach((r, i) => {
      if (r.parent !== parent) return;
      const own = text(r.path, file);
      const route = own.startsWith('/') ? joinPath('', own) : joinPath(prefix, own);
      const guards = [...inherited, ...r.guards.map(guard => ({ guard, file }))];
      const lazy = r.lazy ? target(file, r.lazy) : undefined;
      const children = f.routes.some(x => x.parent === i);
      // routes.ts names the file of each route: a layout or parent passes its guards down.
      const own_file = r.module ? target(file, r.module) : undefined;
      if (r.module && !r.layout) {
        const inner = within(own_file), outer = around(own_file).filter(g => !inner.whole.some(w => w.file === g.file && w.guard.line === g.guard.line));
        const every = [...guards, ...inner.whole, ...outer.filter(g => g.file !== own_file)];
        const result = gate(every, guarded ? 'public' : 'unknown', inner.inside);
        access.pages.push({
          verb: 'PAGE', route: route.replace(/:(\w+)\??/g, '{$1}').replace(/\*$/, '*'), name: path.basename(r.module).replace(/\.\w+$/, ''), path: byFile.get(file)!.name, line: r.line, unit: path.basename(byFile.get(file)!.dir),
          ...result, ...extra(own_file, every, result),
        });
      }
      if (children) walk(file, i, route, r.module ? [...guards, ...around(own_file)] : guards, seen);
      else if (r.module) return;
      else if (lazy && facts.get(lazy)?.routes.length && !seen.has(lazy)) walk(lazy, -1, route, guards, new Set([...seen, lazy]));
      else if (!r.redirect && (r.component || r.lazy)) {
        const imported = r.component ? f.imports[r.component.split('.')[0]] : undefined;
        const component = lazy ?? (imported ? target(file, imported) : undefined);
        const inner = within(component);
        const result = gate([...guards, ...inner.whole], guarded ? 'public' : 'unknown', inner.inside);
        const name = r.component?.split('.')[0] ?? '';
        const start = component && (all.get(component)?.parsed.links?.some(l => l.reexport) ? holders(component, [name])[0] : component);
        access.pages.push({
          verb: 'PAGE', route: route.replace(/:(\w+)\??/g, '{$1}'), name: r.component ?? path.basename(r.lazy ?? ''), path: byFile.get(file)!.name, line: r.line, unit: path.basename(byFile.get(file)!.dir),
          ...result, ...extra(start, [...guards, ...inner.whole], result),
        });
      }
    });
  };
  for (const [file, f] of facts) if (f.routes.length && !mounted.has(file)) walk(file, -1, '', [], new Set([file]));

  // Next.js: the folder is the route.
  const routeOf = (rest: string) => joinPath('', rest.split('/').filter(p => p && !/^\(.*\)$/.test(p) && !p.startsWith('@')).join('/')).replace(/\[\[?\.{0,3}(\w+)\]?\]/g, '{$1}');
  for (const [file, f] of facts) {
    const source = byFile.get(file)!;
    if (!input.next.has(source.unit)) continue;
    const rel = path.relative(source.dir, file).split(path.sep).join('/');
    const app = rel.match(/^(?:src\/)?app\/(?:(.*)\/)?(page|route)\.[jt]sx?$/);
    const pages = rel.match(/^(?:src\/)?pages\/(.*)\.[jt]sx?$/);
    if (!app && !pages) continue;
    const middleware = [...facts.keys()].find(k => /^(src\/)?middleware\.[jt]s$/.test(path.relative(source.dir, k).split(path.sep).join('/')));
    const unguarded: Level = middleware ? 'unknown' : 'public';
    const chain: { guard: Guard; file: string }[] = [];
    let session = false;
    const scan = (from: string) => {
      const x = facts.get(from);
      if (!x) return;
      for (const g of [...x.wrappers, ...x.guards.filter(g => !g.hook && g.root)]) chain.push({ guard: g, file: from });
      const hooks = x.guards.filter(g => g.hook);
      if (hooks.some(g => g.name === 'redirect') && hooks.some(g => g.name !== 'redirect')) { session = true; chain.push({ guard: { ...hooks.find(g => g.name !== 'redirect')!, name: 'session + redirect' }, file: from }); }
    };
    scan(file);
    if (app) {
      const parts = (app[1] ?? '').split('/').filter(Boolean);
      const root = file.slice(0, file.length - (parts.join('/') + '/' + path.basename(file)).length + (parts.length ? 0 : 1));
      for (let i = 0; i <= parts.length; i++) for (const ext of ['tsx', 'jsx', 'js', 'ts']) scan(path.join(root, ...parts.slice(0, i), 'layout.' + ext));
    }
    const api = app?.[2] === 'route' || pages?.[1].startsWith('api/');
    if (pages && /^_/.test(pages[1])) continue;
    const route = routeOf(app ? app[1] ?? '' : pages![1].replace(/(^|\/)index$/, ''));
    const make = (verb: string, line: number): Route => {
      const g = gate(chain, unguarded, within(file).inside);
      if (middleware && !chain.length) g.notes.push({ key: 'middleware may protect this route; check {0}', args: [byFile.get(middleware)!.name] });
      return { verb, route, name: path.basename(path.dirname(file)) || 'page', path: source.name, line, unit: path.basename(source.dir), ...g };
    };
    if (!api) { const page = make('PAGE', 1); access.pages.push({ ...page, ...extra(file, chain, page) }); }
    else if (app) for (const h of f.handlers) access.endpoints.push(make(h.verb, h.line));
    else access.endpoints.push(make('ANY', 1));
  }
}

/** Gives each call the access of the endpoint it reaches, when the back-end is part of the workspace. */
function match(access: Access) {
  const shape = (url: string) => url.split('/').filter(Boolean).map(p => /^[{:]/.test(p) ? '*' : p.toLowerCase());
  for (const call of access.calls) {
    const want = shape(call.url);
    if (!want.some(p => p !== '*')) continue;
    const hits = access.endpoints.filter(e => {
      if (e.path === call.path || (call.host && call.host !== 'localhost' && e.unit && !call.host.includes(e.unit) && !e.unit.includes(call.host)) || (call.verb !== 'ANY' && e.verb !== 'ANY' && e.verb !== call.verb)) return false;
      const have = shape(e.route);
      // The client often leaves out a shared prefix such as /api, which lives in its base URL.
      return have.length >= want.length && want.every((p, i) => { const h = have[have.length - want.length + i]; return h === p || h === '*'; });
    }).sort((a, b) => shape(a.route).length - shape(b.route).length);
    if (!hits.length || (hits[1] && shape(hits[1].route).length === shape(hits[0].route).length && hits[1].route !== hits[0].route)) continue;
    Object.assign(call, { access: hits[0].access, perms: hits[0].perms, target: `${hits[0].verb} ${hits[0].route}` });
  }
}
