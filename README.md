# paper-craft

[简体中文](README.zh.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pc-dark.svg">
    <img src="docs/assets/pc.svg" width="310" alt="paper-craft">
  </picture>
</p>

**Manuscript-driven research with AI agents.**

What evidence would make you revise a claim in your manuscript? Use paper-craft to explore that question in the literature, turn a proposed experiment into a GitHub issue, and have agents implement and verify the analysis. Bring the results back to the manuscript and decide what to investigate next.

<img src="docs/assets/workflow.svg" alt="From literature and a hypothesis to a GitHub issue, a verified experiment, and a revised manuscript. New findings raise new questions." width="100%">

## Design philosophy

**Skills first, scripts for determinism.**

Skills guide agents as they weigh evidence and interpret results. Wherever the rules are clear, skills call scripts to validate inputs, track workflow state, and check pull requests before merging. These steps are repeatable and easy to test.

## Capabilities

| What you want to do | Skills to call |
| --- | --- |
| Set up or audit a research project | [pc-config](skills/pc-config/SKILL.md) |
| Organize papers and curate domain knowledge | [pc-papers](skills/pc-papers/SKILL.md), [pc-knowledge](skills/pc-knowledge/SKILL.md) |
| Find evidence or check a claim | [pc-retrieval](skills/pc-retrieval/SKILL.md) |
| Check whether the evidence suffices and which experiments are essential | [pc-research-check](skills/pc-research-check/SKILL.md) |
| Iteratively improve a manuscript's argument, check its claims and draft missing sections from existing evidence | [pc-research-refine](skills/pc-research-refine/SKILL.md) |
| Decide what is worth doing next or try an idea | [pc-research-opportunities](skills/pc-research-opportunities/SKILL.md), [pc-research-probe](skills/pc-research-probe/SKILL.md) |
| Challenge an idea and plan a study | [pc-research-ideas](skills/pc-research-ideas/SKILL.md), [pc-research-plan](skills/pc-research-plan/SKILL.md) |
| Publish an issue draft and coordinate delivery | [pc-issue-file](skills/pc-issue-file/SKILL.md), [pc-orchestrator](skills/pc-orchestrator/SKILL.md) |
| Find previous project results and explore them interactively | [pc-artifacts](skills/pc-artifacts/SKILL.md), [pc-marimo](skills/pc-marimo/SKILL.md) |
| Prepare figures and tables for a research report or manuscript | [pc-results](skills/pc-results/SKILL.md) |
| Plot results and record findings | [pc-plot](skills/pc-plot/SKILL.md), [pc-research-state](skills/pc-research-state/SKILL.md) |
| Draft and revise a LaTeX paper as research progresses | [pc-manuscript](skills/pc-manuscript/SKILL.md) |

## Quick start

paper-craft is in early development. To install the skills for Codex, use Node.js 22 or later and the pnpm version pinned in [package.json](package.json).

```sh
git clone https://github.com/minghao-du/paper-craft.git
cd paper-craft
pnpm install
bash scripts/setup/link-skills.sh --dest "$HOME/.agents/skills"
```

Keep the checkout in place. The installer links the skills to it. Start a new Codex session in **your research repository** and ask for a read-only audit.

> Use pc-config to audit this repository. Tell me what needs setting up before I run an analysis. Leave all files unchanged.

### Explore a question

Choose the entry point that fits your question. You can assess the work before drafting a manuscript.

> Use pc-research-check to see whether our results support the paper's main claims. If we need more evidence, what is the smallest check that would settle the question? List submission risks and likely reviewer questions separately.

> Use pc-research-opportunities to explore what else is worth doing with our results and project papers. Which ideas belong in a separate study?

> Use pc-research-probe to see whether a few classes account for most of the accuracy gain.

Each idea gets its own files and brief `NOTES.md` under `_ignore/research-probes/<idea>/`. Probing leaves the formal workflow idle. When you want an experiment design, you can start directly from a claim.

> Use pc-research-ideas to examine my claim that adding an attention layer improves accuracy. Based on the selected papers, could the extra parameters explain the gain? Propose a controlled comparison.

### Work from a GitHub issue

For a configured project, give [pc-orchestrator](skills/pc-orchestrator/SKILL.md) the root issue and a goal. Replace the example number with your own.

> Use pc-orchestrator to deliver issue #42. Compare models with and without attention at the same parameter count. Use identical data splits and report the accuracy difference across five random seeds.

The default workflow can open and merge pull requests. Use Codex or Antigravity (`agy`) with GitHub access and enough subagent capacity for workers to launch independent reviewers.

### Write the paper

You can start with a single comparison or an established method. Existing manuscripts keep their own style and build process unless you request a migration. For a new paper, specify a LaTeX template or use your project or personal default. With none selected, the skill starts an article in `manuscript/main.tex`.

> Use pc-manuscript to start a paper in `manuscript/` from the template at `/path/to/tex-template`. Draft the Methods section from this project's analysis scripts.

> Use pc-manuscript to check whether the gain still holds across all five seeds. If it depends on the test conditions, narrow the claim throughout the paper and update the figure.

When you ask for a draft or revision, pc-manuscript checks the evidence, edits the requested sections directly and builds a local PDF. It calls pc-results for missing or outdated figures and tables without changing the research report. It flags evidence gaps in chat. Requests for review or planning alone leave the paper untouched, as do research report updates.

With any template, pc-manuscript reads [writing advice](skills/pc-manuscript/references/writing.md), [English editing tips](skills/pc-manuscript/references/english.md) and [editorial correspondence guidance](skills/pc-manuscript/references/correspondence.md) as needed from the installed version. Updates leave drafts and existing local guides intact. The manuscript builds independently.

To reuse a style across papers, name your style guide in your request or existing user instructions. The [example preferences](skills/pc-manuscript/references/author-preferences.example.md) are opt-in. Your current request, journal requirements and team agreements take priority.

> Use pc-manuscript's author-preferences.example.md for the English prose in this paper. Keep the publisher's figure style.

### Refine the manuscript

> Use pc-research-refine to check whether the abstract's claim of a consistent gain holds within each site. Revise the argument and figure wherever the evidence warrants it. Stop within 30 minutes.

Run `/pc-research-refine` without a brief to work through the whole paper. It checks claims against the underlying evidence, looks for overlooked results and revises the argument, prose and displays together. With no draft, it uses pc-manuscript to write as much of a first draft as the evidence supports. It returns the revised sources and current PDF. If the build environment is incomplete, it keeps verified sources and identifies what remains unchecked.

Refinement stops when no worthwhile work remains within scope. At 60 minutes including queue time, it reviews progress and can continue without interrupting active work. It honors user and project deadlines and asks before exceeding 20 rounds or 10 CPU core-hours per task. The agent log and any experiment or skill recommendations stay outside Git under `scratch/research/refine/runs/<run-id>/`.

For contributors, see [Bilingual documentation maintenance](docs/i18n/documentation.md#navigation).

## Acknowledgements

The manuscript-driven workflow draws on Erick Matsen’s [bipartite](https://github.com/matsen/bipartite) and his [workflow introduction](https://matsen.group/general/2026/06/06/bipartite.html).

## License

MIT.
