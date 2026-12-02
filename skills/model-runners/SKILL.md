---
name: model-runners
description: >-
  Cross-platform (Windows pwsh, macOS/Linux bash/zsh) multi-model runner guide
  for dev-workflow. Maps role configs to Antigravity main/subagents, codex-mcp,
  codex-cli (codex exec / codex exec resume), and claude-cli, including Windows
  PowerShell and .agents/ sandbox guardrails.
---

# Model Runners（跨平台多模型调用与护栏指南）

根据 `roles.json` 中的 `runner`、`model`、`reasoningEffort` 与 `sandbox`，将角色请求路由到对应执行引擎。

## 1. 运行器路由总表

| `runner` | 适用角色 | 执行方式 |
| --- | --- | --- |
| `antigravity-main` | Orchestrator / 可选 Executor | 由当前 Antigravity 主对话直接执行 |
| `antigravity-subagent` | Advisor / 只读 Reviewer | 调用 `invoke_subagent`（如 `TypeName: "research"`，只读沙箱） |
| `codex-mcp` | Executor / Reviewer | 若宿主已挂载 `codex` MCP 工具则调用 `codex` / `codex-reply`；未挂载时自动按等价参数回退到 `codex-cli` |
| `codex-cli` | Executor / Reviewer | 通过终端调用 `codex exec` / `codex exec resume` |
| `claude-cli` | 只读 Advisor / Reviewer | 通过终端调用 `claude -p`（预留扩展，需先确认 `claude --version` 可用） |

---

## 2. `codex-cli` 调用规范（Windows `pwsh`）

### 2.1 Executor（新任务：`workspace-write`）
```powershell
@'
<自包含任务 Prompt + roles/executor.md 约束>
'@ | codex exec --json -s workspace-write -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -
```
从输出流里提取 `thread.started` 事件中的 `thread_id`。

### 2.2 Executor（同一任务返修：复用 `thread_id`）
```powershell
@'
<本轮 Reviewer Blockers / Advisor 根因结论与定向修复要求>
'@ | codex exec resume <thread_id> --json -m <model> -c model_reasoning_effort=<effort> -
```

### 2.3 Reviewer（只读审查：每轮独立 `--ephemeral` 会话）
```powershell
$diff = (git -C <repo-root> diff --cached | Out-String)
$prompt = @'
<roles/reviewer.md 契约 + 当前任务目标与 PRD/TechStack 约束>
'@ + "`n`n--- git diff --cached ---`n" + $diff
$prompt | codex exec --ephemeral --json -s read-only -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -
```

### 2.4 Windows `pwsh` 强制护栏
1. **必须通过标准输入管道传参并在末尾加 `-`**：不带 `-` 直接调 `codex exec` 会挂起等待输入。
2. **必须使用单引号 Here-String `@' ... '@`**：严禁用双引号 `@" ... "@`，否则反引号或 `$`（如 `` `undoStack` ``）会触发 PowerShell `\`u` 转义报错或意外变量展开；动态文本（如 `$diff`）在 Here-String 外部拼接。
3. **禁止在 `&&` 后写变量赋值**：PowerShell 不支持 `cmd && $x = ...`，需用 `;` 分隔语句。
4. **`pnpm` PATH 兜底**：若新 Shell 找不到 `pnpm`，先检查并将 `C:\Users\yaoyao\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback` 加入当前 `$env:PATH`。
5. **Windows Codex `.agents/` 沙箱保护规则**：
   - Windows 下 `codex` 的 `workspace-write` 沙箱会将 `<repo-root>/.agents/` 锁定为只读；若目录内存在 `.agents/`，写沙箱命令可能触发 `helper_unknown_error: setup refresh had errors`。
   - 规避流程：不要在 `codex exec -s workspace-write` 期间于仓库内预先创建 `.agents/`；若任务需要生成 `.agents/` 下的文件（如 `.agents/plugins/marketplace.json` 或 `.agents/roles.json`），让 Executor 在最终输出中返回完整文件内容，由主控直接写入（UTF-8 无 BOM + LF），`git add` 后再交由 `read-only` Reviewer（不受 `.agents/` 限制）审查；若后续需要再次 `workspace-write` 返修，先临时移出/取消暂存 `.agents/` 文件，修完立即恢复并重新校验。

---

## 3. `codex-cli` 与 `claude-cli` 调用规范（macOS / Linux `bash` / `zsh`）

### 3.1 Executor（新任务与返修）
```bash
codex exec --json -s workspace-write -m <model> -c model_reasoning_effort=<effort> -C <repo-root> - <<'EOF'
<自包含任务 Prompt>
EOF

# 同一任务返修
codex exec resume <thread_id> --json -m <model> -c model_reasoning_effort=<effort> - <<'EOF'
<修改指令>
EOF
```

### 3.2 Reviewer（只读，带 `git diff --cached`）
```bash
{
  cat <<'EOF'
<roles/reviewer.md 契约 + 当前任务目标与 PRD/TechStack 约束>

--- git diff --cached ---
EOF
  git -C <repo-root> diff --cached
} | codex exec --ephemeral --json -s read-only -m <model> -c model_reasoning_effort=<effort> -C <repo-root> -
```

### 3.3 `claude-cli` 只读调用参考（如配置 `claude-cli`）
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
