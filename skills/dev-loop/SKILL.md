---
name: dev-loop
description: >-
  General-purpose multi-model, multi-role serial development workflow. Reads
  configurable role-to-model routing (roles.json), breaks PRD.md into TASKS.md,
  delegates coding to Executor, enforces graded read-only Reviewer (max 5
  rounds) and 4-checkpoint Advisor, commits per task, and outputs acceptance
  deliverables.
---

# Dev Loop（多模型多角色串行研发闭环）

按 `PRD.md` 与 `TechStack.md` 驱动项目全自动研发：单线串行拆解、编码、验证、分级审查、四节点顾问、必要收口与逐条提交。

## 阶段 0：加载配置与前置检查

1. **解析有效角色配置**（优先级由低到高）：
   - 全局默认：`<plugin-root>/config/roles.json`（即 `~/.gemini/config/plugins/dev-workflow/config/roles.json`，Windows 为 `$env:USERPROFILE\.gemini\config\plugins\dev-workflow\config\roles.json`）
   - 项目覆盖：`<repo-root>/.agents/roles.json`（若存在则合并字段）
   - 对话临时覆盖：用户在本次对话中显式指定的新模型/运行器
2. **必读契约与运行器指南**：
   - 读取插件目录下的 `roles/orchestrator.md`、`roles/executor.md`、`roles/reviewer.md`、`roles/advisor.md` 与 `skills/model-runners/SKILL.md`。
   - 读取项目根目录 `PRD.md`、`TechStack.md`、`AGENTS.md`；若项目根目录存在 `DESIGN.md`（`workspace.design: true`），**自动加载 `DESIGN.md`** 作为本项目的强制前端设计规范（纯后端/CLI 项目无此文件则自动跳过）。
3. **运行自检脚本**：
   - 执行 `node <plugin-root>/scripts/bootstrap.mjs --dir <repo-root> --check`。
   - 该命令会校验 `roles.json`、`git`、运行器 CLI 以及 `codex` 配置解析（`codex features list`，拦截 `config.toml` 语法或重复键故障）。若 `ok: false`，立即报告错误并停止；若缺少 `.git` 或未定稿 `PRD.md`/`TechStack.md`，先补齐或提示运行 `spec-bootstrap`。

## 阶段 1：拆解 `TASKS.md` 与节点 (a) 顾问审查

1. **拆解与体量硬预算**：
   - 严格按 `PRD.md` 与 `TechStack.md` 章节顺序拆出 `TASKS.md`（编号 `T01`、`T02`...），每条标注目标、涉及路径、对应 `AC-xx` 与验收命令。
   - **单任务改动预算**：每条任务目标有效改动控制在 **≤ 1,000 行 / ≤ 12 个文件**；**严禁将「共享契约 + 后端持久层/路由 + 前端 Store/UI」塞在同一条任务**，复杂子系统按端或按职责拆为 `Txx-a` / `Txx-b`（降低单次审查 diff 体积，避免撞 5 轮审查上限）。
   - **依赖预锁规则（新项目）**：`codex` 写沙箱默认无外网，新项目应在 `T01` 一次性声明全量依赖版本并由 Orchestrator 联网安装依赖，确保自 `T02` 起全部 `node_modules` 与 `.d.ts` 就绪。
2. **增量里程碑续跑模式**：
   - 若项目已存在 `TASKS.md`：
     - 有未完成项：从第一条未完成项续跑，不跳项。
     - 前序里程碑已全部归档（`[x]`/`[!]`）且 `PRD.md` / `TechStack.md` 已升版追加新里程碑：保留原有归档记录，在文末新增里程碑分段与连续编号（如 `T13`…），把前序遗留 `[!]` 列入本期 `after-plan` 评估是否顺带根治，并在新里程碑末尾单列「既有测试/E2E 回归对齐与全量验收」任务。
3. **触发 Advisor 节点 (a) `after-plan`**（写第一行代码前）：
   - 发送自包含背景（拆解后的 `TASKS.md`、`PRD.md`/`TechStack.md` 关键约束、环境状态与前序 `[!]` 清单）给 `Advisor`，核对**任务体量拆分**、依赖顺序与环境风险，按需拆小或微调 `TASKS.md`。

## 阶段 2：单线串行闭环（`T01` → `Tn`）

禁止开新 git 分支、worktree 或并行改代码。对每条未完成任务依次执行：

1. **编码实现（Executor）**：
   - 按 `executor.runner` 调度（使用 `codex-cli` 时优先通过 `node <plugin-root>/scripts/run-codex.mjs` 调用，自动精简输出并支持 `fallbackModel`），传入：任务编号与目标、对应 `PRD.md`/`TechStack.md` 段落、`AGENTS.md` 约束、`roles/executor.md` 契约，要求先查 `node_modules` 类型或现有源码再编码。
   - **前端项目自动约束**：若仓库存在 `DESIGN.md` 且当前任务涉及前端界面，必须在任务上下文中附带 `DESIGN.md`，并确认字体与图标依赖已就绪。
   - 若同一任务需返修且 `executor.reuseThreadPerTask` 为 `true`，复用同一 `thread_id`。
