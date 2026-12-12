# paper-craft

[简体中文](README.zh.md)

Manuscript-driven agent development platform, rewritten in TypeScript.

paper-craft connects research ideas and implementation: manuscript sessions turn findings into scoped issues, and autonomous workers implement, test, and review them, keeping human involvement as small as possible.

The ideas, workflow design and orchestration patterns originate from Erick Matsen's [bipartite](https://github.com/matsen/bipartite) (MIT). Paper-craft delivers these capabilities as agent skills rather than a CLI tool; TypeScript brings shared types, testable skill modules and access to the JavaScript ecosystem.

Run managed workflows with [`pc-orchestrator`](skills/pc-orchestrator/SKILL.md) inside Codex or Antigravity (`agy`). The skill selects the current session's native subagent adapter automatically. Implementation stages require a worker with permission and capacity to launch independent reviewers.

## Skills
Skills remain English-only. See the [skill directory](skills/) for the complete execution guidance.

Use [pc-method-trial](skills/pc-method-trial/SKILL.md) to try a method, compare candidates on a subset, or adopt a selected method in the formal analysis.

## Guides
- [Bilingual documentation maintenance](docs/i18n/documentation.md#navigation)

## Status and license

The project is in an early stage; architecture and core modules are being rewritten.

MIT, consistent with upstream bipartite. See Matsen's [workflow introduction](https://matsen.group/general/2026/06/06/bipartite.html) for background.
