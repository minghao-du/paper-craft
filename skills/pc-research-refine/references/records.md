# Run memory

## Open a run

Use the project's persistent checkout for the agent log. Follow its `scratch/AGENTS.md` when present. From that checkout run the bundled [start script](../scripts/start-run.sh) with Bash, using the installed skill directory as `<skill>`.

```sh
bash "<skill>/scripts/start-run.sh"
```

The returned directory is `scratch/research/refine/runs/<run-id>/`. Keep the log and optional recommendations there, outside Git and formal deliverables. If initialization fails, skip access to the runs directory, report the failure, keep notes in the conversation and continue safe independent work. Never force-add files or change project ignore policy.

Read relevant prior `runs/*/refinement-log.md` files as evidence only. Skip symlinks. Match the paper and question, then check source versions, rejected directions, pending work and unresolved risks. Reopen a decision only when the manuscript, evidence, assumptions or constraints materially change. Record the difference. An interrupted attempt retains its original clock, round count and costs.

## Maintain refinement-log.md

Use terse entries for the next agent. Fill the header at startup, append one entry per attempt as it happens and close with the outcome. Use exact paths or batch IDs and omit irrelevant fields. Never put credentials in commands or notes.

```md
# <run-id>
- Scope and limits | <target paper or new draft, question, requested sections, restrictions, start UTC, any hard deadline, approvals>
- Baseline | <checkout, commit, relevant local changes, input versions, prior run>

## <round> · <passage, display or missing argument> · <kept / confirmed / ruled out / reverted / blocked>
- Problem | <what readers could misunderstand or which claim needs checking, source locator>
- Action | <command, environment, job, cost, affected files>
- Check | <what readers can now judge or claim confirmed, counterevidence, independent review, limitations>
- Decision | <reason, what would justify revisiting>

## Close
- Outcome | <draft status, root TeX, build and PDF status, rounds, elapsed, total core-hours, stop reason, original result integrity>
- Pending | <unresolved risks, unverified work, next evidence needed>
```

For zero rounds keep just the header and outcome, plus any risks. Preserve prior runs. Use existing project mechanisms for durable scientific evidence. Keep the run log as the only refinement summary.

## Experiment recommendations

At closeout, screen only candidates encountered during the work. Write `experiment-recommendations.md` only when at least one qualifies. Check completed, active and rejected work for duplicates. Prefer reanalysis, a narrower claim or an honest limitation wherever sufficient.

- **Necessary verification** has no count limit. Include each independent critical gap or confirmed error for which the original scientific question requires new evidence. Disclose serious problems even when no experiment is warranted.
- **Exceptional optional experiment** is limited to one. Require concrete evidence that it could materially change the main conclusion, remove a major submission obstacle or add substantial originality to this paper. Explain why the benefit outweighs cost, risk and delay. Exclude routine extensions, speculative reviewer preferences and work for another study.

For each, give priority, question, triggering evidence and version, why existing data fall short, minimal design, controls, metrics and stopping rule. Explain how plausible outcomes including negative results would affect the paper, what can be claimed without it, and expected compute, time, risks and submission impact. Mark unknowns. Leave execution and planning to the user.

## Skill recommendations

Review actual events once, including early stops. Write `skill-recommendations.md` only for **1–3** high-value, transferable lessons. Name the skill and verified rule location when available, the observed event and round, evidence, cause or labeled hypothesis, minimal change, expected benefit and a check that would demonstrate success. Distinguish a missing rule from noncompliance or a project-specific problem. Include this skill when warranted. Never launch a feedback loop or modify skills.
