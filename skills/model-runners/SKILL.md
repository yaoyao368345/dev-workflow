---
name: model-runners
description: >-
  Cross-platform (Windows pwsh, macOS/Linux bash/zsh) multi-model runner guide
  for dev-workflow. Maps role configs to Antigravity main/subagents, codex-mcp,
  codex-cli (via scripts/run-codex.mjs or direct codex exec), and claude-cli,
  including fallbackModel failover and Windows PowerShell/.agents/ guardrails.
---

# Model Runners（跨平台多模型调用与护栏指南）

根据 `roles.json` 中的 `runner`、`model`、`fallbackModel`、`reasoningEffort` 与 `sandbox`，将角色请求路由到对应执行引擎。

## 1. 运行器路由总表

| `runner` | 适用角色 | 执行方式 |
| --- | --- | --- |
| `antigravity-main` | Orchestrator / 可选 Executor | 由当前 Antigravity 主对话直接执行 |
| `antigravity-subagent` | Advisor / 只读 Reviewer | 调用 `invoke_subagent`（如 `TypeName: "research"`，只读沙箱） |
| `codex-mcp` | Executor / Reviewer | 若宿主已挂载 `codex` MCP 工具则调用 `codex` / `codex-reply`；未挂载时自动按等价参数回退到 `codex-cli` |
| `codex-cli` | Executor / Reviewer | **优先通过 `node <plugin-root>/scripts/run-codex.mjs` 统一调度**（自动兼容 Windows/macOS/Linux、精简 JSON 输出防止截断与上下文膨胀、原生支持 `fallbackModel` 自动回退与大 diff 告警）；也支持直接调用 `codex exec` |
| `claude-cli` | 只读 Advisor / Reviewer | 通过终端调用 `claude -p`（预留扩展，需先确认 `claude --version` 可用） |

---

## 2. 推荐方式：`scripts/run-codex.mjs`（跨平台统一封装）

相比手写 shell 管道直接拼 `codex exec --json`，使用 `run-codex.mjs` 可同时解决四类高频痛点：
1. **零 Shell 转义与编码坑**：Prompt 通过 `--prompt-file` 或 stdin 传入，不再受 PowerShell `@' ... '@`、`&&` 后接变量赋值、`TERM=dumb` 终端噪声影响。
2. **输出精简不截断**：自动解析 `codex --json` 事件流，完整原始 JSONL 写入临时日志（仅排查时按 `logPath` 读取），stdout 只输出紧凑 JSON（`{ ok, threadId, modelUsed, fallbackUsed, diffLines, diffWarning, exitCode, lastMessage, error, logPath }`），避免撑爆主控上下文。
3. **真正落地 `fallbackModel`**：主模型若遇配额、限流、模型不可用或服务端瞬断，自动按 `roles.json` 中的 `fallbackModel` 重试。
4. **自动拼装 Diff 与体量预警**：Reviewer 模式传 `--include-staged-diff` 即可自动拼接 `git diff --cached`，并统计变更行数；超过 `--diff-warn-lines`（默认 `1500`）时输出 `diffWarning`，提示后续拆分任务。

### 2.1 Executor（新任务：`workspace-write`）
```bash
# macOS / Linux / Windows (pwsh 中将 $HOME 替换为 $env:USERPROFILE)
node "$HOME/.gemini/config/plugins/dev-workflow/scripts/run-codex.mjs" \
  --mode executor \
  --dir <repo-root> \
  --prompt-file <temp-prompt.md>
```
脚本会自动从有效 `roles.json` 读取 `executor.model`、`fallbackModel`、`reasoningEffort`、`sandbox`（也可用 `--model` / `--fallback-model` / `--reasoning-effort` 临时覆盖）。从返回的 JSON 提取 `threadId`。

### 2.2 Executor（同一任务返修：复用 `threadId`）
```bash
node "$HOME/.gemini/config/plugins/dev-workflow/scripts/run-codex.mjs" \
  --mode executor \
  --dir <repo-root> \
  --resume <thread_id> \
  --prompt-file <temp-fix-prompt.md>
```

