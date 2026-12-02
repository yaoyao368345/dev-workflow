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

按 `PRD.md` 与 `TechStack.md` 驱动项目全自动研发：单线串行拆解、编码、验证、分级审查、四节点顾问与逐条提交。

## 阶段 0：加载配置与前置检查

1. **解析有效角色配置**（优先级由低到高）：
   - 全局默认：`C:\Users\yaoyao\.gemini\config\plugins\dev-workflow\config\roles.json`（或 `~/.gemini/config/plugins/dev-workflow/config/roles.json`）
   - 项目覆盖：`<repo-root>/.agents/roles.json`（若存在则合并字段）
   - 对话临时覆盖：用户在本次对话中显式指定的新模型/运行器
2. **必读契约与运行器指南**：
   - 读取插件目录下的 `roles/orchestrator.md`、`roles/executor.md`、`roles/reviewer.md`、`roles/advisor.md` 与 `skills/model-runners/SKILL.md`。
   - 读取项目根目录 `PRD.md`、`TechStack.md`、`AGENTS.md`；若项目根目录存在 `DESIGN.md`（`workspace.design: true`），**自动加载 `DESIGN.md`** 作为本项目的强制前端设计规范（纯后端/CLI 项目无此文件则自动跳过）。
3. **运行自检脚本**：
   - 执行 `node <plugin-root>/scripts/bootstrap.mjs --dir <repo-root> --check`。
   - 若 `ok: false`（如配置无效或必需 CLI 缺失），立即报告错误并停止；若缺少 `.git` 或未定稿 `PRD.md`/`TechStack.md`，先补齐或提示运行 `spec-bootstrap`。

## 阶段 1：拆解 `TASKS.md` 与节点 (a) 顾问审查

1. 严格按 `PRD.md` 与 `TechStack.md` 章节顺序，把全部工作拆成有序任务写入 `TASKS.md`（编号 `T01`、`T02`...），每条标注目标、涉及路径、对应 `AC-xx` 与验收命令；若已存在 `TASKS.md`，续跑未完成项，不跳项。
2. **触发 Advisor 节点 (a) `after-plan`**（写第一行代码前）：
   - 发送自包含背景（拆解后的 `TASKS.md`、`PRD.md`/`TechStack.md` 关键约束、环境状态）给 `Advisor`，核对拆分粒度、依赖顺序与环境风险，按需微调 `TASKS.md`。

## 阶段 2：单线串行闭环（`T01` → `Tn`）

禁止开新 git 分支、worktree 或并行改代码。对每条未完成任务依次执行：

1. **编码实现（Executor）**：
   - 按 `executor.runner` 调度（见 `model-runners`），传入：任务编号与目标、对应 `PRD.md`/`TechStack.md` 段落、`AGENTS.md` 约束、`roles/executor.md` 契约，要求先查 `node_modules` 类型或现有源码再编码。
   - **前端项目自动约束**：若仓库存在 `DESIGN.md` 且当前任务涉及前端界面，必须在任务上下文中附带 `DESIGN.md`，并要求编写页面前先安装其指定的字体与图标依赖。
   - 若同一任务需返修且 `executor.reuseThreadPerTask` 为 `true`，复用同一 `thread_id`。
2. **本地验证与真实渲染验收（Orchestrator）**：
   - 亲自运行 `TechStack.md` 约定的检查命令（如 `typecheck`、`build`、相关单测/集成/E2E）。
   - **UI 真实渲染验收**：若仓库存在 `DESIGN.md` 且本条任务涉及界面变更，在送审前必须按 `DESIGN.md` 模块 5 打开真实本地页面（通过浏览器工具或 Playwright 截图/布局检查），核查对齐、换行、4px 栅格、留白及嵌套边框情况，发现问题直接发回修复后再送审。
   - 若连续 2 轮排查失败原因仍未定位，**触发 Advisor 节点 (c) `debug-stuck-2`**，带齐报错与已排除假设询问根因后再修。
3. **分级审查（Reviewer，上限 `maxRounds` 轮，默认 5）**：
   - 验证全部通过后，`git add -A`（排除临时文件）生成 `git diff --cached`。
   - 调用只读 `Reviewer`（每次使用全新无污染会话，如 `--ephemeral`），附带 `roles/reviewer.md` 契约、任务目标与完整 `git diff --cached`（若存在 `DESIGN.md` 且涉及 UI，一并附带）。
   - 解析 `VERDICT: PASS | REJECT`：
     - **`PASS`**：进入提交步骤。
     - **`REJECT`（第 1、3、4 轮）**：仅提取 `Blockers (P0/P1)` 发回 `Executor` 修复，重跑验证与 `git add` 后进入下一轮复审（禁止因 `P2 Non-blocking` 打回）。
     - **`REJECT`（第 2 轮）**：先**触发 Advisor 节点 (b) `review-reject-2`** 诊断根因，再将诊断结论与 Blockers 一起发回 `Executor` 修复。
     - **`REJECT`（第 `maxRounds` 轮仍不通过）**：在 `TASKS.md` 将该条标为 `[!]`，在条目下方写清未解决的 `Blockers`，直接提交并推进下一条。
4. **勾选与提交**：
   - 清理临时调试文件并确认无残留预览进程/端口。
   - 在 `TASKS.md` 勾选 `[x]`（或 `[!]`），重新 `git add` 并 `git commit`（若未采纳 Advisor 建议，在 commit message 附一句理由）。

## 阶段 3：全量验收、终审与交付

1. 全部任务完成后，跑通 `TechStack.md` 的全量验收命令（如 `pnpm check`）。
2. **触发 Advisor 节点 (d) `final-audit`**：汇总全量验证输出、`TASKS.md` 与 `[!]` 清单给 `Advisor` 做终审。
3. 向用户输出三份交付物：
   1. **验收核对表**：对照 `PRD.md` 每条 `AC-xx` 列出状态、实测命令与实际输出摘要。
   2. **Advisor 终审结论**。
   3. **未决 `[!]` 任务清单**（若无则明确写“无”）。
