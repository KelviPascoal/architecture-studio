import type { Connection, Evidence, Unit } from './types';

/** Only what a configuration or build file states is turned into a connection. */
export interface ConfigFile { path: string; unit: string; text: string; }

/** Hosts that appear in licences, schemas and docs, not in runtime calls. */
export const DOCUMENTATION = /(^|\.)(w3\.org|apache\.org|github\.com|swagger\.io|spring\.io|opensource\.org|example\.(com|org)|json-schema\.org)$/;

const BROKERS: [RegExp, string][] = [
  [/jdbc:(\w+)/, ''], [/r2dbc:(\w+)/, ''], [/mongodb(\+srv)?:\/\//, 'MongoDB'], [/amqps?:\/\/|^\s*rabbitmq:/, 'RabbitMQ'],
  [/bootstrap-servers/, 'Kafka'], [/redis:\/\/|^\s*redis:/, 'Redis'],
];
const DRIVERS: [RegExp, string][] = [
  [/mysql-connector/, 'MySQL'], [/<artifactId>postgresql<|org\.postgresql:postgresql/, 'PostgreSQL'], [/mariadb-java-client/, 'MariaDB'], [/ojdbc/, 'Oracle'], [/mssql-jdbc/, 'SQL Server'],
  [/starter-data-mongodb/, 'MongoDB'], [/starter-data-redis/, 'Redis'], [/starter-amqp/, 'RabbitMQ'], [/spring-kafka|starter-kafka/, 'Kafka'], [/starter-model-openai|openai-spring-boot/, 'OpenAI'],
];

/** Reads spring.application.name line by line; a single regex over YAML can backtrack without end. */
export function applicationName(text: string): string | undefined {
  const flat = text.match(/^\s*spring\.application\.name\s*[=:]\s*["']?([\w.-]+)/m);
  if (flat) return flat[1];
  const path: { indent: number; key: string }[] = [];
  for (const row of text.split('\n')) {
    const m = row.match(/^( *)([\w.-]+):\s*(.*)$/);
    if (!m) continue;
    while (path.length && path[path.length - 1].indent >= m[1].length) path.pop();
    path.push({ indent: m[1].length, key: m[2] });
    if (path.map(p => p.key).join('.') === 'spring.application.name') return m[3].match(/^["']?([\w.-]+)/)?.[1];
  }
  return;
}

export function fromConfig(file: ConfigFile, unitNames: Map<string, string>): Connection[] {
  const out: Connection[] = [];
  const build = /pom\.xml$|\.gradle(\.kts)?$/.test(file.path);
  file.text.split('\n').forEach((row, i) => {
    const evidence: Evidence = { path: file.path, line: i + 1, code: row.trim().slice(0, 200) };
    if (/^\s*(#|<!--)/.test(row)) return;
    if (build) {
      for (const [re, name] of DRIVERS) if (re.test(row)) out.push({ from: file.unit, to: name, toUnit: false, type: 'library', confidence: 'probable', evidence });
      return;
    }
    for (const [re, name] of BROKERS) {
      const m = row.match(re);
      if (m) out.push({ from: file.unit, to: name || ({ h2: 'H2', hsqldb: 'HSQLDB', mysql: 'MySQL', postgresql: 'PostgreSQL' } as Record<string, string>)[m[1]] || m[1], toUnit: false, type: name && !/Mongo|Redis/.test(name) ? 'messaging' : 'database', confidence: 'external', evidence });
    }
    const url = row.match(/(lb|https?):\/\/([\w.-]+)/);
    if (url && !DOCUMENTATION.test(url[2])) out.push(connectionTo(file.unit, url[1], url[2], unitNames, evidence));
  });
  return out;
}

export function connectionTo(from: string, scheme: string, host: string, unitNames: Map<string, string>, evidence: Evidence): Connection {
  const unit = unitNames.get(host.toLowerCase());
  const type = scheme === 'lb' ? 'load-balanced HTTP' : scheme === 'feign' ? 'Feign' : 'HTTP';
  if (unit) return { from, to: unit, toUnit: true, type, confidence: 'identified', evidence };
  if (/^(localhost|127\.|0\.0\.0\.0)/.test(host)) return { from, to: host, toUnit: false, type, confidence: 'unknown', evidence };
  return { from, to: host, toUnit: false, type, confidence: scheme === 'lb' || scheme === 'feign' ? 'unknown' : 'external', evidence };
}

export function classify(units: Unit[], connections: Connection[], featurePackages: boolean, modulith: boolean) {
  const apps = units.filter(u => u.app);
  const spring = apps.filter(u => u.kind === 'spring');
  const between = connections.filter(c => c.toUnit && c.from !== c.to && !/library/.test(c.type));
  const reason = (key: string, ...args: (string | number)[]) => ({ key, args: args.map(String) });
  if (spring.length > 1) {
    return between.length
      ? { type: 'Microservices', confidence: 'high' as const, reasons: [reason('{0} Spring Boot applications with their own entry point', spring.length), reason('{0} connections between them found in code or configuration', between.length)] }
      : { type: 'Multiple applications', confidence: 'medium' as const, reasons: [reason('{0} Spring Boot applications with their own entry point', spring.length), reason('No connection between them was found')] };
  }
  if (spring.length === 1) {
    const type = modulith || featurePackages ? 'Modular monolith' : 'Monolith';
    return { type, confidence: modulith || !featurePackages ? 'high' as const : 'medium' as const, reasons: [reason('One Spring Boot application'), reason(modulith ? 'Spring Modulith is declared' : featurePackages ? 'Packages are organized by feature' : 'Packages are organized by technical layer')] };
  }
  const federated = connections.filter(c => c.type === 'module federation');
  if (federated.length) return { type: 'Micro front-ends', confidence: 'high' as const, reasons: [reason('{0} applications found', apps.length), reason('{0} module federation links declared in configuration', federated.length)] };
  if (apps.length > 1) return { type: 'Monorepo with several applications', confidence: 'medium' as const, reasons: [reason('{0} applications found', apps.length)] };
  if (apps.length === 1 || units.length === 1) return { type: 'Single application', confidence: 'medium' as const, reasons: [reason('One application found')] };
  return { type: 'Not identified', confidence: 'low' as const, reasons: [reason('No build file or entry point found')] };
}
