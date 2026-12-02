# Multi-Model Dev Workflow (`dev-workflow`)

通用、与技术栈解耦的多模型多角色软件研发工作流插件。支持将「主控编排（Orchestrator）」「代码实现（Executor）」「只读审查（Reviewer）」「四节点顾问（Advisor）」绑定到不同模型与运行器，按单线串行闭环推进项目开发。

## 目录结构

```text
dev-workflow/
├── plugin.json                      # Antigravity 插件清单
├── config/roles.json                # 全局默认角色与模型路由配置
├── roles/                           # 四个角色的职责与输出契约
│   ├── orchestrator.md
│   ├── executor.md
│   ├── reviewer.md
│   └── advisor.md
├── templates/                       # 新项目文档模板（PRD / TechStack / AGENTS / 可选 DESIGN）
│   └── DESIGN.template.md           # 前端界面 5 模块规范（仅含 UI 项目自动启用）
├── scripts/bootstrap.mjs            # 跨平台初始化与配置自检脚本
└── skills/
    ├── spec-bootstrap/SKILL.md      # 阶段 1：起草并交叉评审项目文档
    ├── dev-loop/SKILL.md            # 阶段 2：拆解 TASKS.md 与串行开发闭环
    └── model-runners/SKILL.md       # 多模型运行器适配（Windows/macOS/Linux）
```

## 角色与模型配置

默认路由配置位于 `config/roles.json`；你可以在具体项目根目录创建 `.agents/roles.json` 局部覆盖，或在对话里直接临时指定模型。

支持的 `runner` 类型：
- `antigravity-main`：当前 Antigravity 主对话模型
- `antigravity-subagent`：Antigravity 子 Agent（如只读 `research`）
- `codex-mcp`：挂载的 `codex` MCP Server（不可用时自动按规则回退到 `codex-cli`）
- `codex-cli`：本地 `codex exec` / `codex exec resume`
- `claude-cli`：本地 `claude -p`（预留）

## 快速开始

1. **初始化并自检新项目**：
   ```bash
   node ~/.gemini/config/plugins/dev-workflow/scripts/bootstrap.mjs --dir /path/to/project --init-git --copy-templates --trust-codex --check
   ```
   （包含前端/GUI 的项目可加 `--with-design` 生成 `DESIGN.md`；在走 `spec-bootstrap` 时会自动按需求判断是否启用。）
2. **阶段 1（定稿文档）**：在 Antigravity 打开项目目录，让助手按 `spec-bootstrap` 起草并交叉校验 `PRD.md`、`TechStack.md`、`AGENTS.md`（若项目含 UI，会自动裁剪并生成 `DESIGN.md`）。
3. **阶段 2（全自动研发）**：配合 `/goal` 命令触发 `dev-loop`（若根目录存在 `DESIGN.md`，会自动激活前端规范、浏览器真实渲染验收与 Reviewer 视觉检查；纯后端/CLI 项目无该文件则自动跳过）：
   ```text
   /goal 用 dev-loop 工作流实现当前项目的 PRD.md
   ```
   若需临时切换模型，直接补充说明，例如：`本次 executor 改用 antigravity-main，reviewer 保持 gpt-6.2-astra`。
