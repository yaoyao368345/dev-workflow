#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const REQUIRED_ROLES = ["orchestrator", "executor", "reviewer", "advisor"];
const CLI_RUNNERS = new Set(["codex-cli", "codex-mcp", "claude-cli"]);

function failFatal(message) {
  console.error(`[bootstrap] ERROR: ${message}`);
  process.exit(1);
}

function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new Error(`Failed to read ${label} (${filePath}): ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} (${filePath}): ${err.message}`);
  }
}

export function mergeRolesConfig(baseConfig, overrideConfig) {
  const merged = {
    version: overrideConfig.version ?? baseConfig.version,
    supportedRunners: Array.isArray(overrideConfig.supportedRunners)
      ? overrideConfig.supportedRunners
      : baseConfig.supportedRunners,
    roles: { ...(baseConfig.roles ?? {}) },
  };
  if (overrideConfig.roles && typeof overrideConfig.roles === "object") {
    for (const [roleName, rolePatch] of Object.entries(overrideConfig.roles)) {
      if (rolePatch && typeof rolePatch === "object" && !Array.isArray(rolePatch)) {
        merged.roles[roleName] = {
          ...(merged.roles[roleName] ?? {}),
          ...rolePatch,
        };
      } else {
        merged.roles[roleName] = rolePatch;
      }
    }
  }
  return merged;
}

export function validateRolesConfig(config) {
  const errors = [];
  if (!config || typeof config !== "object") {
    return ["Role configuration must be a JSON object."];
  }
  if (!Array.isArray(config.supportedRunners) || config.supportedRunners.length === 0) {
    errors.push("`supportedRunners` must be a non-empty array.");
  }
  const supported = new Set(Array.isArray(config.supportedRunners) ? config.supportedRunners : []);
  if (!config.roles || typeof config.roles !== "object") {
    errors.push("`roles` object is missing.");
    return errors;
  }

  for (const roleName of REQUIRED_ROLES) {
    const role = config.roles[roleName];
    if (!role || typeof role !== "object" || Array.isArray(role)) {
      errors.push(`Missing required role \`roles.${roleName}\`.`);
      continue;
    }
    if (typeof role.runner !== "string" || !supported.has(role.runner)) {
      errors.push(
        `Invalid \`roles.${roleName}.runner\`: ${JSON.stringify(role.runner)}. Must be one of: ${[...supported].join(", ")}.`
      );
    }
    if (CLI_RUNNERS.has(role.runner)) {
      if (typeof role.model !== "string" || role.model.trim() === "") {
        errors.push(`Role \`roles.${roleName}\` uses runner \`${role.runner}\` and requires a non-empty \`model\`.`);
      }
    }
    if (roleName === "reviewer" && role.maxRounds !== undefined) {
      if (!Number.isInteger(role.maxRounds) || role.maxRounds < 1) {
        errors.push(`\`roles.reviewer.maxRounds\` must be an integer >= 1 (got ${JSON.stringify(role.maxRounds)}).`);
      }
    }
  }
  return errors;
}

function runCmdCheck(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: opts.timeout ?? 15000,
    cwd: opts.cwd,
  });
  const ok = !res.error && res.status === 0;
  const fullOutput = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  const firstLine = fullOutput.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  return {
    available: ok,
    version: ok ? firstLine : null,
    output: fullOutput,
    error: ok ? null : res.error?.message || fullOutput.slice(0, 400) || `exit ${res.status}`,
  };
}

