// The data types of the back-end, grouped in families: User, CreateUserDto, UserResponse.
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import type { Access, Entity, EntityField, JavaType } from './types';
import type { Input, Source } from './access';

type Role = Entity['role'];
type Found = Omit<Entity, 'family' | 'role' | 'usedBy'> & { role?: Role };

const LEADING = /^(Create|Update|Delete|Get|List|Find|Search|Patch|New|Add|Upsert|Remove)$/;
const TRAILING = /^(Dto|Request|Response|Req|Res|Entity|Model|View|Payload|Input|Output|Create|Update|Delete|Filter|Summary|Detail|Details|Fields|Schema|Event|Command|Query|Params|Param|Body|Result|List|Page|Resource|Document|Projection)$/i;
/** CreateUserDto, UserResponse and IUser all belong to User. */
export function familyOf(name: string): string {
  const parts = name.replace(/^I(?=[A-Z][a-z])/, '').match(/DTO|[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+/g) ?? [name];
  while (parts.length > 1 && TRAILING.test(parts[parts.length - 1])) parts.pop();
  while (parts.length > 1 && LEADING.test(parts[0])) parts.shift();
  while (parts.length > 1 && TRAILING.test(parts[parts.length - 1])) parts.pop();
  const joined = parts.join('');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
const asks = (n: string) => /(Request|Input|Payload|Command|Query|Params|Filter|Fields|Create|Update)(Dto|DTO)?$|^(Create|Update|Patch|New)[A-Z]/.test(n);
const answers = (n: string) => /(Response|View|Output|Result|Summary|Details?|Projection)(Dto|DTO)?$/.test(n);

// ---------------------------------------------------------------- Java

const NOT_DATA = /(Mapper|Service|ServiceImpl|Repository|Controller|Exception|Config|Configuration|Utils?|Validator|Factory|Handler|Filter|Interceptor|Application|Tests?)$/;
function java(live: Source[]): Found[] {
  const out: Found[] = [];
  for (const s of live) for (const type of s.parsed.java?.access?.types ?? []) {
    const has = (re: RegExp) => type.annotations.some(a => re.test(a.name));
    const stored = has(/^(Entity|Document|Table|Embeddable|MappedSuperclass)$/);
    const folder = /(^|\/)(entity|entities|model|models|domain|dto|dtos|vo|payloads?|requests?|responses?)\//i.test(s.name);
    const named = /(Dto|DTO|Request|Response|Entity|Payload|Command|Event)$/.test(type.name);
    if (!stored) {
      if (type.kind === 'interface' || type.kind === 'annotation' || NOT_DATA.test(type.name) || has(/^(Service|Repository|Component|RestController|Controller|Configuration)$/)) continue;
      if (type.kind !== 'record' && !folder && !named) continue;
    }
    const fields: EntityField[] = type.kind === 'enum' ? type.enums.map(e => ({ name: e.name, type: e.value ?? '' })) : (type.members ?? []).filter(m => m.name !== 'serialVersionUID').map(m => {
      const note = m.annotations.find(a => /^(Id|EmbeddedId|OneToMany|ManyToOne|OneToOne|ManyToMany|Transient|DBRef)$/.test(a.name))?.name;
      const required = m.annotations.some(a => /^(NotNull|NotBlank|NotEmpty|Id)$/.test(a.name) || /(nullable|optional)\s*=\s*false/.test(a.args));
      return { name: m.name, type: m.type, required, note: note === 'Id' || note === 'EmbeddedId' ? 'key' : note };
    });
    out.push({ name: type.name, role: type.kind === 'enum' ? 'enum' : stored ? 'entity' : undefined, unit: path.basename(s.dir), path: s.name, line: type.line, fields, extends: (type as JavaType).superclass, source: 'Java' });
  }
  return out;
}

// ---------------------------------------------------------------- TypeScript

const DATA_FILE = /\.(entity|dto|model|schema|types?|interface)\.[cm]?[jt]s$|(^|\/)(entity|entities|dtos?|models?|schemas?|types|interfaces|domain)\//i;
const keyOf = (n: ts.PropertyName) => ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) ? n.text : n.getText();

function typescript(s: Source, code: string): Found[] {
  const source = ts.createSourceFile(s.file, code, ts.ScriptTarget.Latest, true, /js$/.test(s.file) ? ts.ScriptKind.JS : undefined);
  const out: Found[] = [];
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
  const decorators = (n: ts.Node) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(d => {
    const call = ts.isCallExpression(d.expression) ? d.expression : undefined;
    return { name: (call?.expression ?? d.expression).getText(source).split('.').pop()!, args: call?.arguments.map(a => a.getText(source)).join(', ') ?? '' };
  });
  const add = (name: string, node: ts.Node, fields: EntityField[], more: Partial<Found> = {}) =>
    out.push({ name, unit: path.basename(s.dir), path: s.name, line: line(node), fields: fields.slice(0, 80), source: 'TypeScript', ...more });
  const members = (list: ts.NodeArray<ts.Node>): EntityField[] => list.filter((m): m is ts.PropertyDeclaration | ts.PropertySignature => ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)).flatMap(m => {
    if (ts.getModifiers(m)?.some(x => x.kind === ts.SyntaxKind.StaticKeyword)) return [];
    const marks = decorators(m);
    const relation = marks.find(d => /^(OneToMany|ManyToOne|OneToOne|ManyToMany)$/.test(d.name));
    const key = marks.some(d => /^(PrimaryColumn|PrimaryGeneratedColumn|PrimaryKey|ObjectIdColumn)$/.test(d.name));
    const optional = !!m.questionToken || marks.some(d => d.name === 'IsOptional' || /nullable\s*:\s*true/.test(d.args));
    return [{ name: keyOf(m.name), type: m.type?.getText(source).replace(/\s+/g, ' ').slice(0, 120) ?? 'unknown', required: !optional, note: key ? 'key' : relation?.name }];
  });
  const object = (o: ts.ObjectLiteralExpression, describe: (value: ts.Expression) => Omit<EntityField, 'name'>): EntityField[] =>
    o.properties.filter(ts.isPropertyAssignment).map(p => ({ name: keyOf(p.name), ...describe(p.initializer) }));
  for (const statement of source.statements) {
    if ((ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name) {
      const marks = decorators(statement).map(d => d.name);
      if (marks.some(m => /^(Controller|Injectable|Module|Resolver|Catch)$/.test(m))) continue;
      const parent = statement.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.getText(source);
      const fields = members(statement.members as ts.NodeArray<ts.Node>);
      if (fields.length || parent) add(statement.name.text, statement, fields, { extends: parent, role: marks.some(m => /^(Entity|Schema|Table)$/.test(m)) ? 'entity' : undefined });
    } else if (ts.isTypeAliasDeclaration(statement) && ts.isTypeLiteralNode(statement.type)) add(statement.name.text, statement, members(statement.type.members as unknown as ts.NodeArray<ts.Node>));
    else if (ts.isEnumDeclaration(statement)) add(statement.name.text, statement, statement.members.map(m => ({ name: keyOf(m.name), type: m.initializer?.getText(source) ?? '' })), { role: 'enum' });
    else if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      let value: ts.Expression = d.initializer;
      // z.object({...}).strict()
      while (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) && ts.isCallExpression(value.expression.expression)) value = value.expression.expression;
      const made = ts.isCallExpression(value) || ts.isNewExpression(value) ? value.expression.getText(source) : '';
      const first = (ts.isCallExpression(value) || ts.isNewExpression(value)) ? value.arguments?.[0] : undefined;
      if (!first || !ts.isObjectLiteralExpression(first)) continue;
      const base = d.name.text.replace(/Schema$/, ''), name = base.charAt(0).toUpperCase() + base.slice(1);
      if (/^(z|zod|Joi|joi|yup)\.object$/.test(made)) add(name + 'Schema', statement, object(first, v => {
        const text = v.getText(source);
        return { type: text.match(/^\w+\.(\w+)/)?.[1] ?? text.slice(0, 60), required: /^[Jj]oi|^yup/.test(text) ? /\.required\(/.test(text) : !/\.(optional|nullish|default)\(/.test(text) };
      }));
      else if (/^(mongoose\.)?Schema$/.test(made)) add(name, statement, object(first, v => {
        const text = v.getText(source);
        return { type: text.match(/type\s*:\s*([\w.]+)/)?.[1] ?? (/^[\w.]+$/.test(text) ? text : text.startsWith('[') ? 'array' : 'object'), required: /required\s*:\s*true/.test(text), note: text.match(/ref\s*:\s*['"](\w+)/) ? 'ref ' + text.match(/ref\s*:\s*['"](\w+)/)![1] : undefined };
      }), { role: 'entity' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Prisma and OpenAPI

function prisma(s: Source): Found[] {
  const out: Found[] = [];
  for (const file of ['prisma/schema.prisma', 'schema.prisma']) {
    let code = '';
    try { code = fs.readFileSync(path.join(s.dir, file), 'utf8'); } catch { continue; }
    for (const m of code.matchAll(/^\s*(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)) {
      const rows = m[3].split('\n').map(r => r.replace(/\/\/.*$/, '').trim()).filter(r => r && !r.startsWith('@@'));
      const fields = rows.map(r => {
        const [name, type = ''] = r.split(/\s+/);
        return { name, type, required: m[1] === 'model' && !type.endsWith('?'), note: /@id\b/.test(r) ? 'key' : /@relation/.test(r) ? 'relation' : undefined };
      });
      out.push({ name: m[2], role: m[1] === 'enum' ? 'enum' : 'entity', unit: path.basename(s.dir), path: s.name.slice(0, s.name.length - path.relative(s.dir, s.file).split(path.sep).join('/').length) + file, line: code.slice(0, m.index! + m[0].indexOf(m[1])).split('\n').length, fields, source: 'Prisma' });
    }
    break;
  }
  return out;
}

function described(input: Input): Found[] {
  const out: Found[] = [];
  for (const spec of input.specs) {
    let raw = '', doc: any;
    try { raw = fs.statSync(spec.file).size < 3_000_000 ? fs.readFileSync(spec.file, 'utf8') : ''; doc = spec.path.endsWith('.json') ? JSON.parse(raw) : parseYaml(raw, { maxAliasCount: 200 }); } catch { continue; }
    if (!doc || !(doc.openapi || doc.swagger)) continue;
    const typeOf = (p: any): string => !p ? 'unknown' : p.$ref ? p.$ref.split('/').pop() : p.type === 'array' ? typeOf(p.items) + '[]' : p.enum ? p.enum.join(' | ') : p.format ? `${p.type} (${p.format})` : p.type ?? 'object';
    for (const [name, schema] of Object.entries<any>(doc.components?.schemas ?? doc.definitions ?? {})) {
      const parts: any[] = schema?.allOf ?? [schema];
      const fields = parts.flatMap(part => Object.entries<any>(part?.properties ?? {}).map(([key, value]) => ({ name: key, type: typeOf(value), required: (part.required ?? []).includes(key) })));
      if (!fields.length && !schema?.enum) continue;
      const row = raw.split('\n').findIndex(r => new RegExp(`^\\s+["']?${name}["']?\\s*:`).test(r));
      const beside = input.sources.find(s => s.unit === spec.unit);
      out.push({ name, role: schema.enum ? 'enum' : undefined, unit: beside ? path.basename(beside.dir) : spec.unit, path: spec.path, line: row + 1 || 1, fields: fields.length ? fields : (schema.enum ?? []).map((v: unknown) => ({ name: String(v), type: '' })), extends: parts.find(p => p?.$ref)?.$ref.split('/').pop(), source: 'OpenAPI' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- entry

export function buildEntities(access: Access, input: Input): Entity[] {
  const live = input.sources.filter(s => !s.test);
  const found: Found[] = java(live);
  // TypeScript types count only where there is a server.
  const sources = new Map(input.sources.map(s => [s.name, s]));
  const serving = new Set(access.endpoints.map(e => sources.get(e.path)?.unit).filter(Boolean));
  const roots = new Map(live.map(s => [s.unit, s]));
  for (const s of roots.values()) { const models = prisma(s); if (models.length) { serving.add(s.unit); found.push(...models); } }
  for (const s of live) if (s.parsed.node?.controllers.length) serving.add(s.unit);
  for (const s of live) {
    if (!/\.[cm]?[jt]s$/.test(s.file) || /\.d\.ts$/.test(s.file) || !DATA_FILE.test(s.name)) continue;
    let code = '';
    try { code = fs.statSync(s.file).size < 600_000 ? fs.readFileSync(s.file, 'utf8') : ''; } catch { continue; }
    if (serving.has(s.unit) || /from\s+['"](typeorm|mongoose|sequelize|@mikro-orm\/\w+|@nestjs\/\w+)['"]/.test(code)) found.push(...typescript(s, code));
  }
  // A description file only adds the types the code does not declare.
  const have = new Set(found.map(e => e.name.toLowerCase()));
  found.push(...described(input).filter(e => !have.has(e.name.toLowerCase())));

  const used = new Map<string, Entity['usedBy']>();
  for (const e of access.endpoints) for (const [shape, as] of [[e.doc?.body, 'request'], [e.doc?.response, 'response']] as const)
    for (const name of new Set(shape?.type.match(/[A-Z]\w*/g) ?? [])) (used.get(name.toLowerCase()) ?? used.set(name.toLowerCase(), []).get(name.toLowerCase())!).push({ verb: e.verb, route: e.route, as });

  // A type also carries what it inherits: Pet has the id and name of NamedEntity.
  const named = new Map(found.map(f => [f.unit + '|' + f.name, f]));
  const inherited = (f: Found, seen = new Set<Found>()): EntityField[] => {
    const parent = f.extends ? named.get(f.unit + '|' + f.extends.replace(/<.*$/, '')) : undefined;
    if (!parent || seen.has(parent)) return [];
    seen.add(parent);
    return [...inherited(parent, seen), ...parent.fields.map(x => ({ ...x, note: x.note ?? 'from ' + parent.name }))];
  };
  const full = new Map(found.map(f => [f, inherited(f).filter(x => !f.fields.some(own => own.name === x.name))]));
  for (const [f, extra] of full) f.fields = [...extra, ...f.fields];

  const list: Entity[] = found.map(f => {
    const usedBy = (used.get(f.name.toLowerCase()) ?? []).slice(0, 30);
    const role: Role = f.role ?? (asks(f.name) ? 'request' : answers(f.name) ? 'response'
      : /\.(entity|model)\.[cm]?[jt]s$|(^|\/)(entity|entities)\//i.test(f.path) ? 'entity'
      : usedBy.length && usedBy.every(u => u.as === 'request') ? 'request' : usedBy.length && usedBy.every(u => u.as === 'response') ? 'response' : 'other');
    return { ...f, role, family: familyOf(f.name), usedBy };
  });
  // PetType and OrderStatus belong next to Pet and Order when nothing else shares their name.
  const families = new Map<string, number>();
  for (const e of list) families.set(e.unit + '|' + e.family, (families.get(e.unit + '|' + e.family) ?? 0) + 1);
  for (const e of list) {
    const parent = e.family.match(/^(\w+?)(Status|Type|Role|Kind|State)$/)?.[1];
    if (parent && e.role === 'enum' && families.has(e.unit + '|' + parent)) e.family = parent;
  }
  return list.sort((a, b) => a.family.localeCompare(b.family) || a.name.localeCompare(b.name));
}
