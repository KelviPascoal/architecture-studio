# Architecture Studio

VS Code extension for visual analysis of project architecture.

**Status: design only. No extension code yet.** The images in `docs/screens` are mockups built from public sample projects.

## Requirements
- Show only what the code proves; never invent connections or components.
- Views: Architecture, Structure, Dependency Graph, Validation, Insights, Report, About.
- React/TypeScript and Java Spring Boot first, general support after.
- Keep the diagnostics (for example, imports from another feature) in every view that shows code.
- Git overlay: unstaged changes in green, staged in blue; new and modified are distinct.
- Expand modules to files and open them in the VS Code editor (tab first, modal later).
- Folder docs: `folder/folder.md`, summary on hover, full text on click.
- All UI text in English. Dark and light themes.
- Free, with optional donations (Pix and GitHub Sponsors).
- Light on memory: analyze on demand, off the extension host, cancellable, incremental.

Original V1 spec (Portuguese): `docs/spec-v1.pt-BR.md`. Later decisions above take precedence.

Mockup icons: Material Icon Theme (MIT).
License: not decided yet.
