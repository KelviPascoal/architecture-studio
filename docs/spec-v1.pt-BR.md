# ARCHITECTURE STUDIO — IMPLEMENTAÇÃO DA V1: REPOSITORY E WORKSPACE ANALYSIS

## 1. Contexto do projeto

Estamos desenvolvendo uma extensão para Visual Studio Code chamada **Architecture Studio**.

O objetivo é criar uma ferramenta visual capaz de analisar projetos de software, compreender sua estrutura, identificar padrões arquiteturais, mapear dependências e apresentar possíveis problemas de organização e arquitetura.

A ferramenta deve ajudar desenvolvedores a entenderem projetos existentes, identificarem como seus módulos se relacionam e verificarem se a arquitetura implementada está coerente.

A V1 precisa ter um escopo controlado. Não queremos tentar mapear toda a infraestrutura de uma aplicação nem descobrir serviços externos que não estejam representados no código ou nos arquivos disponíveis.

**Princípio fundamental: o Architecture Studio só deve apresentar como fato aquilo que consegue comprovar por meio dos arquivos analisados.**

Não invente conexões, dependências ou componentes arquiteturais.

---

## 2. Objetivo desta implementação

Implementar a capacidade de analisar:

1. Um único projeto ou repositório.
2. Um workspace contendo múltiplos projetos.
3. Aplicações monolíticas.
4. Estruturas compostas por múltiplos microsserviços.
5. Dependências internas entre arquivos, classes e módulos.
6. Comunicação entre projetos, quando houver evidências no código.
7. Integrações externas identificáveis no repositório.

O sistema deve adaptar sua análise à estrutura disponível no workspace.

Não deve exigir que o usuário informe manualmente se está analisando um monolito ou microsserviços. Deve tentar identificar a organização com base nas evidências encontradas.

---

## 3. Dois níveis de análise

A implementação deve separar conceitualmente dois níveis de análise.

### 3.1 Repository Analysis

Responsável por analisar um projeto individual.

Deve identificar:

- Estrutura de diretórios e arquivos.
- Linguagens utilizadas.
- Frameworks e tecnologias identificáveis.
- Classes, interfaces, funções e módulos.
- Imports e dependências.
- Relações entre componentes.
- Camadas arquiteturais.
- Organização por funcionalidades.
- Padrões arquiteturais identificáveis.
- Dependências circulares.
- Possíveis violações das regras arquiteturais.
- Arquivos e componentes suspeitos de estarem fora do padrão predominante.

Exemplo:

```text
user-service/
├── src/
│   ├── controller/
│   ├── service/
│   ├── repository/
│   ├── model/
│   └── dto/
├── pom.xml
└── README.md
```

O sistema deve conseguir identificar evidências de uma organização em camadas.

Não deve assumir automaticamente que qualquer pasta chamada `service` representa uma camada de serviço. Deve considerar o conteúdo, imports, responsabilidades e relações entre os componentes.

### 3.2 Workspace Analysis

Responsável por analisar múltiplos projetos disponíveis dentro da pasta aberta no VS Code.

Exemplo:

```text
my-platform/
├── api-gateway/
│   ├── package.json
│   └── src/
├── user-service/
│   ├── pom.xml
│   └── src/
├── payment-service/
│   ├── pom.xml
│   └── src/
├── notification-service/
│   ├── package.json
│   └── src/
└── docker-compose.yml
```

O sistema deve:

- Identificar os projetos independentes.
- Identificar suas respectivas linguagens e tecnologias.
- Identificar seus pontos de entrada, quando possível.
- Reconhecer possíveis microsserviços.
- Procurar evidências de comunicação entre os projetos.
- Identificar dependências compartilhadas.
- Analisar configurações de execução e infraestrutura presentes no repositório.
- Construir uma visão geral do workspace.

A análise deve ser capaz de reconhecer projetos Java/Spring Boot, Node.js/NestJS/Express e outros projetos suportados pelos analisadores implementados.

Não assumir que cada diretório representa um serviço independente.

---

## 4. Identificação de monolitos e microsserviços

Essa é uma das principais funcionalidades da V1.

### 4.1 Identificação de monolito

O sistema deve procurar evidências de que diferentes funcionalidades e módulos fazem parte de uma única aplicação.

Exemplos de evidências:

- Um único projeto executável.
- Um único ponto de entrada principal.
- Múltiplos módulos internos.
- Dependências compartilhadas dentro da mesma aplicação.
- Organização interna por camadas ou funcionalidades.
- Ausência de evidências suficientes de aplicações independentes.