### 2.3 Reviewer（只读审查：每轮独立 `--ephemeral` 会话）
```bash
node "$HOME/.gemini/config/plugins/dev-workflow/scripts/run-codex.mjs" \
  --mode reviewer \
  --dir <repo-root> \
  --round 1 \
  --include-staged-diff \
  --prompt-file <temp-review-prompt.md>
```
- 复审轮次（`--round 2` 及以上）建议在 `<temp-review-prompt.md>` 中附上上一轮 Blocker 清单与本轮修复摘要，配合 `--round` 自动注入复审收敛提醒。
- 若需把全量 diff 控制在可读范围，脚本会自动记录 `diffLines`；执行完毕后请及时删除临时 prompt 文件。

---

## 3. 直接调用 `codex-cli` 备用规范

仅在不便调用 `run-codex.mjs` 时使用以下原生命令。

### 3.1 Windows `pwsh` 原生调用与强制护栏
```powershell
# Executor 新任务
@'
<自包含任务 Prompt + roles/executor.md 约束>
'@ | codex exec --json -s workspace-write -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -

# Executor 返修
@'
<本轮 Reviewer Blockers / Advisor 根因结论与定向修复要求>
'@ | codex exec resume <thread_id> --json -m <model> -c model_reasoning_effort=<effort> -

# Reviewer 只读审查
$diff = (git -C <repo-root> diff --cached | Out-String)
$prompt = @'
<roles/reviewer.md 契约 + 当前任务目标与 PRD/TechStack 约束>
'@ + "`n`n--- git diff --cached ---`n" + $diff
$prompt | codex exec --ephemeral --json -s read-only -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -
```

Windows `pwsh` 护栏：
1. **必须通过标准输入管道传参并在末尾加 `-`**：不带 `-` 直接调 `codex exec` 会挂起等待输入。
2. **必须使用单引号 Here-String `@' ... '@`**：严禁用双引号 `@" ... "@`，防止反引号或 `$` 触发转义报错或变量展开；动态文本（如 `$diff`）在 Here-String 外部拼接。
3. **禁止在 `&&` 后写变量赋值**：PowerShell 不支持 `cmd && $x = ...`，需用 `;` 分隔语句。
4. **`pnpm` PATH 兜底（Windows）**：若新 Shell 找不到 `pnpm`，可检查 `$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback` 并临时加入 `$env:PATH`。
5. **Windows Codex `.agents/` 沙箱保护规则**：
   - Windows 下 `codex` 的 `workspace-write` 沙箱会将 `<repo-root>/.agents/` 锁定为只读；若目录内存在 `.agents/`，写沙箱命令可能触发 `helper_unknown_error: setup refresh had errors`。
   - 规避流程：不要在 `codex exec -s workspace-write` 期间于仓库内预先创建 `.agents/`；若任务需要生成 `.agents/` 下的文件（如 `.agents/plugins/marketplace.json` 或 `.agents/roles.json`），让 Executor 在最终输出中返回完整文件内容，由主控直接写入（UTF-8 无 BOM + LF），`git add` 后再交由 `read-only` Reviewer（不受 `.agents/` 限制）审查；若后续需要再次 `workspace-write` 返修，先临时移出/取消暂存 `.agents/` 文件，修完立即恢复并重新校验。

### 3.2 macOS / Linux（Ubuntu）`bash` / `zsh` 原生调用
```bash
# Executor 新任务与返修
codex exec --json -s workspace-write -m <model> -c model_reasoning_effort=<effort> -C <repo-root> - <<'EOF'
<自包含任务 Prompt>
EOF

codex exec resume <thread_id> --json -m <model> -c model_reasoning_effort=<effort> - <<'EOF'
<修改指令>
EOF

# Reviewer 只读审查
{
  cat <<'EOF'
<roles/reviewer.md 契约 + 当前任务目标与 PRD/TechStack 约束>

--- git diff --cached ---
EOF
  git -C <repo-root> diff --cached
} | codex exec --ephemeral --json -s read-only -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -
```

### 3.3 `claude-cli` 只读调用参考
```bash
# macOS / Linux
claude -p --model <model> <<'EOF'
<只读审查或顾问 Prompt>
EOF
```
```powershell
# Windows pwsh
@'
<只读审查或顾问 Prompt>
'@ | claude -p --model <model>
```
