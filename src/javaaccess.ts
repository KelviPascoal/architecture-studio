// Facts about routes and authorization in one Java file. Names are resolved later, across files.
import type { Node } from 'web-tree-sitter';
import type { JavaAccess, JavaType, Note } from './types';

const VERBS: Record<string, string> = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', RequestMapping: 'ANY' };
const JAXRS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const TYPES = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration']);
const VERDICTS = new Set(['permitAll', 'authenticated', 'fullyAuthenticated', 'hasRole', 'hasAnyRole', 'hasAuthority', 'hasAnyAuthority', 'denyAll', 'access']);
const MATCHERS = new Set(['requestMatchers', 'antMatchers', 'mvcMatchers', 'pathMatchers', 'regexMatchers', 'anyRequest', 'anyExchange', 'securityMatcher']);
const CHECKS = new Set(['hasRole', 'hasAnyRole', 'hasAuthority', 'hasAnyAuthority', 'isUserInRole']);

const named = (n: Node) => n.namedChildren.filter((c): c is Node => !!c);
const nameOf = (a: Node) => (a.childForFieldName('name')?.text ?? '').split('.').pop()!;
export const annotationsOf = (n: Node) => named(n).filter(c => c.type === 'modifiers').flatMap(m => named(m).filter(a => a.type.endsWith('annotation')));

