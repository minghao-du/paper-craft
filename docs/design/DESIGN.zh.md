# paper-craft 设计决策

[English](DESIGN.md)

paper-craft 的技术架构决策。这些选择承载着整个系统——改变它们会产生广泛影响。

## 模块化设计

模块遵循以下原则：

- **正交与低耦合（Orthogonality & Low Coupling）**：尽可能减少模块之间的相互依赖，保持各模块职责独立与正交；避免即使在小接口下仍形成网状纠缠，将单点修改的影响严格限制在模块内部。
- **深模块与高杠杆率（Deep Module & Leverage）**：对外暴露极小的接口表面积（接缝 Seam），在内部封装复杂的实现逻辑与状态；为调用方提供高杠杆率（Leverage），为维护方提供高局部性（Locality），杜绝无实效的浅层透传（Pass-through）。

## 知识与论文检索

两个包都使用 SQLite FTS5 和 BM25 进行词项检索，各自定义可检索字段、排序规则和结果契约。论文检索默认返回文献条目，也可在同一范围内按章节检索 Markdown 原文中的段落。在项目内指定论文可以进一步缩小检索范围。知识检索在选定领域内返回主题，并与主题读取共用 Markdown 解析规则，以定位小节和摘录。

两个库共用查询契约。双引号要求词项按原顺序相邻出现。检索先在选定范围内查找满足所有子句的条目。只有零命中且查询包含多个子句时，才接受命中任一完整子句的条目。各库负责分词，并在确定命中集合后应用结果数量限制。

论文库以文献目录和托管文件为准，知识库以 Markdown 为准。各库在写入时维护自己的派生索引。检索读取索引快照，无需扫描源文件或修复索引。项目成员和领域绑定在查询时限定匹配与排名范围。每条知识命中的小节、摘录和内容摘要值来自同一份快照。

论文文档模型负责维护标题树和原文行号范围。章节索引只收录各章节自身的文本，每段仅收录一次。目录和阅读功能直接使用当前 Markdown，独立于检索索引。即使无法检索，也可展开章节并阅读所有下级章节。章节定位信息仅适用于对应的文档版本。核实原文后，引用时记录论文 ID、Markdown 路径、原文哈希和精确行号。只要原文未变，调整标题解析规则后仍可使用该引用。

通过外部工具编辑或 Git 同步后，使用 [pc-index](../../skills/pc-index/SKILL.md) 或相应库的 `index` 命令同步变化。需要全量重建时加上 `--rebuild`。索引缺失或已知失效时需要显式修复。若源数据提交后索引更新失败，保留已提交的数据并报告修复方法。

## 技能与执行的边界

对于 paper-craft 支持的每项用户任务，用户都应能通过调用技能完成，无需亲自运行 CLI 命令。如果一条或多条 CLI 命令就能完成同一任务，用户也可以直接运行这些命令。选择技能时，由 agent 安排命令的执行顺序、检查结果，并在授权范围内处理可恢复的错误。需要专业判断的任务可以只提供技能入口。

该架构将专业任务知识与流程策略分离。

- **技能**：教导如何完成一项完整的专业任务。专业技能不知道 workflow 或 orchestrator 的存在，不依赖派发 CLI。允许真正需要的其他技能依赖；不包含派发专用模式或流程路由逻辑。专业技能专注于专业协作，不为每个操作新增一个技能。
- **Orchestrator**：负责步骤顺序、执行者选择、结果关联、失败分支和整体完成判断。它理解失败原因以选择后续工作，但不手动复制发现或组装输入字段。

每次 skill 派发都开启新的 agent 对话，包括重复角色和修复尝试。上下文通过明确输入传递，不复用对话。专业 agent 负责领域判断，Orchestrator 负责路由和验收。正常完成的审查可以得出需要修改的结论，正常完成的范围评估也可以发现超出授权的工作。详细证据保存在文件回执中。

技能通过内部脚本与 agent 指令强制执行契约。这些脚本属于技能实现，调用它们仍然是 skill 执行。程序化校验与状态机约束守护着每次派发与回执。运行次数限制、报告修复、范围重新评估和恢复规程由 orchestrator 技能定义。

## 阶段与技能解耦

每个工作流阶段都由 skill 执行。阶段声明需要派发的专业角色，无需包含它的具体实现：

```json
{
  "provider": { "type": "skill", "target": "<skill-name>", "args": [] }
}
```

