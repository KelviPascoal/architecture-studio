import * as path from 'path';
import { Parser, Language, type Node } from 'web-tree-sitter';
import type { Parsed } from './types';
import { readAccess } from './javaaccess';

export async function javaParser(wasmDir: string) {
  await Parser.init({ locateFile: (name: string) => path.join(wasmDir, name) });
  const parser = new Parser();
  parser.setLanguage(await Language.load(path.join(wasmDir, 'tree-sitter-java.wasm')));
  return (text: string): Pick<Parsed, 'imports' | 'urls' | 'envs' | 'java'> => {
    const tree = parser.parse(text)!;
    try { return read(tree.rootNode, text); } finally { tree.delete(); }
  };
}

const VERBS: Record<string, string> = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', RequestMapping: 'ANY' };
const TYPES = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration']);

function read(root: Node, text: string) {
  const rows = text.split('\n');
  const at = (n: Node) => ({ line: n.startPosition.row + 1, code: (rows[n.startPosition.row] ?? '').trim().slice(0, 200) });
  const imports: Parsed['imports'] = [], urls: Parsed['urls'] = [];
  const java: NonNullable<Parsed['java']> = { access: readAccess(root, text), pkg: '', name: '', kind: '', annotations: [], supertypes: [], types: [], injected: [], fieldInjection: 0, feign: [], endpoints: [], appLine: 0 };
  const types = new Set<string>();

  const named = (n: Node) => n.namedChildren.filter((c): c is Node => !!c);
  const annotationsOf = (n: Node) => named(n).filter(c => c.type === 'modifiers').flatMap(m => named(m).filter(a => a.type.endsWith('annotation')));
  const nameOf = (a: Node) => (a.childForFieldName('name')?.text ?? '').split('.').pop()!;
  const routeOf = (a: Node) => {
    const args = a.childForFieldName('arguments')?.text ?? '';
    return args.match(/(?:^\(\s*|value\s*=\s*|path\s*=\s*)\{?\s*"([^"]*)"/)?.[1] ?? '';
  };
  const join = (a: string, b: string) => ('/' + a + '/' + b).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  let base = '';

  const walk = (n: Node) => {
    if (n.type === 'package_declaration') java.pkg = named(n).find(c => /identifier/.test(c.type))?.text ?? '';
    else if (n.type === 'import_declaration') {
      const m = n.text.match(/^import\s+(static\s+)?([\w.]+?)(\.\*)?\s*;/);
      if (m) {
        const spec = m[1] && !m[3] ? m[2].slice(0, m[2].lastIndexOf('.')) : m[2] + (m[3] && !m[1] ? '.*' : '');
        imports.push({ spec, ...at(n) });
      }
      return;
    } else if (TYPES.has(n.type)) {
      const annotations = annotationsOf(n);
      if (!java.name) {
        java.name = n.childForFieldName('name')?.text ?? '';
        java.kind = n.type.split('_')[0];
        java.annotations = annotations.map(nameOf);
        for (const c of named(n)) if (['superclass', 'super_interfaces', 'extends_interfaces'].includes(c.type)) java.supertypes.push(...(c.text.replace(/<[^<>]*(<[^<>]*>)?[^<>]*>/g, '').match(/[A-Z]\w*/g) ?? []));
        for (const a of annotations) {
          if (nameOf(a) === 'RequestMapping') base = routeOf(a);
          if (nameOf(a) === 'SpringBootApplication') java.appLine = a.startPosition.row + 1;
          if (nameOf(a) === 'FeignClient') {
            const args = a.childForFieldName('arguments')?.text ?? '';
            const value = args.match(/(?:name|value)\s*=\s*"([^"]+)"/)?.[1] ?? args.match(/^\(\s*"([^"]+)"/)?.[1];
            if (value) java.feign.push({ value, ...at(a) });
          }
        }
      }
    } else if (n.type === 'method_declaration') {
      for (const a of annotationsOf(n)) {
        const verb = VERBS[nameOf(a)];
        if (verb) java.endpoints.push({ verb: nameOf(a) === 'RequestMapping' ? a.text.match(/RequestMethod\.(\w+)/)?.[1] ?? 'ANY' : verb, route: join(base, routeOf(a)), handler: n.childForFieldName('name')?.text ?? '', line: a.startPosition.row + 1 });
      }
    } else if (n.type === 'field_declaration') {
      const annotations = annotationsOf(n).map(nameOf);
      const type = n.childForFieldName('type')?.text ?? '';
      const isFinal = named(n).some(c => c.type === 'modifiers' && /\bfinal\b/.test(c.text) && !/\bstatic\b/.test(c.text));
      if (annotations.includes('Autowired')) java.fieldInjection++;
      if (annotations.includes('Autowired') || isFinal) java.injected.push(type);
    } else if (n.type === 'constructor_declaration') {
      for (const p of named(n.childForFieldName('parameters')!)) java.injected.push(p.childForFieldName('type')?.text ?? '');
    } else if (n.type === 'type_identifier') types.add(n.text);
    else if (n.type === 'method_invocation' || n.type === 'field_access') {
      const object = n.childForFieldName('object');
      if (object?.type === 'identifier' && /^[A-Z]/.test(object.text)) types.add(object.text);
    } else if (n.type === 'marker_annotation' || n.type === 'annotation') types.add(nameOf(n));
    else if (n.type === 'string_literal') {
      const value = n.text.slice(1, -1);
      if (/^(https?|lb):\/\/[\w-]/.test(value)) urls.push({ value, ...at(n) });
    }
    for (const c of named(n)) walk(c);
  };
  walk(root);
  java.types = [...types];
  java.injected = [...new Set(java.injected)];
  return { imports, urls, envs: [], java };
}