O sistema deve conseguir identificar um monolito organizado por camadas ou por funcionalidades.

Importante: organização por funcionalidades não significa automaticamente microsserviços.

### 4.2 Identificação de microsserviços

O sistema deve procurar evidências de múltiplas aplicações independentes.

Exemplos:

- Projetos com `pom.xml` próprios.
- Projetos com `package.json` próprios.
- Aplicações com pontos de entrada independentes.
- Configurações de execução separadas.
- Dependências independentes.
- Dockerfiles individuais.
- Serviços definidos em Docker Compose.
- Chamadas HTTP entre aplicações.
- Comunicação por mensageria identificável no código.

O sistema deve conseguir diferenciar:

- Múltiplos projetos dentro do workspace.
- Múltiplas aplicações independentes.
- Um monolito modular.
- Uma possível arquitetura de microsserviços.

Não classificar automaticamente qualquer monorepo como arquitetura de microsserviços.

### 4.3 Classificação com confiança

A identificação arquitetural deve possuir níveis de confiança.

Sugestão:

- Alta: existem evidências consistentes.
- Média: existem algumas evidências, mas faltam confirmações.
- Baixa: a classificação é uma hipótese baseada em sinais limitados.

Exemplo de resultado:

```json
{
  "architectureType": "microservices",
  "confidence": "high",
  "evidence": [
    "multiple-independent-projects",
    "independent-entry-points",
    "http-communication"
  ]
}
```

A classificação deve ser acompanhada das evidências que justificaram a conclusão.

---

## 5. Identificação de conexões entre projetos

O sistema deve identificar conexões apenas quando existirem evidências no repositório.

Exemplos de evidências:

- Chamadas HTTP usando URLs ou configurações de serviços.
- Clientes HTTP como Axios, Fetch, WebClient e RestClient.
- Configurações de endpoints.
- Integrações por Kafka ou RabbitMQ, quando identificáveis no código.
- Imports de bibliotecas compartilhadas.
- Referências a módulos locais.
- Configurações de comunicação presentes em Docker Compose.

Exemplo:

```text
API Gateway
    |
    | HTTP identificado
    v
User Service
```

Se o `api-gateway` possuir código que chama um endpoint configurado para o `user-service`, o sistema poderá representar essa conexão.

Entretanto, deve diferenciar:

**Conexão identificada**

Existe evidência concreta de comunicação.

**Conexão provável**

Existe uma referência ou configuração que sugere comunicação, mas não foi possível confirmar o fluxo.

**Dependência externa**

Existe uma integração com uma tecnologia ou serviço que não faz parte do workspace.

**Conexão desconhecida**

Não existem evidências suficientes.

Nunca desenhar conexões apenas porque os nomes dos projetos sugerem uma relação.

Não presumir que um serviço utiliza outro apenas porque ambos aparecem no mesmo Docker Compose.

---

## 6. Tratamento de integrações externas

A V1 não deve tentar descobrir ou reconstruir toda a infraestrutura externa da aplicação.

Exemplo:

```java
@Service
public class StorageService {

    private final S3Client s3Client;

}
```

O sistema pode identificar uma integração com AWS S3 a partir das dependências e do código.

Entretanto, não deve afirmar que encontrou:

- Um bucket específico.
- Uma região específica.
- Uma infraestrutura completa.
- Uma conexão de rede funcional.
- Uma arquitetura AWS completa.

Apenas apresentar algo como:

```text
StorageService
    |
    v
AWS S3

Status: Integração identificada no código.
Infraestrutura externa: Não analisada.
```

Aplicar a mesma lógica para PostgreSQL, Redis, Kafka, RabbitMQ, serviços externos e outras integrações.

Não implementar descoberta de infraestrutura cloud nesta versão.

---

## 7. Representação visual

As views existentes do Architecture Studio devem continuar funcionando e consumir os mesmos dados da análise.

Não criar visualizações independentes com motores de análise duplicados.

### 7.1 Structure View

Deve mostrar a estrutura de diretórios e arquivos.

Funcionalidades:

- Navegação hierárquica.
- Expandir e recolher diretórios.
- Identificar projetos dentro do workspace.
- Identificar arquivos relevantes para arquitetura.
- Mostrar badges de conformidade.
- Mostrar arquivos suspeitos.
- Destacar violações identificadas.
- Permitir ativar e desativar overlays.

Exemplos de overlays:

- Arquitetura.
- Dependências.
- Testes.
- Configurações.
- Problemas encontrados.

### 7.2 Dependency Graph

