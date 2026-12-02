# Multi-Model Dev Workflow (`dev-workflow`)

通用、与技术栈解耦的多模型多角色软件研发工作流插件（跨平台支持 Windows / macOS / Ubuntu Linux）。支持将「主控编排（Orchestrator）」「代码实现（Executor）」「只读审查（Reviewer）」「四节点顾问（Advisor）」绑定到不同模型与运行器，按单线串行闭环推进项目开发。

## 目录结构

```text
dev-workflow/
├── plugin.json                      # Antigravity 插件清单
├── config/roles.json                # 全局默认角色与模型路由配置
├── roles/                           # 四个角色的职责与输出契约
│   ├── orchestrator.md              # 含体量预算、增量里程碑、防夹带 P2 与收口闭环规则
│   ├── executor.md                  # 聚焦编码、返修隔离与单文件行数红线
│   ├── reviewer.md                  # 含 P1/P2 判例表与 Round >= 2 复审收敛规则
│   └── advisor.md                   # 四节点契约（after-plan 拆分检查 + final-audit 三级定级）
├── templates/                       # 新项目文档模板（PRD / TechStack / AGENTS / 可选 DESIGN）
│   └── DESIGN.template.md           # 前端界面 5 模块规范（仅含 UI 项目自动启用）
├── scripts/
│   ├── bootstrap.mjs                # 跨平台初始化、codex config.toml 合法性校验与 Playwright 检查
│   ├── run-codex.mjs                # 跨平台 Codex 统一封装（精简 JSON 输出、fallbackModel 回退、diff 预警）
│   └── ui-audit.mjs                 # 可复用 Playwright 真实渲染验收脚本（含视口溢出/顶栏/图标检查与进程清理）
└── skills/
    ├── spec-bootstrap/SKILL.md      # 阶段 1：起草并交叉评审项目文档
    ├── dev-loop/SKILL.md            # 阶段 2：拆解 TASKS.md、串行开发闭环与高优 [!] 收口
    └── model-runners/SKILL.md       # 多模型运行器适配（Windows/macOS/Linux）
```

## 角色与模型配置

默认路由配置位于 `config/roles.json`；你可以在具体项目根目录创建 `.agents/roles.json` 局部覆盖，或在对话里直接临时指定模型。

支持的 `runner` 类型：
- `antigravity-main`：当前 Antigravity 主对话模型
- `antigravity-subagent`：Antigravity 子 Agent（如只读 `research`）
- `codex-mcp`：挂载的 `codex` MCP Server（不可用时自动按规则回退到 `codex-cli`）
- `codex-cli`：优先经 `scripts/run-codex.mjs` 调度本地 `codex exec` / `codex exec resume`（支持 `fallbackModel` 自动回退）
- `claude-cli`：本地 `claude -p`（预留）

## 在 Ubuntu / macOS / Windows 安装

```bash
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/yaoyao368345/dev-workflow.git ~/.gemini/config/plugins/dev-workflow
```

更新插件：
```bash
git -C ~/.gemini/config/plugins/dev-workflow pull
```

## 快速开始

1. **初始化并自检新项目**：
   ```bash
   node ~/.gemini/config/plugins/dev-workflow/scripts/bootstrap.mjs --dir /path/to/project --init-git --copy-templates --trust-codex --check
   ```
   - 包含前端/GUI 的项目追加 `--with-design` 生成 `DESIGN.md`（无头 Ubuntu 请提前确认 `npx playwright install --with-deps chromium`）。
   - `--check` 会同时验证 `codex --version` 与 `codex features list`，提前拦截 `~/.codex/config.toml` 的语法或重复键错误。
2. **阶段 1（定稿文档）**：在 Antigravity 打开项目目录，让助手按 `spec-bootstrap` 起草并交叉校验 `PRD.md`、`TechStack.md`、`AGENTS.md`（若项目含 UI，会自动裁剪并生成 `DESIGN.md`）。
3. **阶段 2（全自动研发）**：配合 `/goal` 命令触发 `dev-loop`（支持新项目首跑与增量里程碑续跑；单任务建议控制在 ≤ 1,000 行 / ≤ 12 文件，终审后若存在高优 `Must-Fix` `[!]` 自动做 1 次集中收口）：
   ```text
   /goal 用 dev-loop 工作流实现当前项目的 PRD.md
   ```
   若需临时切换模型，直接补充说明，例如：`本次 executor 改用 antigravity-main，reviewer 保持 gpt-6.2-astra`。

## 实用脚本速查

- **跨平台调用 Codex（自动精简 JSONL 输出 + `fallbackModel` 回退 + 大 Diff 预警）**：
  ```bash
  node ~/.gemini/config/plugins/dev-workflow/scripts/run-codex.mjs \
    --mode reviewer --dir /path/to/project --round 1 --include-staged-diff --prompt-file review.md
  ```
- **可复用真实浏览器布局验收（支持自动启停本地服务并清理进程树）**：
  ```bash
  node ~/.gemini/config/plugins/dev-workflow/scripts/ui-audit.mjs \
    --dir /path/to/project --url http://127.0.0.1:4173 --start-cmd "npm run preview -- --port 4173" --max-header-height 48
  ```