Orchestrator 根据当前 Codex 或 Antigravity 会话选择适配器。生命周期内核授予启动许可后，适配器启动新的专业 agent，提供执行技能及任务输入信封，并保留执行者标识，用于在本次派发中等待、补全证据和恢复。内核负责启动授权、报告校验和工作流状态。固定辅助操作仍属于 skill 执行。代码存放在 `packages/` 下不构成另一种执行提供者。

## 配置与结构化数据

项目自定义的配置、工作流定义、状态快照、任务输入和执行报告统一使用 JSON。JSONL 仅用于逐条追加的事件或日志，以及需要面向行差异比较与 Git 合并的按键索引文献目录（`refs.jsonl`），每行是一个完整的 JSON 值，不作为配置格式。现有项目自定义 YAML 迁为 JSON，此类文件不再新增 YAML。外部工具要求的格式，包括包管理器文件、平台技能元数据以及下游 Snakemake 或 Conda 文件，遵循相应工具的契约。Markdown 指令和持久回执继续使用 Markdown。

## 任务输入信封

上下文传递完全结构化并基于文件化实现。Orchestrator 从不跨阶段拼接冗长、非结构化的自由文本提示词。在派发任何提供者之前，Orchestrator 将完整的执行上下文固化为 `<receipt_root>/<step_index>-input.json` 处的不可变 JSON 文件。

任务输入信封遵循标准化的 7 块模式（`schema_version: "1.0"`）：

```json
{
  "schema_version": "1.0",
  "task": { "logical_stage": "...", "step_index": 0, "attempt": 1, "root_issue_id": "...", "current_issue_id": "..." },
  "provider": { "type": "skill", "target": "...", "args": [] },
  "environment": { "working_directory": "...", "primary_checkout": "...", "repository": "...", "base_branch": "...", "branch": "...", "commit": "..." },
  "inputs": { "objective": "...", "scope": "...", "acceptance_criteria": [], "predecessor_receipts": [], "parameters": {} },
  "contract": { "receipt_path": "...", "receipt_template": "..." },
  "budgets": { "delivery_attempts_used": 0, "delivery_attempts_max": 3, "replans_used": 0, "replans_max": 2 }
}
```

前序回执提供参考证据。在 `issue_delivery_v1` 策略下，获准重派 `issue_work` 时，内核只检查最近一次已完成的非辅助阶段。若议题和阶段均相同，且执行状态为 `blocked` 或 `failed`，内核将该回执去重纳入 `inputs.predecessor_receipts`，并在保留参数 `inputs.parameters.resume_receipt` 中标明其绝对路径。专业技能从这份回执恢复领域状态，编排器将相关佐证文件留给专业技能处理。

该协议确立了两项运行不变量：

- **标准精简提示词规范（约 15 行）**：派发 LLM 子 agent 时，提示词仅包含所分配的阶段名称、信封、技能和报告的绝对路径、目录绑定指令和 JSON 交接要求。领域上下文、验收标准、前序回执和预算上限均直接从信封文件中读取，消除了提示词漂移。
- **原子写入与环境隔离**：信封与状态文件在 `<receipt_root>` 内通过临时文件、缓冲区刷新、fsync 和原子替换进行安全写入。`<receipt_root>` 位于可丢弃的 Git worktree 外部，以防止在分支切换或 worktree 修剪期间被意外删除。

## 技能内部的确定性步骤

技能指令指导 agent 进行判断、路由和恢复。固定辅助代码执行机械操作，并在运行时校验外部 JSON；TypeScript 类型本身不能校验文件或 agent 输出。

- **Orchestrator 辅助代码（`packages/orchestrator/`）**：由四个高内聚核心模块及轻量 CLI 入口构成：
  - **`run-operations`** 负责有副作用的生命周期编排，覆盖 `init`（含集成 `--require-config` 配置校验）、`dispatch`（在授予启动许可前自动执行基于 `EnvironmentIntent` 的工作空间准备与校验）、`complete`（支持内联传入 `resolve` 标志实现单步结算与路由）、`resolve`（含 `--skip-stage` 检查与 `finish` 时基于检查点执行的 `closeTree` + `cleanup`）以及 `inspect`。
  - **`workflow-policy`** 保持严格纯函数语义（零文件系统、Git 或 GitHub I/O），负责交付序列构造、阶段定义校验、`EnvironmentIntent` 推导、`GateDisposition`（`mandatory` 与 `discretionary`）求值、完成策略、重试/重规划预算及验收证据检查。
  - **Protocol**：负责信封与报告的结构定义、模式版本、纯结构校验与传输解析，不包含文件系统访问。
  - **RunStore**：负责运行目录文件布局、原子提交（状态与信封）及通过 pending commit 记录进行中断恢复。
  - **CLI（`cli.ts`、`envelope-cli.ts`）**：负责参数解析、输入媒介处理与终端输出格式化，不承载交付规则，不直接修改底层文件。