Deve representar dependências entre classes, arquivos, módulos e projetos.

Utilizar cores de maneira consistente:

- Verde: dependência permitida.
- Vermelho: dependência proibida ou violação.
- Amarelo: dependência suspeita ou não classificada.
- Azul: relação identificada.
- Cinza: relação sem classificação.

As relações devem possuir informações sobre sua origem e evidência.

Permitir selecionar um componente para visualizar:

- Quem depende dele.
- Quais são suas dependências.
- Quais arquivos o utilizam.
- Quais relações foram identificadas.
- Quais regras estão sendo violadas.

### 7.3 Architecture View

Deve mostrar uma visão mais ampla da arquitetura.

Quando possível, representar:

- Aplicação monolítica.
- Módulos internos.
- Camadas.
- Domínios.
- Projetos independentes.
- Microsserviços.
- Comunicação entre aplicações.
- Integrações externas identificadas.

A visualização deve se adaptar ao tipo de projeto analisado.

Para um monolito, priorizar a representação dos módulos e camadas internas.

Para microsserviços, priorizar a representação dos projetos e suas relações.

Não misturar dependências internas de classes com comunicação entre aplicações no mesmo nível visual sem deixar clara a diferença.

### 7.4 Validation View

Mostrar:

- Problemas encontrados.
- Violações arquiteturais.
- Dependências inesperadas.
- Ciclos.
- Inconsistências.
- Componentes fora do padrão predominante.
- Informações não verificáveis.

Cada diagnóstico deve indicar arquivo, localização, severidade, evidência e explicação.

### 7.5 Insights View

Mostrar métricas como:

- Quantidade de projetos.
- Quantidade de arquivos.
- Quantidade de módulos.
- Quantidade de classes.
- Quantidade de dependências.
- Quantidade de ciclos.
- Quantidade de integrações externas identificadas.
- Distribuição das dependências entre módulos.
- Indicadores de acoplamento.

As métricas devem ser calculadas a partir dos dados disponíveis.

Não apresentar números estimados como se fossem resultados reais.

---

## 8. Engine de análise e modelo compartilhado

A análise deve ser centralizada.

Todas as views devem consumir um modelo único chamado `ArchitectureSnapshot`.

Sugestão de estrutura:

```typescript
interface ArchitectureSnapshot {
  workspace: WorkspaceInfo;

  projects: ProjectInfo[];

  components: ArchitectureComponent[];

  relations: ArchitectureRelation[];

  architecture: ArchitectureClassification[];

  diagnostics: ArchitectureDiagnostic[];

  integrations: ExternalIntegration[];

  metrics: ArchitectureMetrics[];

  analyzedAt: string;
}
```

Exemplo de projeto:

```typescript
interface ProjectInfo {
  id: string;
  name: string;
  rootPath: string;
  language: string[];
  frameworks: string[];
  projectType:
    | "application"
    | "library"
    | "unknown";

  architectureType:
    | "monolith"
    | "microservice"
    | "library"
    | "unknown";

  confidence: "high" | "medium" | "low";

  evidence: string[];
}
```

Exemplo de relação:

```typescript
interface ArchitectureRelation {
  id: string;

  sourceId: string;
  targetId: string;

  type:
    | "import"
    | "http"
    | "messaging"
    | "module"
    | "external";

  confidence: "high" | "medium" | "low";

  evidence: {
    filePath: string;
    line?: number;
    description: string;
  }[];
}
```

Essas interfaces são sugestões iniciais. Analise o código existente e adapte-as de forma coerente, sem duplicar estruturas ou criar abstrações desnecessárias.

O snapshot deve ser reutilizável por todas as views e permitir futuras funcionalidades como exportação, relatórios e análise incremental.

---

## 9. Processo de análise

A análise deve ser iniciada manualmente pelo usuário.

Adicionar ou preservar um botão:

**Analyze Project / Analyze Workspace**

Fluxo esperado:

1. Usuário abre um projeto ou workspace no VS Code.
2. Clica em Analyze.
3. O scanner identifica arquivos e diretórios.
4. O sistema identifica os projetos existentes.
5. Os analisadores específicos de linguagem processam os arquivos.
6. O resolver identifica dependências.
7. O detector analisa padrões arquiteturais.
8. O mecanismo de regras verifica violações.
9. O sistema monta o `ArchitectureSnapshot`.
10. As views são atualizadas com os resultados.

Mostrar estado de processamento, conclusão e eventuais erros.

A análise automática ao salvar arquivos não é obrigatória na V1 e deve permanecer desativada por padrão.

