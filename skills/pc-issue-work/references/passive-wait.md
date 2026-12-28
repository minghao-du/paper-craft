# Passive wait

Use the current host and advertised tool schemas to wait for the deadline and operations selected in [Step 3](../SKILL.md#step-3-in-flight-execution-and-passive-first-waiting). Keep wait handles transient. Return control to Step 3 for due checks, matching events, plan changes or inability to wait. A wake alone establishes no job outcome.

## Choose a wait

Call native tools directly when available. Keep the worker reachable for human steering. Prefer a completion event or handle tied to the exact operation. A launcher or subagent notification cannot observe a detached job. For timed checks, use an event wait only if it can also wake by the earliest deadline. Otherwise use a timed wait.

Immediately before each timed call, recompute `remaining = deadline - now`. If due, skip the wait. Round positive remaining time up to the tool's unit and request the smaller of that duration and the advertised maximum. Split only at tool limits, never for routine progress updates.

- **Antigravity (agy)** — Use one-shot `schedule` with `DurationSeconds`, a `Prompt` identifying the plan and instructing the worker to recheck the deadline and wake reason, and `TimerCondition` set to `never` for time alone or the exact supported native operation ID. Verify the timer is active and will resume this same worker before suspending without a final report.
- **Codex** — Call `clock.sleep` with `duration_ms` in the active turn.
- **Fallback** — Use a passive handle that waits without querying status. Only if necessary and permitted, start one system sleep for the remaining time and await that same handle with the longest applicable timeout. Avoid busy loops and recurring automations. If no safe wait works, surface the missing capability to Step 3.

## Resume safely

Honor human steering on wake. Check the current plan, time and event identity. Retire completed handles. Consume each matching event after one check and ignore repeat notifications for the same completion. On any early return without a new matching event or plan change, continue waiting for the remaining time without probing or moving the deadline.

Reuse a matching active timer. If creation was uncertain, confirm the timer is absent before retrying. Otherwise reuse the verified timer or choose a safe fallback. Never arm a duplicate or suspend on an unconfirmed timer. On replanning, terminal state or replacement, cancel obsolete timers where possible and ignore stale notifications.
