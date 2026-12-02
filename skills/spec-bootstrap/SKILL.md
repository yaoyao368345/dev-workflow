---
name: spec-bootstrap
description: >-
  General-purpose project specification bootstrap workflow: draft PRD.md,
  TechStack.md, and AGENTS.md, cross-validate requirements with Advisor/Reviewer
  to catch gaps and contradictions, and initialize the project git baseline.
---

# Spec Bootstrap（立项与文档定稿工作流）

在正式写第一行代码前，把需求、技术栈、工程红线与可验证验收标准一次性敲定，避免开发过程中反复返工。

## 执行步骤

1. **初始化与模板准备**
   - 检查项目目录是否已初始化 git 及是否存在 `PRD.md`、`TechStack.md`、`AGENTS.md`。
   - 根据用户需求判断项目是否包含**前端/GUI 界面**（Web、桌面 WebView、移动端或 MCP App）：
     - **纯后端 / CLI / 库项目**：不加 `--with-design`，不生成 `DESIGN.md`。
     - **包含 UI 界面的项目**：附带 `--with-design` 生成 `DESIGN.md`（基于 `templates/DESIGN.template.md`）。
   - 需要时调用插件脚本创建基线（不覆盖已有文件，除非明确要求 `--force`）：
     ```powershell
     # Windows (PowerShell)
     node "$env:USERPROFILE\.gemini\config\plugins\dev-workflow\scripts\bootstrap.mjs" --dir <repo-root> --init-git --copy-templates --trust-codex
     ```
     ```bash
     # macOS / Linux (Ubuntu)
     node "$HOME/.gemini/config/plugins/dev-workflow/scripts/bootstrap.mjs" --dir <repo-root> --init-git --copy-templates --trust-codex
     ```
     （含 UI 项目追加 `--with-design`。）

2. **澄清需求、起草文档与按平台裁剪 `DESIGN.md`**
   - 若用户一句话需求存在关键歧义（目标平台、核心用户流、关键数据约束），先简短提问确认或提出推荐选项；若需求已明确，直接生成完整初稿。
   - `PRD.md` 必须包含：**明确的非目标（Non-goals）** 与 **编号验收标准表（`AC-01`、`AC-02`...，每条附可执行的验证方式）**。
   - `TechStack.md` 必须明确：**依赖选型（含建议大版本范围，便于 `T01` 一次性锁定并联网安装）、目录结构、核心接口/协议契约、以及标准验证命令**（`typecheck` / `build` / `test` / `e2e` / `check`）。
   - 若包含 UI（存在 `DESIGN.md`）：
     - 按目标平台裁剪 `DESIGN.md`：纯移动端删除「模块 4」桌面多级菜单规则；纯本地/宿主内嵌应用（如 MCP App）将外链字体/图标改为本地打包与宿主主题变量；若支持暗色模式，保留语义 CSS 变量。
     - 在 `TechStack.md` 中包含所需前端依赖（如本地打包 `Geist` 字体与 `Reicon` 图标库，离线项目除外）及浏览器真实渲染验收方式（推荐复用插件 `scripts/ui-audit.mjs` 或 Playwright 视觉断言）。
   - 根据项目语言与特点微调根目录 `AGENTS.md`（保留通用工程红线，补充本项目特有禁区；若存在 `DESIGN.md`，加上“涉及前端 UI 开发时严格遵循根目录 `DESIGN.md`”）。

3. **跨模型交叉评审（抓遗漏与逻辑矛盾）**
   - 读取插件 `skills/model-runners/SKILL.md` 与 `config/roles.json`（或项目 `.agents/roles.json`）。
   - 调用只读 `Advisor`（`research` 子 Agent）或只读 `Reviewer`（推荐经 `scripts/run-codex.mjs --mode reviewer` 调度），让其通读 `PRD.md`、`TechStack.md`、`AGENTS.md`（以及 `DESIGN.md`，如有），专找：
     - 前后需求矛盾、不可验证的模糊描述
     - 缺失的边界/错误处理规则
     - `TechStack.md` / `DESIGN.md` 与 `PRD.md` 不匹配之处或缺失的验证命令
   - 根据交叉评审意见直接修订定稿。

4. **基线收尾**
   - 运行 `node <plugin-root>/scripts/bootstrap.mjs --dir <repo-root> --check` 确认配置、`codex` 配置解析（无 `config.toml` 重复键或语法报错）与环境就绪；若项目含 `DESIGN.md`，一并确认目标机器（尤其是无头 Ubuntu）已安装 Playwright Chromium 及系统依赖。
   - 若用户要求立即建好基线，暂存并提交已有基线文档（含 `DESIGN.md` 如有），如 `git commit -m "docs: add PRD, TechStack, and AGENTS rules"`，并提示用户可随时用 `/goal` 配合 `dev-loop` 启动研发。