- **工作空间与配置辅助代码（`packages/workspace/`）**：TypeScript 模块统一提供 `.paper-craft/workspace-config.json` 管理（通过 `config-cli.ts` 提供 `init`、`show`、`validate`、`audit`、`artifact-policy`、`compute resolve`/`local-check`/`run-local`/`set`、`remote-plan`）、共享运行时环境隔离规则（`env-policy.ts`）、结构化计算配置校验与路由解析（`compute-config.ts`）、SSH 远端运行空间规划（`remote-plan.ts`）、工作树生命周期（通过 `cli.ts` 提供 `prepare`、`handoff`、`cleanup`）、策略无关的可移植受管 Pixi 运行时控制（`runtime.ts`/`runtime-cli.ts`）、仅限主检出目录的运行时环境卫生校验（`env-hygiene.ts`），以及实例级只读验证视图物化与阶段后校验（`readonly-view.ts`、`verify`）。
- **Issue 与 PR 证据辅助代码（`packages/issues/`、`packages/pr-evidence/`）**：`packages/issues` 负责原样草稿发布、受管理任务清单及自底向上的 `closeTree`/`reopenIssue` 操作。`packages/pr-evidence` 正交依赖 `packages/workspace` 的 Git/远端辅助能力，不与 `orchestrator` 或审查技能耦合，提供 `capture`、`verify`、`readback`、`hygiene` 与 `land --review-evidence <file> --enforce-hygiene` 以执行带保护的压缩合并。
- **专业辅助脚本（`skills/<skill>/scripts/`）**：现有专业任务辅助代码可以继续与技能放在一起，包括 Python 脚本。迁移 orchestrator 代码不要求改写所有技能。

专业技能判断工程审查和科学审查各自应覆盖的范围，组织独立审查与修复，并判断既有结论是否仍适用。工作流验收与 PR 合并共用 `packages/pr-evidence` 的纯审查策略。该策略校验结构化证据并将其绑定到交付提交，无需访问运行状态、Git 或平台会话。它能发现缺失或矛盾的声明，无法独立证明审查者已实际执行任务。

`run-operations` 从 Git 采集变更路径。工作流策略对议题实现（包括无变更交付）和流水线重构执行的交付验收要求相同的审查证据。缺少证据时由原执行者在当前派发内补齐。阻塞、失败、返工和超出范围等结论仍按各自路径处理。历史记录可以重放，新的无变更结算仍须满足审查要求。

Issue 发布负责原样提交草稿，并在创建成功后归档。规划和验收共用原生 Issue 关系及受管理任务清单的规则。整篇更新正文时必须保留该清单，发生冲突则向调用方报告。专家决定预期范围以及每个 Issue 是否通过验收。

工作环境核验将约定与实际检出目录进行比对。默认工作流从当前交付记录中提取有效审查证据，填入合并任务输入信封的 `inputs.parameters.review_evidence`。派发请求不能指定或覆盖这份证据。合并前，`land` 要求证据覆盖实际 PR HEAD。手动分支或既有证据不足、失效时，`pc-pr-land` 必须提供 `pc-pr-review` 的通过结论及对应的原始 PR 证据。仅捕获 PR 身份不足以授权合并。编排分支还须通过 `--enforce-hygiene` 检查。远端回读确认合并结果。

工作空间提供变更路径、blob 大小和主检出目录中经过校验的本地配置。PR 证据模块在审查时（`hygiene --files-only --review`）和每次尝试合并前执行同一套文件检查，手动审查通过后也要复查。默认上限为 102400 字节。只有 `pr_hygiene.max_blob_bytes_by_path` 可按仓库相对路径精确提高上限。`--max-blob-bytes` 只能收紧限制。大小例外不能放行禁入文件。审查和合并结果在 `appliedBlobExceptions` 中记录实际使用例外的文件路径、大小和生效上限。配置无效、策略文件受 Git 跟踪或经由符号链接加载时，合并会被阻止，文件违规时要求返工。使用工作阶段的审查证据或指定 `--enforce-hygiene` 时，还会检查 PR 元数据。

