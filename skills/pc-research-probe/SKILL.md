---
name: pc-research-probe
description: Try a research idea, investigate an anomaly or compare methods informally when the user wants preliminary evidence about whether to pursue a direction.
allowed-tools: Read, Glob, Grep, Bash, Write, Edit, Skill, Agent
---

# /pc-research-probe

Start from the user's question or a selected idea in the conversation. A request to try it authorizes exploration within that scope. If several ideas are in play and the selection is unclear, clarify which to try. No prior skill, Issue or formal workflow is required.

## Give each idea its own workspace

Follow the [project path contract](../pc-config/templates/project-paths.md). Read project guidance and any `.paper-craft/compute.md` before running commands. Use the persistent project root, outside disposable worktrees. Create `_ignore/research-probes/<idea>/` with a descriptive single directory name. Resume the same idea there after checking its notes. Give unrelated ideas and independent discoveries distinct directories. Preserve previous work on name collisions.

Keep **all** probe code, notes, plots, results, temporary files, caches and logs inside the idea directory. Before writing, check Git exclusion where applicable and resolve all destinations, including those of subprocesses and tools that write beside inputs. Use project data, code and upstream artifacts read-only. Redirect incidental writes or isolate a copy. If isolation is unavailable, explain the limitation before writing. Keep private materials out of formal artifact delivery and Git.

On a remote backend, use the configured route and platform procedures only where policy permits an isolated private directory at the same relative path. Normal workspace staging excludes `_ignore/`. Never widen its manifest or fall back to unauthorized local computation. If no compliant route exists, continue with available evidence and report the execution gap.

## Follow the evidence

### Use the project stack

Before writing or running code, inspect the guidance that applies to the project and target path, including `AGENTS.md`, `CLAUDE.md` and `.paper-craft/compute.md`. Then inspect project manifests, lock files, runner or task configuration, source roots and reusable project code. Use the project-declared launcher and environment first. When no target code exists yet, use those declarations and source roots to choose the language and tool.

Choose an available language and off-the-shelf tool that fit the target code and question. When several choices fit, use the smallest existing project-supported tool that can produce the needed signal. If the project stack is ambiguous and the choice could affect the conclusion, ask the user. Record the language and tool, executable version or commit, environment or route, and rationale in `NOTES.md`.

Use another language or tool only for a necessary capability, an existing project dependency, or a compliant configured route, and record the reason. Run through the declared project environment and route. If the needed capability is unavailable or conflicts with compute policy, gather non-code evidence when possible, record the execution gap in `NOTES.md`, and report the blocker instead of switching silently.

Identify the uncertainty that matters and what would count for or against the idea. Choose an informative approach freely. Existing results, a derivation, an estimate or [literature retrieval](../pc-retrieval/SKILL.md#scope-contract) may suffice. For retrieval, pass the project directory and any user restrictions. Default to `local-global`. Expand only with user approval. When useful, write temporary code, draw plots, sample data, simulate, or compare candidates on comparable inputs.

Apply [experiment execution](../lib/experiment-execution.md) within the private workspace and size the work to reveal a meaningful signal. Adapt and iterate autonomously within a moderate **cumulative** budget, including retries and side findings. Before substantial computation, present estimated cost, time, resources and expected information gain and wait for user approval. Respect any stricter project limits.

Check for simpler explanations and contrary evidence. Account for missing or failed cases that could distort the comparison. Follow a relevant surprise briefly within budget. Stop once the evidence supports a decision, a blocker prevents interpretation, further exploration adds little, or the next step needs formal study.

## Leave a short record

Create or update each idea's `NOTES.md` even for negative or inconclusive outcomes. In free form, capture the question, what you tried, what you saw and whether to continue and why. Include the language and tool, executable version or commit, environment or route, rationale, and any fallback or execution gap. Mention choices such as subset selection or repeated tuning that could bias the result. Leave files in place until the user requests cleanup. No run numbering, manifest, README or formal engineering gates are required.

Report the result, limits, unexpected findings, recommendation and notes path in the user's language. Separate technical feasibility from a preliminary scientific signal. Distinguish implementation trouble, inadequate data, an unsuitable method and evidence against the hypothesis. An inconclusive result is valid. Exploratory findings alone cannot confirm a hypothesis.

Stop here. Leave official analysis, Issues and research state unchanged. Only the user chooses to revisit [opportunities](../pc-research-opportunities/SKILL.md) or pursue [formal design](../pc-research-ideas/SKILL.md).