/** Splits "a, B.C, {d}" on top-level commas. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', last = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && !depth) { out.push(text.slice(last, i)); last = i + 1; }
  }
  out.push(text.slice(last));
  return out.map(s => s.trim()).filter(Boolean);
}

export function readAccess(root: Node, text: string): JavaAccess {
  const rows = text.split('\n');
  const line = (n: Node) => n.startPosition.row + 1;
  const code = (n: Node) => (rows[n.startPosition.row] ?? '').trim().slice(0, 200);
  const out: JavaAccess = { imports: {}, types: [], rules: [], checks: [], functional: [], calls: [], messages: [] };
  const messaging = /kafka|rabbit|jms|amqp|StreamBridge|SqsListener/i.test(text);
  const note = (a: Node): Note => ({ name: nameOf(a), args: (a.childForFieldName('arguments')?.text ?? '').replace(/^\(|\)$/g, '').trim(), line: line(a), code: a.text.replace(/\s+/g, ' ').slice(0, 200) });
  const functional = /\bRouterFunctions?\b/.test(text);

  const walk = (n: Node, type?: JavaType) => {
    if (n.type === 'import_declaration') {
      const m = n.text.match(/^import\s+(static\s+)?([\w.]+?)\s*;/);
      if (m) out.imports[m[2].split('.').pop()!] = m[1] ? m[2].split('.').slice(-2).join('.') : m[2];
      return;
    }
    if (TYPES.has(n.type)) {
      const supertypes = named(n).filter(c => ['superclass', 'super_interfaces', 'extends_interfaces'].includes(c.type))
        .flatMap(c => c.text.replace(/<[^<>]*(<[^<>]*>)?[^<>]*>/g, '').match(/[A-Z]\w*/g) ?? []);
      type = { name: n.childForFieldName('name')?.text ?? '', kind: n.type.split('_')[0], line: line(n), annotations: annotationsOf(n).map(note), supertypes, constants: {}, enums: [], methods: [], fields: [], members: [],
        superclass: named(n).find(c => c.type === 'superclass')?.text.replace(/^extends\s+/, ''),
        typeParams: n.childForFieldName('type_parameters') ? named(n.childForFieldName('type_parameters')!).map(p => p.text.split(' ')[0]) : [] };
      // A record declares its fields in the header.
      for (const p of n.childForFieldName('parameters') ? named(n.childForFieldName('parameters')!) : []) {
        type.fields.push(`${p.childForFieldName('type')?.text} ${p.childForFieldName('name')?.text}`);
        type.members!.push({ name: p.childForFieldName('name')?.text ?? '', type: p.childForFieldName('type')?.text ?? '', annotations: annotationsOf(p).map(note) });
      }
      out.types.push(type);
    } else if (type && n.type === 'enum_constant') {
      const value = n.childForFieldName('arguments')?.text.match(/"([^"]*)"/)?.[1];
      type.enums.push({ name: n.childForFieldName('name')?.text ?? '', value, line: line(n) });
    } else if (type && (n.type === 'field_declaration' || n.type === 'constant_declaration')) {
      const isStatic = named(n).some(c => c.type === 'modifiers' && /\bstatic\b/.test(c.text)) || n.type === 'constant_declaration';
      for (const d of named(n).filter(c => c.type === 'variable_declarator')) {
        if (!isStatic) {
          type.fields.push(`${n.childForFieldName('type')?.text} ${d.childForFieldName('name')?.text}`);
          type.members!.push({ name: d.childForFieldName('name')?.text ?? '', type: n.childForFieldName('type')?.text ?? '', annotations: annotationsOf(n).map(note) });
        }
        const value = d.childForFieldName('value'), name = d.childForFieldName('name')?.text ?? '';
        if (value && /^(String\b)/.test(n.childForFieldName('type')?.text ?? '') && /"|^[\w.]+(\s*\+|$)/.test(value.text)) type.constants[name] = value.text;
      }
    } else if (type && n.type === 'method_declaration') {
      const annotations = annotationsOf(n).map(note);
      for (const a of annotations.filter(a => /^(Kafka|Rabbit|Jms|Sqs)Listener$/.test(a.name))) {
        const list = a.args.match(/(?:topics|queues|destination|value)\s*=\s*\{?([^}=]+?)\}?(?:,\s*\w+\s*=|$)/)?.[1] ?? a.args;
        for (const channel of splitArgs(list)) out.messages.push({ sends: false, channel, line: a.line, code: a.code });
      }
      const mapping = annotations.find(a => VERBS[a.name] || JAXRS.has(a.name));
      const name = n.childForFieldName('name')?.text ?? '';
      const formal = n.childForFieldName('parameters');
      const params = formal ? named(formal).filter(p => p.type === 'formal_parameter').map(p => ({ name: p.childForFieldName('name')?.text ?? '', type: p.childForFieldName('type')?.text ?? '', annotations: annotationsOf(p).map(note) })) : [];
      // Statuses the body answers or throws.
      const statuses = [...(n.childForFieldName('body')?.text.matchAll(/HttpStatus\.([A-Z_]+)|ResponseEntity\s*\.\s*(ok|created|accepted|noContent|notFound|badRequest|unprocessableEntity)\b/g) ?? [])].map(m => m[1] ?? m[2]);
      const body = n.childForFieldName('body')?.text ?? '';
      const wire = [
        ...[...body.matchAll(/\bgetHeader\(\s*"([\w-]+)"/g)].map(m => ({ in: 'header' as const, name: m[1], out: false })),
        ...[...body.matchAll(/\.(?:header|addHeader|setHeader)\(\s*"([\w-]+)"|[Hh]eaders\.(?:add|set)\(\s*"([\w-]+)"/g)].map(m => ({ in: 'header' as const, name: m[1] ?? m[2], out: true })),
        ...[...body.matchAll(/(?:new Cookie|ResponseCookie\s*\.\s*from)\(\s*"([\w.-]+)"/g)].map(m => ({ in: 'cookie' as const, name: m[1], out: true })),
      ];
      type.methods.push({ name, line: line(n), annotations, params, wire, returns: n.childForFieldName('type')?.text, statuses });
    } else if (n.type === 'method_invocation') {
      const method = n.childForFieldName('name')?.text ?? '', args = n.childForFieldName('arguments');
      const inner = args?.text.replace(/^\(|\)$/g, '') ?? '';
      const object = n.childForFieldName('object');
      if (messaging && /^(send|convertAndSend)$/.test(method) && /(kafka|rabbit|jms|amqp|streamBridge)/i.test(object?.text ?? '')) {
        const channel = splitArgs(inner)[0];
        if (channel) out.messages.push({ sends: true, channel, line: line(n), code: code(n) });
      }
      // Calls to other services: WebClient/RestClient .uri("http://...") and RestTemplate methods.
      const template = method.match(/^(getForObject|getForEntity|postForObject|postForEntity|patchForObject|exchange|put|delete)$/) && /restTemplate|restOperations/i.test(object?.text ?? '');
      if (method === 'uri' || template) {
        const first = splitArgs(inner)[0] ?? '';
        // The address is often "base" + "/path"; the base is resolved later.
        const url = /"[^"]*\//.test(first) ? first : undefined;
        const chain = object?.text ?? '';
        const verb = template ? (method === 'exchange' ? inner.match(/HttpMethod\.(\w+)/)?.[1] : method.match(/^(get|post|put|patch|delete)/)?.[1].toUpperCase()) : chain.match(/\.(get|post|put|patch|delete)\(\s*\)\s*$/)?.[1].toUpperCase();
        if (url) out.calls.push({ verb: verb ?? 'ANY', url, line: (n.childForFieldName('name') ?? n).startPosition.row + 1 });
      }
      // http.authorizeHttpRequests(a -> a.requestMatchers("/x").hasRole("Y"))
      if (VERDICTS.has(method) && object?.type === 'method_invocation' && MATCHERS.has(object.childForFieldName('name')?.text ?? '')) {
        const matcher = object.childForFieldName('name')!.text;
        const list = splitArgs(object.childForFieldName('arguments')?.text.replace(/^\(|\)$/g, '') ?? '');
        const verb = list[0]?.match(/^(?:org\.springframework\.http\.)?HttpMethod\.(\w+)$/)?.[1];
        const name = n.childForFieldName('name')!;
        out.rules.push({ patterns: /^any/.test(matcher) ? ['"/**"'] : list.slice(verb ? 1 : 0), verb, verdict: method, args: inner, line: name.startPosition.row + 1, order: name.startIndex, type: type?.name ?? '', code: (rows[name.startPosition.row] ?? '').trim().slice(0, 200) });
      } else if (method === 'requestMatchers' && /ignoring\(\)/.test(object?.text ?? '')) {
        out.rules.push({ patterns: splitArgs(inner), verdict: 'permitAll', args: '', line: line(n), order: -1, type: type?.name ?? '', code: code(n) });
      } else if (CHECKS.has(method) && !(object && MATCHERS.has(object.childForFieldName('name')?.text ?? '')) && /"|[A-Z_]{3,}|\.\w/.test(inner)) {
        out.checks.push({ method, args: inner, line: line(n), code: code(n) });
      } else if (functional && (JAXRS.has(method)) && /^\s*"/.test(inner)) {
        out.functional.push({ verb: method, route: inner.match(/^\s*"([^"]*)"/)![1], line: line(n), code: code(n) });
      }
    }
    for (const c of named(n)) walk(c, type);
  };
  walk(root);
  return out;
}