执行 `resolve --decision finish` 时，`run-operations` 以检查点机制运行 `closeTree` + `cleanup`，保留已完成进度并将 `blocked` 或 `incomplete` 结果升级至决策看板。

新的 `dispatch` 推导 `EnvironmentIntent`、准备/核验目标环境，并将输入信封、尝试次数与 `handed_off` 状态一并提交，授予技能一次在平台上启动 agent 的权限。调用方须串行执行同一次运行内的操作。每个 JSON 请求的 `request_id` 在同一次运行内唯一。`init --force` 仅用于替换尚无派发产物的未使用运行目录（含初始化阶段损坏的状态）；一旦已经派发过任务，新的运行必须使用新的 receipt root。显式指定 receipt root 的 `init` 直接基于已保存的快照与 `workflow_locator` 恢复，不再重新读取外部工作流文件或当前项目配置。内核在准许新工作前检查请求历史。重放原始请求内容会返回已有派发或其完成记录（即使后续派发已处于活动状态），且不会再次授予启动权限。内核拒绝使用同一 ID 提交不同内容。暂停会阻止授予新的启动权限，已有授权与完成记录仍然有效。`inspect` 在业务路由上保持只读观察语义，同时完成未结束的存储 pending commit 恢复并暴露 `gate_dispositions`。

议题交付时，`workflow-policy` 在派发结算前和规划验收时统一解释初始规划报告。报告存在可补正的缺陷时，保留当前派次供原执行者补交。最近一次非辅助任务的完成记录决定待验收规划是否仍然有效。对于从初始规划开始的 `issue_delivery_v1` 工作流，路由和新派发授权都要求先验收规划才能启动交付。规划、范围复核和辅助任务仍可进行。验收时创建有序交付序列，重放时保留原有决策。

技能负责对外履行阶段输入与回执契约。默认的 `issue_delivery_v1` 策略决定唯一确定的阶段转换，并为合并、重新交付和集成验收绑定必需证据。内核将自动决策与完成记录一并提交。迁移方案提出后，流程暂停等待人工审批。编排器遵循 `next_action`，需要判断时通过 `resolve` 作出决策。只有新的派发授权允许启动任务。未启用此策略的快照保留显式路由和前置回执选择行为。`init` 严格负责创建或恢复运行，明确拒绝快捷计划输入。规划接受、PR 合并结算与无变更交付结算统一通过显式且互斥的派发 ID 锚点（`plan_dispatch_id`、`landing_dispatch_id`、`no_change_dispatch_id`）进行路由，不对外暴露命令式游标操作标志（`--mark-landed`、`--current-issue`、`--complete-sequence`）。`run-operations` 负责请求身份、新鲜度校验与幂等重放（重放返回历史决策记录，不改变控制状态、不倒退阶段），`workflow-policy` 在内部校验依赖顺序、构造单根或拆分序列（相关辅助函数保持为内部实现不对外导出），并独占交付序列游标不变量与阶段-游标一致性不变量。更换实现时须保留生命周期操作语义、持久化 JSON 格式、中断恢复和回执校验行为。

## 统一回执协议

每个执行提供者均通过两个必选通道履行统一回执协议来结束执行：

```json
{
  "execution_status": "succeeded",
  "result": { "outcome": "verified" },
  "receipt_path": "/path/to/receipt.md",
  "summary": "Execution completed successfully"
}
```

该协议强制实行双重报告机制：

- **执行报告**：机器可解析的 JSON 对象，由 skill 的 agent 返回。`execution_status` 严格限定为 `"succeeded"`、`"blocked"` 或 `"failed"`。有效的专业结论（包括返工结论或 `out_of_scope`）均上报 `"succeeded"`，`"blocked"` 仅用于未满足的前置条件，`"failed"` 用于无法恢复的崩溃。`result` 对象包含领域特定的路由结果（包括实现/验证/重构结果中的 `research_state_impact`）。
- **持久磁盘回执（Markdown）**：遵循 `subagent-receipt.template.md`，在 `contract.receipt_path` 记录本次决策、验证日志、Git 版本、修改产物和相关前序引用。涉及审查时，还要记录审查范围、发现及处置、复审或复用依据以及跳过理由。无需复制 `state.json` 元数据或执行报告 JSON。

