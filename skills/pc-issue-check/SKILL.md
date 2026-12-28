---
name: pc-issue-check
description: Review an issue draft markdown file for strategic clarity, falsifiable gates, reality-checked references, scope discipline, and handoff completeness, then interactively apply fixes
allowed-tools: Agent, Bash, Read, Edit, Glob, Grep
---

# /pc-issue-check

Review a local GitHub issue draft markdown file (`ISSUE-*.md`) for strategic clarity, falsifiable gates, reality-checked codebase references, scope discipline, and handoff completeness before submission, then interactively apply approved fixes.

```
/pc-issue-check ISSUE-<slug>.md
```

## Task Inputs

1. **Target file path:** Local path to the issue draft (e.g., `ISSUE-<slug>.md`).

> [!IMPORTANT]
> The target file path must be explicitly provided via `$ARGUMENTS` or the task prompt. If no file path is provided, stop and prompt the user to specify one. Never guess or infer paths silently from directory listings.

## Review Procedure

### Step 1: Validate file presence

Read the target file. If the file does not exist or cannot be read, fail fast with a descriptive error message indicating the missing path.

### Step 2: Spawn Review Subagent for repository reality checks

让独立审查子代理分两步审查，始终不提供起草对话或台账。

1. 首次只传去掉 `## Reference` 的草稿正文。子代理先不打开链接或其他文件，按 [issue brief](../lib/issue-brief.md) 的冷启动标准，仅凭正文复述实施和验收方案，并说明各项方法和数值选择为何适用。列出影响实施或验收的具体缺口，包括缺少理由的选择。正文明确授权实现者自行决定的事项属于实现自由度。
2. 收到并保留首次结果后，再提供完整草稿和仓库根目录，执行下列事实核查。如核查发现来源中另有决定实现或验收的要求，也须核对正文是否写全。来源中找到的答案用于建议修订，正文补齐后方可关闭缺口。

