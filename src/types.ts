export interface Issue { level: 'violation' | 'suspect'; key: string; args: string[]; line: number; code: string; rule?: string; }
export interface FileInfo { path: string; module: string; lang: 'ts' | 'java'; role: string; issues: Issue[]; lines: number; test: boolean; usedBy: number; }
export interface Evidence { path: string; line: number; code: string; }
export interface Unit { id: string; name: string; path: string; kind: 'spring' | 'java' | 'node'; app: boolean; evidence?: Evidence; }
export interface Connection { from: string; to: string; toUnit: boolean; type: string; confidence: 'identified' | 'probable' | 'external' | 'unknown'; evidence: Evidence; }
export interface Endpoint { verb: string; route: string; handler: string; path: string; line: number; unit: string; }
export interface Cycle { items: string[]; path: string; packages: boolean; }
export interface Snapshot {
  linkEvidence: Record<string, Evidence>; mentions: Record<string, Evidence>; remotes: (Evidence & { name: string })[]; scopes: string[];
  others: string[]; files: FileInfo[]; docs: { folder: string; path: string; summary: string }[]; imports: number;
  unresolved: { path: string; spec: string; line: number }[]; links: Record<string, number>; suspectLinks: string[];
  externals: string[]; cycles: Cycle[]; units: Unit[]; connections: Connection[]; endpoints: Endpoint[];
  architecture: { type: string; confidence: 'high' | 'medium' | 'low'; reasons: { key: string; args: string[] }[] };
  rules: number; spring: { fieldInjection: number; manyDependencies: { path: string; count: number }[]; controllerEntity: number; modulith: boolean };
}
export interface Root { name: string; path: string; }
export interface Ref { spec: string; line: number; code: string; typeOnly?: boolean; }
export interface Literal { value: string; line: number; code: string; }
export interface Parsed {
  mtime: number; size: number; lines: number; imports: Ref[]; urls: Literal[]; envs: Literal[];
  java?: { pkg: string; name: string; kind: string; annotations: string[]; supertypes: string[]; types: string[];
    injected: string[]; fieldInjection: number; feign: Literal[]; endpoints: { verb: string; route: string; handler: string; line: number }[]; appLine: number };
}
export type Cache = Map<string, Parsed>;