验收交付时，`result.self_review` 分别记录工程和科学审查。独立审查需要审查者标识和通过结论。复用时还需引用原始审查并解释适用性。行内工程审查或科学审查不适用时须说明理由。仅声明 `completed` 无法满足验收要求。

小型报告可内联返回。大型报告由编排器在启动前另行指定 JSON 文件的绝对路径。执行者将完整报告写入该文件，保留每项作业及其原始交付证据。四字段消息中的状态、Markdown 回执路径和摘要与文件一致，`result` 中仅提供 `report_path` 和关键结论。编排器核对派发身份、回执、消息与报告的一致性及所需结论后，通过 `complete --dispatch-id <id> --report <path>` 提交完整报告。消息本身不能替代交付证据。

编排器校验报告的四个字段及指定回执文件。可补正的交付证据缺口触发 `continue_same_dispatch`。报告无法解析或回执缺失时，按协议错误恢复流程处理。

`run-operations` 在已加载的运行快照中，将 `complete` 关联到活动派发或已完成的历史记录。调用方和报告均可提供派发 ID，若同时提供则必须一致。若均未提供，解析后的报告回执路径必须恰好匹配一个已分配的回执路径。报告无法解析时，`run-operations` 需要根据显式提供的 ID 才能为活动派发记录协议错误。

内核保存完整执行记录。编排器通常通过 `dispatch --compact` 和 `complete --compact` 查看操作结果及当前执行状态。通过校验的议题实现结果在 `result` 同层提供 `external_compute_job_count`，省略作业明细。阻塞和失败结果保留恢复信息。优先处理补证请求。其他响应通过 `replayed` 标明是否重放历史结果，策略给出的顶层 `next_action` 在重放时也指向当前路由。只有新授予的启动许可允许启动任务。默认输出保持不变。重放独立的 `resolve` 或未启用紧凑输出的操作后，通过 `inspect` 查询当前路由。

## 工作空间归属

Orchestrator 负责阶段推进，而 `dispatch` 自动推导状态驱动的 `EnvironmentIntent`（`primary_checkout`、`fresh_feature_branch`、`reuse_unmerged_feature`、`detached_commit`），在启动认知专家前调用 `packages/workspace`（`prepare`）完成准备与校验，并在 `complete` 时调用阶段后 `workspace.verify` 强制核验检出目录身份、运行时环境卫生与只读投影完整性。`packages/workspace` 统一提供工作空间生命周期（`cli.ts`：`prepare`、`verify`、`handoff`、`cleanup`、`runtime`）与配置/卫生审计/计算配置/远端规划/产物策略（`config-cli.ts`：`init`、`show`、`validate`、`audit`、`artifact-policy`、`compute`、`remote-plan`）的 TypeScript 实现与 CLI。`pc-workspace` 专业技能作为面向手动 CLI 调用、受限环境回退与显式恢复的认知封装层，而其他专业技能继续保留各自专注的辅助工具（包括适当时使用 Python）。每次派发，包括内部子 agent，都提供绝对工作目录（锚定主仓库时可附带 `primary_checkout`，`issue_verify` 分离验证信封省略该字段）及相关仓库、分支和版本信息。平台支持时绑定启动目录。仅支持提示词的适配器要求每条命令显式绑定目录，在执行命令前读取仓库 `AGENTS.md`（或 `CLAUDE.md`）及其引用的策略文档，并且仅在从内核准备的信封启动时跳过冗余的 `workspace verify`。专业技能检查数据和计算权限。准备 Git 工作区时不安装项目依赖。

新项目由 `pc-config` 定义 Pixi 环境和任务。已有项目保留原有运行方式。[Workspace 运行环境契约](../../skills/pc-workspace/references/runtime.md) 统一管理受管 Pixi 环境的安装、兼容性与使用，生命周期独立于 Git 检出目录。每台执行主机在主检出目录或后端持久项目根目录维护自己的环境。使用方在执行前申请兼容环境，从指定版本加载项目代码。计算平台提供作业状态。使用方等所有排队作业和子任务结束后再释放环境。环境冲突时暂停执行，保留指定的提交 SHA。