The subagent executes the following concrete investigations:
1. **Reference & Symbol Verification**: For every file path, directory, function name, config key, and CLI flag mentioned in the draft:
   - Check existing sources in place using the [reference index](../lib/issue-brief.md#reference-index). Batch remote checks and distinguish planned outputs from missing inputs.
   - Trace CLI flags to their parser definitions and consumers to ensure they exist, parse, and are not dead knobs or defaults.
2. **Code Reuse Check**: Search the existing codebase (`packages/`, `skills/`, scripts, pipelines) for helpers, utilities, or workflows that already solve part of the proposed work. Identify opportunities to simplify the draft and shrink scope.
3. **Duplicate & In-Flight Work Search**:
   - Run `gh issue list --state all --search "<keywords>" --limit 30` using 3–5 key terms from the draft. Flag open duplicates, overlapping parent/child scopes, or closed issues that already solved the deliverable.
   - Run `gh pr list --state open --limit 50` to check for open PRs touching the same components or files.
4. **Cost & Complexity Arithmetic**: For any algorithmic complexity claims (e.g., $O(N \log N)$), memory bounds, or execution runtime claims, check the supporting arithmetic at the proposed scale. Calculate missing or disputed estimates. Flag estimates treated as deadlines, arithmetic discrepancies over 2× and scaling cliffs.
5. **Decision rationale**: Apply the [decision rationale](../lib/issue-brief.md#decision-rationale) to the full draft, including consequential defaults found in referenced configurations or tools. For each choice, check what the cited passage actually supports or trace the stated derivation. Flag missing grounds, citations that support only part of a claim, and specialized methods whose stated requirement the common method already meets.

The subagent returns a consolidated fact-check report citing exact file paths, lines, and commands executed.

### Step 3: Evaluate Core Quality Dimensions

Using the draft content and the subagent's fact report, evaluate the draft across 6 core dimensions:

#### 1. Goal Clarity
- **Objective vs. Strategy**: Does the draft clearly distinguish the core deliverable / objective (what is being achieved) from the search strategy or implementation tactics (how it is achieved)?
- **Crisp Problem Statement**: Is the residual problem or motivation unambiguous, without hand-waving?
- *Flag conflation or vague goals as **CRITICAL**.*

#### 2. Scope Discipline
- **"What this is NOT" / Out of Scope**: Does the draft contain an explicit section defining boundaries and excluded work?
- **Smallest Viable Deliverable**: Does the proposed work contain bloat, premature optimization, or unneeded abstractions that could be cut or deferred? This judges scope, not prose length; context the implementer needs is never bloat.
- *Missing scope boundaries or unneeded complexity flagged as **HIGH**.*

#### 3. Falsifiable Acceptance Gates & Tangible Artifacts
- **Observable Artifacts**: Does the issue specify concrete output artifacts (file paths, schema files, metric tables, figures) rather than abstract progress?
- **Automated Acceptance Commands**: Does each phase or acceptance criterion specify concrete, executable test or validation commands (e.g., CLI command, test file, benchmark run)?
- **No Qualitative Hand-Waving**: Check for words like "fast", "scalable", "robust", "clean". Every adjective must be pinned to a quantitative threshold or binary observable gate.
- *Unfalsifiable gates or missing validation commands flagged as **CRITICAL**; missing quantitative thresholds flagged as **HIGH**.*

#### 4. Reality Check & References
- **Grounding in Codebase**: Verify that referenced integration points align with the subagent's findings.
- **Duplicate Collision**: Address any overlapping issues or open PRs identified by the subagent.
- *Referencing non-existent files/flags or unreadable `## Reference` paths flagged as **HIGH**; unaddressed duplicate issues flagged as **HIGH**.*

#### 5. Handoff Completeness
- **Cold Read**: Turn each cold-read gap into a finding with the missing decision, constraint, or fact as its fix. *Gaps that would stop implementation flagged as **CRITICAL**; gaps that would change design or acceptance flagged as **HIGH**.*
- **Ledger Coverage**: When this review runs in the conversation that produced the draft, compare the draft against the discussion ledger from `/pc-issue-next` or, without one, against the conversation itself. *Each missing decision, constraint, or rejected alternative flagged as **CRITICAL**.*
- **Required Sections**: Every required section of the [issue brief](../lib/issue-brief.md) is present, with `None.` where empty. *Missing sections flagged as **HIGH**.*

#### 6. Format & Markdown Discipline
- **Title Extraction**: Top-level `# <Title>` in imperative mood.
- **Single-Line Paragraphs**: No hard-wrapped lines inside paragraphs or bullet points (paragraphs written on a single line so GitHub's renderer wraps cleanly).
- **Robot Indicator**: Acknowledge robot emoji 🤖 as first character of body if present per project conventions.
- *Hard-wrapping or structural formatting defects flagged as **MEDIUM**; minor wording nits as **LOW**.*

### Step 4: Display Numbered Findings to User

Order all identified issues by severity: **CRITICAL ➔ HIGH ➔ MEDIUM ➔ LOW**.
Assign a single sequential number (`#1`, `#2`, ... `#[N]`) across all categories so the user can easily reference them.

Format the output for immediate user review:

```markdown
### Issue Draft Quality Review: `<file>`

Found [N] item(s) to address:

#### 1. [CRITICAL] <Title>
- **Problem**: <One-sentence summary of the flaw>
- **Quote**: `<Quoted snippet from draft>`
- **Suggested Fix**:
  ```markdown
  <Concrete replacement text>
  ```

#### 2. [HIGH] <Title>
- **Problem**: <One-sentence summary>
- **Quote**: `<Quoted snippet>`
- **Suggested Fix**:
  ```markdown
  <Concrete replacement text>
  ```

...
```

If **0 issues** are found, report:
```markdown
✅ **Draft Passed All Gates**: The draft satisfies all strategic clarity, falsifiable acceptance, handoff completeness, and format requirements.
Ready to submit via `/pc-issue-file <file>`.
```
Halt execution if passed.

### Step 5: Wait for User Reply and Apply Fixes

If issues were found, **stop and wait for the user's instructions**. Do not apply edits prematurely.

Handle user responses:
- **"全部修复" / "All" / "Approve all"**: Apply all suggested fixes sequentially to the draft file.
- **Selective approval (e.g., "修复 1, 3")**: Apply only the approved subset of fixes.
- **Custom instruction (e.g., "第 2 条按这样改...")**: Incorporate the user's customized text for the specified items.

Apply approved edits in place using the `Edit` tool:
- Replace flagged text blocks verbatim with the approved fixes.
- Ensure all revised paragraphs are unwrap-formatted (single long lines without hard line breaks).

### Step 6: Verify and Report Handoff

After modifying the file:
1. Conduct a quick sanity check to confirm the edits applied cleanly without syntax errors or broken headings.
2. Present a concise summary of the changes made.
3. 对修订后的正文重新做冷启动检查。列出尚未解决的实施或验收缺口；全部补齐后再给出发布命令。
   ```bash
   /pc-issue-file <file>
   ```

## Quality Requirements & Completion Criteria

1. **Explicit File Input**: Always requires user-provided file path; halts if missing.
2. **Subagent Grounding**: A dedicated subagent without the drafting conversation performs the cold read and checks references, flags and duplicate risks at their sources.
3. **Sequential Numbering**: All findings across all severities are sequentially numbered (`#1` to `#[N]`) for frictionless human steering.
4. **Human-Controlled Fixes**: Edits to the draft file are applied only after explicit user confirmation or instructions.
5. **Decoupled Handoff**: The skill repairs and polishes the draft; submission is cleanly handed off to `/pc-issue-file`.