---

## 10. Tecnologias e analisadores

Preservar a arquitetura tecnológica existente.

Prioridades de suporte:

1. TypeScript.
2. JavaScript.
3. Java.

Para TypeScript e JavaScript, utilizar a TypeScript Compiler API sempre que fizer sentido para análise sintática e resolução de símbolos.

Para Java, avaliar o uso de Java Language Server, integração com recursos do VS Code ou parser especializado.

Não implementar um resolvedor semântico improvisado baseado apenas em expressões regulares.

Quando não for possível resolver uma dependência com segurança, registrar a limitação.

A arquitetura deve permitir adicionar novos analisadores futuramente sem reescrever o core.

---

## 11. Limitações explícitas da V1

Não implementar agora:

- Descoberta automática de recursos AWS.
- Descoberta de infraestrutura cloud.
- Mapeamento de recursos externos fora do repositório.
- Inspeção de contas cloud.
- Conexões de rede em tempo real.
- Descoberta automática de serviços em execução.
- Análise de múltiplos repositórios remotos.
- Integração obrigatória com Docker.
- Integração obrigatória com Kubernetes.
- Uso de LLM como dependência do motor de análise.

Arquivos como Docker Compose, Dockerfile e configurações de infraestrutura podem ser analisados quando presentes, mas somente como evidências documentais do repositório.

Não expandir o escopo para implementar funcionalidades futuras sem necessidade.

---

## 12. Requisitos de qualidade

- Não quebrar funcionalidades já existentes.
- Reutilizar componentes e serviços existentes.
- Evitar duplicação de lógica.
- Separar core de análise, analisadores de linguagem e interface visual.
- Evitar dependências desnecessárias.
- Garantir que a interface continue responsiva em projetos grandes.
- Considerar cancelamento de análises demoradas.
- Ignorar diretórios como `node_modules`, `target`, `build`, `dist`, `.git` e outros diretórios configurados como excluídos.
- Não analisar arquivos binários.
- Tratar arquivos ausentes ou inválidos sem derrubar toda a análise.
- Não apresentar hipóteses como fatos.
- Preservar evidências e rastreabilidade dos diagnósticos.

Adicionar testes para:

1. Identificação de um projeto individual.
2. Identificação de múltiplos projetos.
3. Identificação de monolito.
4. Identificação de possível arquitetura de microsserviços.
5. Identificação de dependências internas.
6. Identificação de comunicação HTTP entre projetos.
7. Identificação de integrações externas.
8. Ausência de evidências de comunicação.
9. Classificação com diferentes níveis de confiança.
10. Tratamento de projetos parcialmente analisáveis.

---

## 13. Como executar o trabalho

Antes de alterar o código:

1. Analise completamente o repositório atual do Architecture Studio.
2. Entenda a estrutura de diretórios.
3. Identifique as tecnologias utilizadas.
4. Identifique as funcionalidades já implementadas.
5. Identifique as views existentes.
6. Verifique como os dados são compartilhados atualmente.
7. Identifique o que pode ser reutilizado.
8. Identifique possíveis conflitos com a nova implementação.

Não crie uma segunda arquitetura paralela.

Não reescreva o projeto inteiro sem necessidade.

Depois dessa inspeção, apresente um breve diagnóstico do estado atual e um plano de implementação alinhado à arquitetura existente.

Em seguida, implemente as funcionalidades necessárias, mantendo as decisões arquiteturais deste documento.

Não se limite a produzir documentação ou exemplos fictícios: implemente a funcionalidade real no projeto.

Ao concluir:

- Execute os testes.
- Corrija erros encontrados.
- Verifique o funcionamento da extensão no VS Code.
- Explique quais funcionalidades foram implementadas.
- Explique quais limitações permanecem.
- Informe quais arquivos foram criados ou modificados.
- Liste eventuais decisões técnicas que precisem de aprovação.

## Resultado esperado

Uma V1 funcional do Architecture Studio capaz de entender a arquitetura que está representada no repositório aberto no VS Code.

Se o usuário abrir um monolito, a ferramenta deve entender e representar seus módulos e camadas.

Se abrir uma pasta contendo vários microsserviços, deve identificar os projetos e mapear as comunicações que conseguir comprovar.

Se encontrar uma integração com AWS, Kafka, Redis ou outro serviço externo, deve identificá-la quando houver evidências, mas não tentar reconstruir uma infraestrutura que não está disponível.

**O produto deve priorizar precisão, transparência e utilidade, em vez de tentar mostrar uma arquitetura completa baseada em suposições.**