# Architecture Studio

VS Code extension for visual analysis of project architecture: TypeScript, JavaScript and Java with Spring Boot.

## Features
- Identified architecture with reasons and confidence, and the connections between services and external systems.
- Folders and files as a list or as a connected map, with folder documentation (`folder/folder.md`).
- Dependency graph with import counts, validation, insights and a report, each with the evidence beside it.
- Findings shown in the VS Code Problems panel, Spring endpoints and ESLint `import/no-restricted-paths` rules.
- Git changes: unstaged in green, staged in blue.
- English, or Portuguese when VS Code is in Portuguese.
- Everything runs on your machine.

## Build and install
    npm install
    npm test
    npm run package
    code --install-extension architecture-studio-0.11.0.vsix

Then open a project and run **Architecture Studio: Open** from the Command Palette.

## How it works
`src/analyzer.ts` runs in a worker: the TypeScript compiler reads TS/JS and tree-sitter reads Java. Only changed files are parsed again.
`src/extension.ts` handles Git, file watching and opening files. `media/` draws the page.

## Limits
Only what the code and configuration show: endpoints and classes from generated code are not seen. No IntelliJ version yet.

## Credits
File and folder icons from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## License
MIT. Created by Kelvi Pascoal.

Contact: [GitHub](https://github.com/KelviPascoal) | [LinkedIn](https://www.linkedin.com/in/kelvi-pascoal-57a315215/)

## Access and Services

- **Access**: pages, endpoints, API calls and permissions, each with the line that proves it. Read statically from React Router, Next.js, Angular, Vue Router, Spring Security, JAX-RS, OpenAPI, NestJS, Express, Fastify and Koa. What cannot be proven is shown as *Not determined*, never as public. Rules kept in a database, a gateway or custom filters, Angular template checks and Kotlin are not read.
- **Services**: calls between services, Kafka/RabbitMQ/JMS topics, micro front-end remotes and objects repeated across services, drawn as a map.
- Custom guard names: `.architecture-studio.json` at the root, `{"guards": ["MyGuard"]}`.

## Several repositories together

Put the repositories in one folder (or a multi-root workspace) and open it. Links come from module federation (remotes, exposed modules and `import('remote/module')`), internal libraries and their versions, addresses, ports and proxies written in code and configuration, `.env.example` files, Feign, gateway routes, queues and docker compose. Real `.env` files are not read. Git worktrees are skipped.
