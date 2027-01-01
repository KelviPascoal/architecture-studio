export interface Issue { level: 'violation' | 'suspect'; key: string; args: string[]; line: number; code: string; rule?: string; }
export interface FileInfo { path: string; module: string; lang: 'ts' | 'java'; role: string; issues: Issue[]; lines: number; test: boolean; usedBy: number; }
export interface Evidence { path: string; line: number; code: string; }
export interface Unit { id: string; name: string; path: string; kind: 'spring' | 'java' | 'node'; app: boolean; evidence?: Evidence; }
export interface Connection { from: string; to: string; toUnit: boolean; type: string; confidence: 'identified' | 'probable' | 'external' | 'unknown'; evidence: Evidence; }
export interface Endpoint { verb: string; route: string; handler: string; path: string; line: number; unit: string; }
export interface Cycle { items: string[]; path: string; packages: boolean; }
export interface Federation { unit: string; name: string; exposes: string[]; used: { key: string; by: string; path: string; line: number }[]; }
export interface Versions { name: string; differs: boolean; uses: { unit: string; version: string; path: string; line: number }[]; }
export interface Snapshot {
  federation: Federation[]; versions: Versions[];
  linkEvidence: Record<string, Evidence>; mentions: Record<string, Evidence>; remotes: (Evidence & { name: string })[]; scopes: string[];
  others: string[]; files: FileInfo[]; docs: { folder: string; path: string; summary: string }[]; imports: number;
  unresolved: { path: string; spec: string; line: number }[]; links: Record<string, number>; suspectLinks: string[];
  externals: string[]; cycles: Cycle[]; units: Unit[]; connections: Connection[]; endpoints: Endpoint[];
  architecture: { type: string; confidence: 'high' | 'medium' | 'low'; reasons: { key: string; args: string[] }[] };
  access: Access; rules: number; spring: { fieldInjection: number; manyDependencies: { path: string; count: number }[]; controllerEntity: number; modulith: boolean };
}
export interface Root { name: string; path: string; }
export interface Ref { spec: string; line: number; code: string; typeOnly?: boolean; }
export interface Literal { value: string; line: number; code: string; }
export interface Parsed {
  mtime: number; size: number; lines: number; imports: Ref[]; links?: Link[]; defines?: string[]; urls: Literal[]; envs: Literal[];
  ts?: TsAccess; node?: NodeAccess;
  java?: { access: JavaAccess; pkg: string; name: string; kind: string; annotations: string[]; supertypes: string[]; types: string[];
    injected: string[]; fieldInjection: number; feign: Literal[]; endpoints: { verb: string; route: string; handler: string; line: number }[]; appLine: number };
}
/** One import or re-export statement with the names it brings; '*' means all of them. */
export interface Link { spec: string; names: string[] | '*'; reexport: boolean; }
export type Cache = Map<string, Parsed>;

export interface Note { name: string; args: string; line: number; code: string; }
/** A header or cookie a method reads (in) or writes (out). */
export interface Wire { in: 'header' | 'cookie'; name: string; out: boolean; }
export interface JavaType { name: string; kind: string; line: number; typeParams?: string[]; superclass?: string; members?: { name: string; type: string; annotations: Note[] }[]; annotations: Note[]; supertypes: string[]; constants: Record<string, string>; enums: { name: string; value?: string; line: number }[]; methods: { name: string; line: number; annotations: Note[]; params?: { name: string; type: string; annotations: Note[] }[]; returns?: string; statuses?: string[]; wire?: Wire[] }[]; fields: string[]; }
export interface JavaAccess {
  imports: Record<string, string>; types: JavaType[];
  rules: { patterns: string[]; verb?: string; verdict: string; args: string; line: number; order: number; type: string; code: string }[];
  checks: { method: string; args: string; line: number; code: string }[];
  functional: { verb: string; route: string; line: number; code: string }[];
  calls: { verb: string; url: string; line: number }[];
  messages: { sends: boolean; channel: string; line: number; code: string }[];
}
export type Value = string;
export interface Guard { context?: string; name: string; perms: Value[]; public: boolean; line: number; code: string; root?: boolean; hook?: boolean; wraps?: boolean; }
export interface TsRoute { path: string; parent: number; guards: Guard[]; component?: string; lazy?: string; redirect?: boolean; module?: string; layout?: boolean; line: number; code: string; }
export interface TsAccess {
  imports: Record<string, string>; constants: Record<string, string>; declared: { name: string; group: string; line: number; code: string }[];
  routes: TsRoute[]; checks: { name: string; perms: Value[]; line: number; code: string; context?: string }[]; calls: { verb: string; url: string; line: number; code: string; name?: string }[];
  guards: Guard[]; wrappers: Guard[]; handlers: { verb: string; line: number; code: string }[]; exportsDefault: boolean; server: boolean; renders: string[];
}