2. **本地验证与真实渲染验收（Orchestrator）**：
   - 亲自运行 `TechStack.md` 约定的检查命令（如 `typecheck`、`build`、相关单测/集成/E2E）。
   - **UI 真实渲染验收**：若仓库存在 `DESIGN.md` 且本条任务涉及界面变更，在送审前必须按 `DESIGN.md` 模块 5 打开真实本地页面核查对齐、换行、溢出、图标尺寸与嵌套边框。优先复用插件内置 `node <plugin-root>/scripts/ui-audit.mjs`（或项目既有视觉 E2E 脚本），避免每轮手写临时 `node -e` Playwright 片段反复踩坑。发现问题直接发回修复后再送审。
   - 若连续 2 轮排查失败原因仍未定位，**触发 Advisor 节点 (c) `debug-stuck-2`**，带齐报错与已排除假设询问根因后再修。
3. **分级审查（Reviewer，上限 `maxRounds` 轮，默认 5）**：
   - 验证全部通过后，`git add -A`（排除临时文件）准备 `git diff --cached`。
   - 调用只读 `Reviewer`（每次使用全新无污染会话 `--ephemeral`，优先经 `scripts/run-codex.mjs --mode reviewer --include-staged-diff` 调度），附带 `roles/reviewer.md` 契约、当前轮次 `Round N`、任务目标与完整 `git diff --cached`（若存在 `DESIGN.md` 且涉及 UI，一并附带）。
   - **复审收敛传入（Round ≥ 2）**：从第 2 轮起，附带「上一轮 Blocker 清单 + 本轮修复的增量变更摘要」，明确提示 `Round ≥ 3` 进入收敛模式（仅核验前期 Blocker 闭合与本轮修复引入的新回归/P0，不再对未改区域挖掘新的假设性边缘 P1）。
   - 解析 `VERDICT: PASS | REJECT`：
     - **`PASS`**：进入提交步骤。
     - **`REJECT`（第 1、3、4 轮）**：**仅提取 `Blockers (P0/P1)` 发回 `Executor` 修复**（禁止因 `P2 Non-blocking` 打回，也不要在返修轮顺手夹带修改 `P2`），重跑验证与 `git add` 后进入下一轮复审。
     - **`REJECT`（第 2 轮）**：先**触发 Advisor 节点 (b) `review-reject-2`** 诊断根因（并甄别是否有被误判为 P1 的假设性边缘项），再将诊断结论与 Blockers 一起发回 `Executor` 修复。
     - **`REJECT`（第 `maxRounds` 轮仍不通过）**：在 `TASKS.md` 将该条标为 `[!]`，在条目下方写清未解决的 `Blockers`，直接提交并推进下一条。
4. **勾选与提交**：
   - 清理临时调试文件与截图目录并确认无残留预览进程/端口。
   - 在 `TASKS.md` 勾选 `[x]`（或 `[!]`），重新 `git add` 并 `git commit`（若未采纳 Advisor 建议，在 commit message 附一句理由）。

## 阶段 3：全量验收、终审、必要收口与交付

1. 全部任务完成后，跑通 `TechStack.md` 的全量验收命令（如 `pnpm check` / `npm run check`）。
2. **触发 Advisor 节点 (d) `final-audit`**：汇总全量验证输出、`TASKS.md` 与全部 `[!]` 清单给 `Advisor` 做终审，要求对所有遗留 `[!]` 逐条给出 **`Must-Fix` / `Defer` / `Wont-Fix`** 三级定级。
3. **高优 `[!]` 集中收口（Stabilization Pass，按需触发）**：
   - 若 `final-audit` 存在 **`Must-Fix`** 级真实缺陷，执行 1 次定向收口闭环：将全部 `Must-Fix` 汇总派发 `Executor` 修复 → 重跑全量验收命令 → 送交只读 `Reviewer` 复核（上限 2 轮）→ 更新 `TASKS.md`（已闭合项改为 `[x]`）并提交单个收口 commit（如 `fix: close final-audit must-fix blockers`）。
   - 若仅有 `Defer` / `Wont-Fix` 项或无 `[!]`，跳过收口直接交付。
4. 向用户输出三份交付物：
   1. **验收核对表**：对照 `PRD.md` 每条 `AC-xx` 列出状态、实测命令与实际输出摘要。
   2. **Advisor 终审结论**（含 `[!]` 三级定级摘要）。
   3. **未决 `[!]` 任务清单**（按 `Defer` / `Wont-Fix` 分类列明；若已全部清零则明确写“无”）。