运行时环境隔离策略统一收敛在 `packages/workspace/src/env-policy.ts`，由 `config.ts`、`env-hygiene.ts` 与 `readonly-view.ts` 共用。该策略明确区分软链接共享的传统环境（`.venv`、`.conda`、`renv`：仅限主检出目录，可通过 `shared_paths` 共享）与通过主清单引用的受管 `.pixi`（仅限主检出目录，禁止写入 `shared_paths` 与 `cleanable_ignored`，绝不在 worktree 中软链接，严格通过 `runtime` 与主清单访问）。当 `.pixi` 违背隔离约束时，`env-hygiene.ts` 报出准确且不引导至 `shared_paths` 的错误。

受管 Pixi 执行严格分层：可移植的 `runtime.ts` / `runtime-cli.ts` 保持策略无关（零依赖 `compute-config.ts` 或 `workspace-config.json`），负责 `inspectRuntimeReadiness`（只读文件系统检查，零子进程、零写入）以及 `runRuntimeTask` / `runtime run --repo-dir <path> --task <name> [--environment <name>]`（原子执行 `acquire` → `same_manifest` 失败封闭检查 → `--as-is` 主清单执行 → 保证 `release`）。仅限工作站侧的 `config-cli.ts` 在其上叠加策略授权，提供 `compute local-check --runtime pixi --task <name> [--environment <env>]` 与 `compute run-local --runtime pixi --task <name> [--environment <env>] [--pixi <abs-path>] --repo-dir "<checkout>"`，组合 `compute` 授权校验与 `runtime` 同步执行。

在受管的 `issue_work` 中，专业技能确认哪些修改属于任务且可安全保存，并在核验前置条件后决定是否继续已有工作。任务以 `blocked` 或 `failed` 结束时，`complete` 调用 Workspace 保存这些修改并保持 HEAD 不变。未经确认的修改保留在原地，阻止工作树复用。Workspace 按运行、Issue、检出目录与分支管理跨尝试的恢复状态。复用工作树时，`dispatch` 提示有待恢复的工作，实际恢复留给专业技能决定。通过验证并交付后，Workspace 释放已恢复工作的快照。丢弃待恢复的工作需要明确授权。工作空间就绪不代表已获准重试。

实现、自审和合并前返工共用对应的功能 worktree（`fresh_feature_branch` / `reuse_unmerged_feature`），获取预先存在的 `shared_paths` 软链接与指向主检出目录的实时 `output_paths` 软链接（缺失时自动创建主目录），使产物直接写入主检出目录。集成验收使用固定到集成提交的独立分离检出目录（`detached_commit`），仅软链接运行时环境类 `shared_paths`，将 `output_paths` 与非环境类 `shared_paths` 物化为实例级只读投影（不锁定也不暴露 `primary_checkout`），并将验证期间的临时输出与日志定向至 `./scratch/`。合并后修复和 pipeline 重构执行使用新的功能 worktree（`fresh_feature_branch`）。研究状态以及规划与审计运行在持久的主检出目录（`primary_checkout`）上。远端/HPC 执行者将产物按原相对路径归集到执行主机的项目主目录，并核实必需成果来自本次作业或经验证可复用的既有结果；HPC 保存完整成果，仅将选定的关键产物回传本地。在执行 `resolve --decision finish` 期间，内核 `cleanup` 以零拷贝、失败封闭（fail-closed）模式运行：直接解除受管的 `shared_paths` 与 `output_paths` 软链接而不从 worktree 拷贝文件，清除 `cleanable_ignored` 缓存以及分离视图中的 `./scratch/` 与只读投影清单，同时核验环境卫生与投影完整性；任何存在已跟踪修改、未预期未跟踪/非可清理忽略文件、`_ignore/`、被篡改投影或环境卫生违规的 worktree 都会保留并升级至决策看板。中断或失败的任务保留环境。运行时状态保存环境分配、归属和检查点清理结果。

## 计算配置

`.paper-craft/workspace-config.json` 中的 `compute` 字段是结构化计算配置的唯一事实来源：包含 `routes`（`cpu` 与 `gpu` 后端名称或 `null`）、`backends`（`platform_skill` 绝对 `SKILL.md` 路径、值为 `"ssh"` 或 `"platform"` 的 `transport`、当且仅当 `transport` 为 `"ssh"` 时必需的 `connection`、`remote_workspace`、`use_git` 及可选的 `environment_paths`），以及支持两种条目结构的 `local_checks`：独立宿主机命令（`{ command, scope, loads_workflow }`）与受管 Pixi 命名任务（`{ runtime: "pixi", task, environment?, scope, loads_workflow }`）。`.paper-craft/compute.md` 仅保存策略文本——执行边界、四步平台执行规程、1 小时混合 CPU/GPU 规则与本地中转规则——不包含任何路由表、后端连接字段或本地检查例外表。

