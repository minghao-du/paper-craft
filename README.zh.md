# paper-craft

[English](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pc-dark.svg">
    <img src="docs/assets/pc.svg" width="310" alt="paper-craft">
  </picture>
</p>

**以论文手稿为起点，与 AI 智能体一起做科研。**

什么样的证据会让你修改论文中的一个论断？用 paper-craft 查阅文献，设计能检验这一论断的实验，再把实验方案写成 GitHub Issue，交给智能体实现并验证。拿到结果后，回到手稿，决定下一步研究什么。

<img src="docs/assets/workflow.zh.svg" alt="从阅读文献、提出假设，到创建 GitHub Issue、执行与验证实验、更新手稿，再从结果中发现新问题。" width="100%">

## 设计理念

**以 Skills 为中心，确定性操作交给脚本。**

哪些证据与问题相关、如何解读结果，这些判断由 Skills 引导智能体完成。对于输入校验、工作流状态记录、合并前的 PR 检查等规则明确的操作，Skills 尽可能调用脚本执行，减少不确定性，方便测试和复现。

## 核心能力

| 你想做什么 | 调用哪些 Skills |
| --- | --- |
| 配置或检查科研项目 | [pc-config](skills/pc-config/SKILL.md) |
| 管理论文，整理领域知识 | [pc-papers](skills/pc-papers/SKILL.md)、[pc-knowledge](skills/pc-knowledge/SKILL.md) |
| 查找证据或核实论断 | [pc-retrieval](skills/pc-retrieval/SKILL.md) |
| 判断证据是否充分、哪些实验必须补做 | [pc-research-check](skills/pc-research-check/SKILL.md) |
| 反复打磨论文论证，核实关键论断，依据已有证据补写缺失章节 | [pc-research-refine](skills/pc-research-refine/SKILL.md) |
| 判断还值得做什么，试探新想法 | [pc-research-opportunities](skills/pc-research-opportunities/SKILL.md)、[pc-research-probe](skills/pc-research-probe/SKILL.md) |
| 推敲研究想法，制定研究计划 | [pc-research-ideas](skills/pc-research-ideas/SKILL.md)、[pc-research-plan](skills/pc-research-plan/SKILL.md) |
| 发布 Issue 草稿，协调任务执行 | [pc-issue-file](skills/pc-issue-file/SKILL.md)、[pc-orchestrator](skills/pc-orchestrator/SKILL.md) |
| 检索已有项目成果并进行交互式探索 | [pc-artifacts](skills/pc-artifacts/SKILL.md)、[pc-marimo](skills/pc-marimo/SKILL.md) |
| 为研究报告或论文制作图表 | [pc-results](skills/pc-results/SKILL.md) |
| 绘制图表，记录研究发现 | [pc-plot](skills/pc-plot/SKILL.md)、[pc-research-state](skills/pc-research-state/SKILL.md) |
| 随研究进展撰写和修订 LaTeX 论文 | [pc-manuscript](skills/pc-manuscript/SKILL.md) |

## 快速开始

paper-craft 仍处于早期开发阶段。以 Codex 为例，安装前请准备 Node.js 22 或更高版本，以及 [package.json](package.json) 中指定版本的 pnpm。

```sh
git clone https://github.com/minghao-du/paper-craft.git
cd paper-craft
pnpm install
bash scripts/setup/link-skills.sh --dest "$HOME/.agents/skills"
```

安装脚本会创建指向源码目录的符号链接，请保留该目录。在自己的科研项目仓库中新开一个 Codex 会话，先做一次只读检查。

> 用 pc-config 检查当前仓库，告诉我开始分析前还需要做哪些配置。请勿修改任何文件。

### 探讨研究问题

根据当前问题任选一个入口。还没写论文也可以先判断已有工作是否充分。

> 用 pc-research-check 判断现有结果能否支撑论文的核心结论。如果证据还不够，最少需要做什么验证才能判断？请分开列出投稿风险和审稿人可能提出的问题。

> 用 pc-research-opportunities 结合现有结果和项目文献，看看还值得做什么。哪些想法更适合另写一篇论文？

> 用 pc-research-probe 试试看，准确率的提升是否集中在少数几个类别？

每个想法的探索文件和简短的 `NOTES.md` 都保存在 `_ignore/research-probes/<idea>/`。探索不会自动启动正式流程。准备设计实验时，可以直接提出具体论断。

> 用 pc-research-ideas 帮我推敲“加入注意力层能提高准确率”这个论断。结合我选的论文，判断参数量增加能否解释这一提升，并设计一组对照实验。

### 从 GitHub Issue 开始执行

项目配置完成后，把根 Issue 和目标交给 [pc-orchestrator](skills/pc-orchestrator/SKILL.md)。使用时请替换示例中的编号。

> 用 pc-orchestrator 完成 Issue #42。在参数量相同的条件下，比较带注意力层和不带注意力层的两个模型。使用相同的数据划分，报告五个随机种子下的准确率差异。

默认工作流可以创建并合并 PR。请在 Codex 或 Antigravity（`agy`）中配置好 GitHub 访问权限，并确保执行任务的智能体有权限和足够的子智能体名额来启动独立审查。

### 撰写论文

有一组可靠的对比结果或已确定的方法，就可以动笔。已有稿件沿用原来的风格和编译方式，除非你明确要求迁移。新稿可以指定 LaTeX 模板，也可以使用项目或个人默认模板。没有指定或默认模板时，技能会在 `manuscript/main.tex` 中创建基础稿件。

> 用 pc-manuscript 从 `/path/to/tex-template` 的模板在 `manuscript/` 新建论文，根据本项目的分析脚本起草方法部分。

> 用 pc-manuscript 核对五个随机种子下是否都有提升。如果提升只出现在特定测试条件下，请收窄全文相关结论，并更新对应的图。

请 pc-manuscript 起草或改稿时，它会先核对证据，直接撰写或修改你指定的部分，并在本地编译 PDF。图表缺失或过期时，它会调用 pc-results 制作所需图表，保留研究报告原样。证据缺口会在对话里指出。仅要求审阅、规划或更新研究报告时，不会改动论文。

无论使用哪种模板，pc-manuscript 都按需读取当前安装版本中的[论文写作建议](skills/pc-manuscript/references/writing.md)、[英文润色技巧](skills/pc-manuscript/references/english.md)和[投稿信与审稿回复指南](skills/pc-manuscript/references/correspondence.md)。更新技能不会改写旧稿或已有的本地指南。稿件仍可独立编译。

要让多篇稿件沿用同一风格，可以在本次请求或已有的用户指令里指定自己的风格资料。[个人偏好示例](skills/pc-manuscript/references/author-preferences.example.md)仅在你明确选用时生效。本次要求、期刊规定和团队约定优先于个人偏好。

> 本文的英文写作请用 pc-manuscript 的 author-preferences.example.md，图表沿用出版社的风格。

### 打磨论文手稿

> 用 pc-research-refine 检查摘要中所说的“一致提升”在各个站点内是否都成立。根据证据修改相关论证和图表，限时 30 分钟。

直接调用 `/pc-research-refine` 会从头到尾打磨整篇论文。它会对照原始证据核实论断，查找遗漏的结果，同步修改论证、行文和图表。尚无手稿时，它会调用 pc-manuscript，在证据允许的范围内尽量写出完整初稿。交付物包括修改后的源稿和最新 PDF。如果编译环境不完整，它会保留已核实的源稿，并说明哪些内容尚未验证。

当指定范围内没有值得继续做的事时，精炼就会停止。运行满 60 分钟（含排队）时会复盘进度，无需中断正在进行的工作即可继续。它遵守你和项目指定的截止时间，超过 20 轮或每项任务 10 个 CPU 核时前需征得你的同意。供智能体读取的运行记录和按需生成的实验或 Skill 改进建议保存在 `scratch/research/refine/runs/<run-id>/`，不纳入 Git。

参与文档维护请参阅[双语文档维护指南](docs/i18n/documentation.zh.md#navigation)。

## 致谢

以论文手稿驱动科研的工作流借鉴了 Erick Matsen 的 [bipartite](https://github.com/matsen/bipartite)，背景可参阅他的[工作流介绍](https://matsen.group/general/2026/06/06/bipartite.html)。

## 许可证

MIT。