export interface NodeMark { name: string; args: string[]; inner: string[]; line: number; code: string; }
export interface NodeRoute { router: string; use: boolean; verb: string; path: string; marks: NodeMark[]; children: string[]; line: number; code: string; }
export interface NodeAccess {
  imports: Record<string, string>; routers: string[]; exported: string[]; routes: NodeRoute[]; prefix?: string; versioning?: boolean;
  controllers: { name: string; prefixes: string[]; version?: string; marks: NodeMark[]; methods: { name: string; verb: string; routes: string[]; marks: NodeMark[]; version?: string; line: number }[] }[];
  globalGuards: NodeMark[]; composed: Record<string, NodeMark[]>; middleware: { marks: NodeMark[]; targets: string[]; excluded: string[] }[];
  messages: { sends: boolean; channel: string; line: number; code: string }[]; data: { name: string; line: number; fields: string[] }[];
}

export type Level = 'public' | 'authenticated' | 'restricted' | 'denied' | 'unknown';
export interface Proof { label: string; path: string; line: number; code: string; }
export interface Gate { access: Level; perms: string[]; proofs: Proof[]; notes: { key: string; args: string[] }[]; }
export interface Action { name: string; kind: Permission['kind']; label: string; path: string; line: number; code: string; }
export interface Field { name: string; type: string; required?: boolean; fields?: Field[]; }
export interface DocParam extends Field { in: 'path' | 'query' | 'header' | 'cookie'; from?: string; }
export interface Doc { params: DocParam[]; returns: DocParam[]; body?: Field; response?: Field; statuses: string[]; spec?: boolean; }
export interface Route extends Gate { doc?: Doc; area?: string; roles?: string[]; actions?: Action[]; verb: string; route: string; name: string; path: string; line: number; unit: string; }
export interface Call { doc?: Doc; name?: string; service?: string; area?: string; verb: string; url: string; path: string; line: number; access: Level; perms: string[]; target?: string; host?: string; }
export interface Permission { name: string; kind: 'role' | 'authority' | 'scope' | 'permission'; front: number; back: number; uses: (Proof & { side: 'front' | 'back' })[]; }
export interface Shared { name: string; places: { unit: string; path: string; line: number; fields: string[] }[]; differs: string[]; }
export interface Channel { name: string; uses: { unit: string; sends: boolean; path: string; line: number; code: string }[]; }
export interface EntityField { name: string; type: string; required?: boolean; note?: string; }
export interface Entity { name: string; family: string; role: 'entity' | 'request' | 'response' | 'enum' | 'other'; unit: string; path: string; line: number; fields: EntityField[]; extends?: string; source: 'Java' | 'TypeScript' | 'Prisma' | 'OpenAPI'; usedBy: { verb: string; route: string; as: 'request' | 'response' }[]; }
export interface Access { entities: Entity[]; shared: Shared[]; channels: Channel[]; pages: Route[]; endpoints: Route[]; calls: Call[]; permissions: Permission[]; notes: { key: string; args: string[]; path: string; line: number }[]; }