模块归属在 `packages/workspace` 内保持正交：`compute-config.ts`（零本地导入）负责模式校验（`validateCompute`）、路由查询（`resolveRoute`）与本地检查匹配（`isLocalCheckAllowed`），通过 `saveWorkspaceConfig`（`config-cli.ts compute set`）原子保存。`compute set` 拒绝新增旧式原始 `pixi` 命令写入（`rejectLegacyPixiCommands: true`），而既有配置仍保持可读以保障升级安全（`cleanup`、`remote-plan`、`audit`）。`audit.ts` 审计缺失的 `compute` 键（不解析 `.paper-craft/compute.md`），并标记旧式原始 `pixi` 命令以及通过 `inspectRuntimeReadiness` 检出的未就绪本地受管 Pixi 运行时。`remote-plan.ts`（`planRemoteRun`，通过 `config-cli.ts remote-plan` 暴露）负责确定性的 SSH 远端运行空间规划——生成并绑定 `run_root`、`allocate_script`、经 Git 过滤的 `staging_manifest_path`、基线 `artifact_declaration`（共用 `buildArtifactDeclaration`）、`transfer_hint` 与 `deliver_command`——并拒绝生命周期由各自 `platform_skill` 负责的 `transport: "platform"` 后端。

## 工作流解耦

具体的执行序列（如 Issue 交付、热修复或重构）以 JSON 工作流文件维护在 `skills/pc-orchestrator/workflows/` 下。默认工作流（`default.json` v3.0.0）仅保留 9 个纯认知技能阶段（`stage_1_plan`、`stage_2_work`、`stage_2_land`、`stage_4_refactor_audit`、`stage_4_refactor_execute`、`stage_5_redeliver`、`stage_3_verify`、`stage_6_research_record`、`scope_replan`），将环境准备与收尾/清理收归内核操作。工作流快照选择推进策略。TypeScript 辅助代码实现固定的生命周期操作；工作流定义和回执模板仍是技能资源。资源路径应从已安装技能的真实检出目录解析，保证通过安装软链接以及在其他工作目录调用时仍能正常工作。

运行状态（RuntimeState）采用模式版本 `1.1`。`run-operations` 协调执行授权、自动环境准备、活动派发跟踪、内联 `complete`+`resolve` 结算、检查点式 `finish` 与原子存储提交；`workflow-policy` 纯函数式地求值阶段语义、`EnvironmentIntent`、`GateDisposition`（针对 `stage_4_refactor_audit`、`stage_3_verify` 和 `stage_6_research_record` 的 `mandatory` 与 `discretionary` 判定）、任务参数、按 Issue 隔离的交付与重规划预算、交付凭证有效性以及完成策略断言。早期 1.0 运行在 inspect 下保持只读，并拒绝写入与恢复。

议题交付策略将已合并（`issue_land`）与无变更（`issue_work`）两类交付项结算统一在对称且互斥的派发 ID 锚点（`landing_dispatch_id` 与 `no_change_dispatch_id`，以及用于规划验收的 `plan_dispatch_id`）之后，不暴露命令式游标操作标志（`--mark-landed`、`--current-issue`、`--complete-sequence`）。`workflow-policy` 负责维护交付序列游标不变量与阶段-游标一致性不变量：对于无变更项，工作专家记录配置所指定的目标基线提交 SHA 和 PR 差异为空的证据，编排器据工作回执判断该基线是否满足议题验收条件。显式 `resolve`（或内联 `complete`）记录理由、校验派发/议题与尝试标识，并以原子操作完成条目结算——将 `current_issue_id` 推进至拓扑序中的下一个未结算子议题，或在全部计划条目结算后标记序列完成并将 `current_issue_id` 恢复为 `root_issue_id`（初始序列完成时默认路由至 `delivery_complete_stage`，定向返工完成时须显式指定 `--next-stage`）。无变更项跳过合并，并将 `stage_3_verify` 标记为 `mandatory`。必选门禁拒绝 `--skip-stage`；可选门禁遵循正确性高于省 token 原则，随后由 `resolve --decision finish` 执行检查点式议题树关闭与工作空间清理。
