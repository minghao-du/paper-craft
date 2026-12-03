# paper-craft

[English](README.md)

以论文手稿驱动的智能体开发平台，使用 TypeScript 重写。

paper-craft 将研究想法与实现连接起来：手稿会话将发现转化为范围明确的 issue，自主工作智能体负责实现、测试和审查，尽可能减少人类参与。

本项目的思想、工作流设计和编排模式源自 Erick Matsen 的 [bipartite](https://github.com/matsen/bipartite)（MIT）。paper-craft 以智能体技能（skills）的形式交付这些能力而非命令行工具；TypeScript 带来了共享类型、可测试的技能模块，以及 JavaScript 生态的丰富资源。

在 Codex 或 Antigravity（`agy`）会话中运行 [`pc-orchestrator`](skills/pc-orchestrator/SKILL.md) 即可启动托管工作流。该技能会自动选择当前会话的原生子智能体适配器。实施阶段的执行者需要有权限及可用名额来启动独立审查者。

## 技能

技能仅使用英文。完整的执行指引见[技能目录](skills/)。

使用 [pc-method-trial](skills/pc-method-trial/SKILL.md) 可以试用一种方法、在数据子集上比较候选方法，或将选定的方法用于正式分析。

## 指南

- [双语文档维护](docs/i18n/documentation.zh.md#navigation)

## 状态与许可证

项目处于早期阶段，架构与核心模块正在重写。

采用 MIT，与上游 bipartite 一致。背景介绍见 Matsen 的[工作流文章](https://matsen.group/general/2026/06/06/bipartite.html)。