function copyIfNeeded(srcPath, destPath, force) {
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing plugin template: ${srcPath}`);
  }
  if (fs.existsSync(destPath) && !force) {
    return "skipped";
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const content = fs.readFileSync(srcPath, "utf8").replace(/\r\n/g, "\n");
  fs.writeFileSync(destPath, content, { encoding: "utf8" });
  return "written";
}

function normalizePathForCompare(rawPath) {
  let cleaned = String(rawPath ?? "").trim();
  if (cleaned.startsWith("\\\\?\\") || cleaned.startsWith("//?/")) {
    cleaned = cleaned.slice(4);
  }
  let resolved = path.resolve(cleaned);
  const root = path.parse(resolved).root;
  while (resolved.length > root.length && (resolved.endsWith("\\") || resolved.endsWith("/"))) {
    resolved = resolved.slice(0, -1);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function findCodexProjectEntries(tomlText) {
  const entries = [];
  const lines = tomlText.split(/\r?\n/);
  const headerRe = /^\s*\[projects\.(?:'((?:''|[^'])+)'|"((?:\\.|[^"])+)"|([^\]]+))\]\s*(?:#.*)?$/;

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(headerRe);
    if (!match) continue;
    let rawEntry;
    if (match[1] !== undefined) {
      rawEntry = match[1].replace(/''/g, "'");
    } else if (match[2] !== undefined) {
      rawEntry = match[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    } else {
      rawEntry = (match[3] ?? "").trim();
    }
    entries.push({
      line: i + 1,
      raw: rawEntry,
      normalized: normalizePathForCompare(rawEntry),
    });
  }
  return entries;
}

function findDuplicateProjectEntries(tomlText) {
  const byKey = new Map();
  for (const entry of findCodexProjectEntries(tomlText)) {
    const list = byKey.get(entry.normalized) ?? [];
    list.push(entry);
    byKey.set(entry.normalized, list);
  }
  const duplicates = [];
  for (const [normalized, list] of byKey.entries()) {
    if (list.length > 1) {
      duplicates.push({
        path: normalized,
        lines: list.map((e) => e.line),
      });
    }
  }
  return duplicates;
}

function ensureCodexTrusted(targetDir) {
  const codexDir = path.join(os.homedir(), ".codex");
  const configPath = path.join(codexDir, "config.toml");
  fs.mkdirSync(codexDir, { recursive: true });

  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const normalizedTarget = path.resolve(targetDir);
  const compareTarget = normalizePathForCompare(normalizedTarget);

  const matches = findCodexProjectEntries(existing).filter((e) => e.normalized === compareTarget);
  if (matches.length > 1) {
    return {
      status: "duplicate-detected",
      configPath,
      lines: matches.map((m) => m.line),
      warning: `Duplicate [projects.*] entries found for ${normalizedTarget} at lines ${matches.map((m) => m.line).join(", ")}. Remove duplicates in ${configPath}.`,
    };
  }
  if (matches.length === 1) {
    return { status: "already-trusted", configPath, line: matches[0].line };
  }

  const escapedForToml = normalizedTarget.replace(/'/g, "''");
  const block = `\n[projects.'${escapedForToml}']\ntrust_level = "trusted"\n`;
  const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  const nextContent = `${existing}${sep}${block}`;
  fs.writeFileSync(configPath, nextContent, { encoding: "utf8" });

  // Validate config.toml using `codex features list` when codex is installed; roll back if invalid.
  const verify = runCmdCheck("codex", ["features", "list"]);
  if (!verify.available && /config\.toml/i.test(verify.output || verify.error || "")) {
    fs.writeFileSync(configPath, existing, { encoding: "utf8" });
    failFatal(`Updating ${configPath} caused a Codex config.toml error (rolled back): ${verify.error}`);
  }
  return { status: "added", configPath };
}

function hasPlaywrightDependency(targetDir) {
  const pkgPath = path.join(targetDir, "package.json");
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    return Boolean(deps["@playwright/test"] || deps["playwright"] || deps["playwright-core"]);
  } catch {
    return false;
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: "string", default: process.cwd() },
      "init-git": { type: "boolean", default: false },
      "copy-templates": { type: "boolean", default: false },
      "copy-roles": { type: "boolean", default: false },
      "with-design": { type: "boolean", default: false },
      "trust-codex": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
    },
  });

  const targetDir = path.resolve(values.dir);
  const actions = [];

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
    actions.push({ action: "mkdir", path: targetDir });
  }

  if (values["init-git"]) {
    const gitDir = path.join(targetDir, ".git");
    if (fs.existsSync(gitDir)) {
      actions.push({ action: "init-git", status: "already-exists" });
    } else {
      const res = spawnSync("git", ["init"], {
        cwd: targetDir,
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (res.status !== 0) {
        failFatal(`git init failed: ${res.stderr || res.error?.message}`);
      }
      actions.push({ action: "init-git", status: "initialized" });
    }
  }

  if (values["copy-templates"]) {
    const mappings = [
      [path.join(PLUGIN_ROOT, "templates", "AGENTS.md"), path.join(targetDir, "AGENTS.md")],
      [path.join(PLUGIN_ROOT, "templates", "PRD.template.md"), path.join(targetDir, "PRD.md")],
      [path.join(PLUGIN_ROOT, "templates", "TechStack.template.md"), path.join(targetDir, "TechStack.md")],
    ];
    for (const [src, dest] of mappings) {
      const status = copyIfNeeded(src, dest, values.force);
      actions.push({ action: "copy-template", file: path.basename(dest), status });
    }
  }

  if (values["copy-roles"]) {
    const src = path.join(PLUGIN_ROOT, "config", "roles.json");
    const dest = path.join(targetDir, ".agents", "roles.json");
    const status = copyIfNeeded(src, dest, values.force);
    actions.push({ action: "copy-roles", file: ".agents/roles.json", status });
  }

  if (values["with-design"]) {
    const src = path.join(PLUGIN_ROOT, "templates", "DESIGN.template.md");
    const dest = path.join(targetDir, "DESIGN.md");
    const status = copyIfNeeded(src, dest, values.force);
    actions.push({ action: "copy-design", file: "DESIGN.md", status });
  }

  if (values["trust-codex"]) {
    const res = ensureCodexTrusted(targetDir);
    actions.push({ action: "trust-codex", ...res });
  }

  if (!values.check && actions.length === 0) {
    failFatal("No action specified. Pass --check, --init-git, --copy-templates, --copy-roles, --with-design, or --trust-codex.");
  }

  if (values.check) {
    const errors = [];
    const warnings = [];
    const globalRolesPath = path.join(PLUGIN_ROOT, "config", "roles.json");
    const projectRolesPath = path.join(targetDir, ".agents", "roles.json");

    let effectiveConfig = null;
    try {
      const globalConfig = readJsonFile(globalRolesPath, "global roles.json");
      if (fs.existsSync(projectRolesPath)) {
        const projectConfig = readJsonFile(projectRolesPath, "project .agents/roles.json");
        effectiveConfig = mergeRolesConfig(globalConfig, projectConfig);
      } else {
        effectiveConfig = globalConfig;
      }
      errors.push(...validateRolesConfig(effectiveConfig));
    } catch (err) {
      errors.push(err.message);
    }

    const gitCheck = runCmdCheck("git", ["--version"]);
    if (!gitCheck.available) {
      errors.push(`Required tool \`git\` is unavailable: ${gitCheck.error}`);
    }

    const runnerChecks = {};
    if (effectiveConfig?.roles && errors.length === 0) {
      const usedRunners = new Set(Object.values(effectiveConfig.roles).map((r) => r.runner));
      if (usedRunners.has("codex-cli") || usedRunners.has("codex-mcp")) {
        const codexCheck = runCmdCheck("codex", ["--version"]);
        runnerChecks.codex = {
          available: codexCheck.available,
          version: codexCheck.version,
          error: codexCheck.error,
        };
        if (!codexCheck.available) {
          errors.push(`Configured runner requires \`codex\` CLI, which failed: ${codexCheck.error}`);
        } else {
          // `codex --version` skips config.toml parsing; `codex features list` catches syntax/duplicate keys.
          const codexConfigCheck = runCmdCheck("codex", ["features", "list"]);
          runnerChecks.codexConfig = {
            available: codexConfigCheck.available,
            error: codexConfigCheck.error,
          };
          if (!codexConfigCheck.available) {
            errors.push(`Codex config validation (\`codex features list\`) failed: ${codexConfigCheck.error}`);
          }
          const codexTomlPath = path.join(os.homedir(), ".codex", "config.toml");
          if (fs.existsSync(codexTomlPath)) {
            const dups = findDuplicateProjectEntries(fs.readFileSync(codexTomlPath, "utf8"));
            if (dups.length > 0) {
              errors.push(
                `Duplicate [projects.*] entries detected in ${codexTomlPath}: ${dups.map((d) => `${d.path} (lines ${d.lines.join(",")})`).join("; ")}`
              );
            }
          }
        }
      }
      if (usedRunners.has("claude-cli")) {
        const claudeCheck = runCmdCheck("claude", ["--version"]);
        runnerChecks.claude = {
          available: claudeCheck.available,
          version: claudeCheck.version,
          error: claudeCheck.error,
        };
        if (!claudeCheck.available) {
          errors.push(`Configured runner requires \`claude\` CLI, which failed: ${claudeCheck.error}`);
        }
      }
    }

    const workspaceFiles = {
      git: fs.existsSync(path.join(targetDir, ".git")),
      prd: fs.existsSync(path.join(targetDir, "PRD.md")),
      techStack: fs.existsSync(path.join(targetDir, "TechStack.md")),
      agents: fs.existsSync(path.join(targetDir, "AGENTS.md")),
      design: fs.existsSync(path.join(targetDir, "DESIGN.md")),
      projectRolesOverride: fs.existsSync(projectRolesPath),
    };
    if (!workspaceFiles.git) warnings.push("Missing .git directory (run with --init-git before dev-loop).");
    if (!workspaceFiles.prd) warnings.push("Missing PRD.md (run spec-bootstrap or --copy-templates).");
    if (!workspaceFiles.techStack) warnings.push("Missing TechStack.md (run spec-bootstrap or --copy-templates).");
    if (!workspaceFiles.agents) warnings.push("Missing AGENTS.md (run --copy-templates).");

    if (workspaceFiles.design || hasPlaywrightDependency(targetDir)) {
      const pwCheck = runCmdCheck("npx", ["--no-install", "playwright", "--version"], { cwd: targetDir });
      runnerChecks.playwright = {
        available: pwCheck.available,
        version: pwCheck.version,
        error: pwCheck.error,
      };
      if (!pwCheck.available) {
        warnings.push(
          "UI project detected (DESIGN.md or Playwright dep) but local `playwright` CLI is not installed yet. Run `npm install` and on headless Linux ensure Chromium system deps (`npx playwright install --with-deps chromium`)."
        );
      }
    }

    const report = {
      ok: errors.length === 0,
      pluginRoot: PLUGIN_ROOT,
      targetDir,
      actions,
      tools: {
        git: { available: gitCheck.available, version: gitCheck.version, error: gitCheck.error },
        ...runnerChecks,
      },
      workspace: workspaceFiles,
      effectiveRoles: effectiveConfig?.roles ?? null,
      warnings,
      errors,
    };

    console.log(JSON.stringify(report, null, 2));
    process.exit(errors.length === 0 ? 0 : 1);
  }

  console.log(JSON.stringify({ ok: true, targetDir, actions }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
