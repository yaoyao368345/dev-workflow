#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { mergeRolesConfig } from "./bootstrap.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const USAGE = `Usage: node run-codex.mjs --mode <executor|reviewer> [options]

Options:
  --mode <executor|reviewer>   Required. Role mode to run.
  --dir <path>                 Target repository root (default: cwd).
  --prompt-file <path>         Read prompt text from UTF-8 file (else reads stdin).
  --resume <thread_id>         Executor rework mode: resume existing Codex thread.
  --round <number>             Reviewer round number (adds convergence hint when >= 2).
  --include-staged-diff        Reviewer mode: append \`git diff --cached\` and count lines.
  --diff-warn-lines <number>   Warn when staged diff exceeds this line count (default: 1500).
  --model <name>               Override model from roles.json.
  --fallback-model <name>      Override fallbackModel from roles.json.
  --reasoning-effort <level>   Override reasoningEffort from roles.json.
  --sandbox <mode>             Override sandbox (default: workspace-write / read-only).
  --log-dir <path>             Directory for raw JSONL logs (default: os tmpdir).
  --timeout-ms <number>        Command timeout in ms (default: 1200000 / 20m).
  --help                       Show this help message.
`;

function loadEffectiveRole(targetDir, roleName) {
  const globalPath = path.join(PLUGIN_ROOT, "config", "roles.json");
  const globalCfg = JSON.parse(fs.readFileSync(globalPath, "utf8"));
  const projectPath = path.join(targetDir, ".agents", "roles.json");
  const effective = fs.existsSync(projectPath)
    ? mergeRolesConfig(globalCfg, JSON.parse(fs.readFileSync(projectPath, "utf8")))
    : globalCfg;
  return effective.roles?.[roleName] ?? {};
}

function readPromptText(promptFile) {
  if (promptFile) {
    return fs.readFileSync(path.resolve(promptFile), "utf8");
  }
  if (!process.stdin.isTTY) {
    return fs.readFileSync(0, "utf8");
  }
  throw new Error("Prompt is required via --prompt-file <path> or piped stdin.");
}

function getStagedDiff(targetDir) {
  const diffRes = spawnSync("git", ["-C", targetDir, "diff", "--cached"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
  });
  if (diffRes.error || diffRes.status !== 0) {
    throw new Error(`Failed to read staged diff: ${diffRes.error?.message || diffRes.stderr || `exit ${diffRes.status}`}`);
  }
  const statRes = spawnSync("git", ["-C", targetDir, "diff", "--cached", "--stat"], {
    encoding: "utf8",
    shell: false,
  });
  const diffText = diffRes.stdout ?? "";
  const diffLines = diffText === "" ? 0 : diffText.split(/\r?\n/).length;
  const statSummary = (statRes.stdout ?? "").trim().split(/\r?\n/).at(-1) ?? "";
  return { diffText, diffLines, statSummary };
}

function parseCodexJsonl(stdoutText) {
  let threadId = null;
  let lastMessage = "";
  let usage = null;
  let streamError = null;
  const lines = (stdoutText ?? "").split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (evt.type === "thread.started" && typeof evt.thread_id === "string") {
      threadId = evt.thread_id;
    } else if (!threadId && typeof evt.thread_id === "string") {
      threadId = evt.thread_id;
    }
    if (evt.type === "turn.completed" && evt.usage) {
      usage = evt.usage;
    }
    if (evt.type === "error" || evt.type === "turn.failed") {
      streamError = evt.message || evt.error?.message || JSON.stringify(evt);
    }
    if (evt.type === "item.completed" && evt.item) {
      const item = evt.item;
      if (item.type === "agent_message" || item.type === "message") {
        if (typeof item.text === "string" && item.text.trim()) {
          lastMessage = item.text;
        } else if (Array.isArray(item.content)) {
          const joined = item.content
            .map((part) => (typeof part?.text === "string" ? part.text : ""))
            .filter(Boolean)
            .join("\n");
          if (joined.trim()) lastMessage = joined;
        }
      }
    }
  }
  return { threadId, lastMessage, usage, streamError };
}

function shouldFallback(exitCode, streamError, stderrText) {
  if (exitCode === 0 && !streamError) return false;
  const combined = `${streamError ?? ""}\n${stderrText ?? ""}`;
  return /model|not found|unsupported|rate.?limit|quota|capacity|overloaded|429|502|503|504|temporarily unavailable/i.test(
    combined
  );
}

function invokeCodex({ mode, targetDir, resumeId, model, reasoningEffort, sandbox, prompt, timeoutMs }) {
  const args = resumeId
    ? ["exec", "resume", resumeId, "--json", "-m", model]
    : ["exec", "--json", "-s", sandbox, "-m", model];

  if (mode === "reviewer" && !resumeId) {
    args.splice(1, 0, "--ephemeral");
  }
  if (reasoningEffort) {
    args.push("-c", `model_reasoning_effort=${reasoningEffort}`);
  }
  if (!resumeId) {
    args.push("-C", targetDir);
  }
  args.push("-");

  // On Windows, codex may be a .cmd shim; shell: true ensures resolution while stdin carries prompt safely.
  const res = spawnSync("codex", args, {
    cwd: targetDir,
    input: prompt,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    shell: process.platform === "win32",
  });

  const parsed = parseCodexJsonl(res.stdout ?? "");
  const exitCode = res.status ?? (res.error ? 1 : 0);
  const errorText = res.error?.message || parsed.streamError || (exitCode !== 0 ? (res.stderr ?? "").trim().slice(0, 800) : null);

  return {
    exitCode,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    threadId: parsed.threadId ?? resumeId ?? null,
    lastMessage: parsed.lastMessage,
    usage: parsed.usage,
    error: errorText,
  };
}

function parseVerdict(text) {
  const match = String(text ?? "").match(/VERDICT:\s*(PASS|REJECT)\b/i);
  return match ? match[1].toUpperCase() : null;
}

function main() {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      dir: { type: "string", default: process.cwd() },
      "prompt-file": { type: "string" },
      resume: { type: "string" },
      round: { type: "string" },
      "include-staged-diff": { type: "boolean", default: false },
      "diff-warn-lines": { type: "string", default: "1500" },
      model: { type: "string" },
      "fallback-model": { type: "string" },
      "reasoning-effort": { type: "string" },
      sandbox: { type: "string" },
      "log-dir": { type: "string" },
      "timeout-ms": { type: "string", default: "1200000" },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const mode = values.mode;
  if (mode !== "executor" && mode !== "reviewer") {
    console.error("[run-codex] ERROR: --mode must be 'executor' or 'reviewer'.");
    process.exit(1);
  }
  if (mode === "reviewer" && values.resume) {
    console.error("[run-codex] ERROR: reviewer mode must stay ephemeral and cannot use --resume.");
    process.exit(1);
  }

  const targetDir = path.resolve(values.dir);
  const roleConfig = loadEffectiveRole(targetDir, mode);
  const primaryModel = values.model || roleConfig.model;
  const fallbackModel = values["fallback-model"] ?? roleConfig.fallbackModel ?? null;
  const reasoningEffort = values["reasoning-effort"] || roleConfig.reasoningEffort || "";
  const sandbox = values.sandbox || roleConfig.sandbox || (mode === "reviewer" ? "read-only" : "workspace-write");
  const diffWarnLines = Number.parseInt(values["diff-warn-lines"], 10) || 1500;
  const timeoutMs = Number.parseInt(values["timeout-ms"], 10) || 1200000;
  const round = values.round ? Number.parseInt(values.round, 10) : null;

  if (!primaryModel) {
    console.error(`[run-codex] ERROR: No model configured for role '${mode}'.`);
    process.exit(1);
  }

  let prompt = readPromptText(values["prompt-file"]);
  let diffLines = 0;
  let diffStatSummary = null;
  let diffWarning = null;

  if (mode === "reviewer" && round && round >= 2) {
    const scopeHint =
      round >= 3
        ? `\n\n[Reviewer Convergence Rule — Round ${round}]\nYou are in Round ${round} (convergence mode). Verify whether previous Blockers are closed and check only for regressions or P0 bugs introduced by this round's fix. Do NOT raise brand-new hypothetical edge-case P1s on untouched code; log any non-P0 suggestions under Non-blocking (P2).\n`
        : `\n\n[Reviewer Re-Review — Round ${round}]\nPrioritize verifying closure of Round 1 Blockers and checking for regressions. Classify local microsecond TOCTOU, secondary EIO during rollback, and unspecified crash windows as Non-blocking (P2).\n`;
    prompt = `${prompt}${scopeHint}`;
  }

  if (values["include-staged-diff"]) {
    const { diffText, diffLines: lines, statSummary } = getStagedDiff(targetDir);
    diffLines = lines;
    diffStatSummary = statSummary;
    if (diffLines === 0) {
      console.error("[run-codex] ERROR: --include-staged-diff specified, but `git diff --cached` is empty.");
      process.exit(1);
    }
    if (diffLines > diffWarnLines) {
      diffWarning = `Staged diff has ${diffLines} lines (exceeds recommended ${diffWarnLines}-line single-task budget). Consider splitting oversized tasks to avoid multi-round review loops.`;
    }
    prompt = `${prompt}\n\n--- git diff --cached ---\n${diffText}`;
  }

  const logDir = values["log-dir"] ? path.resolve(values["log-dir"]) : path.join(os.tmpdir(), "dev-workflow-codex-logs");
  fs.mkdirSync(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  let modelUsed = primaryModel;
  let fallbackUsed = false;
  let run = invokeCodex({
    mode,
    targetDir,
    resumeId: values.resume,
    model: primaryModel,
    reasoningEffort,
    sandbox,
    prompt,
    timeoutMs,
  });

  if (fallbackModel && fallbackModel !== primaryModel && shouldFallback(run.exitCode, run.error, run.stderr)) {
    modelUsed = fallbackModel;
    fallbackUsed = true;
    run = invokeCodex({
      mode,
      targetDir,
      resumeId: values.resume,
      model: fallbackModel,
      reasoningEffort,
      sandbox,
      prompt,
      timeoutMs,
    });
  }

  const logPath = path.join(logDir, `${mode}-${stamp}.jsonl`);
  fs.writeFileSync(
    logPath,
    `${run.stdout}${run.stderr ? `\n--- STDERR ---\n${run.stderr}\n` : ""}`,
    { encoding: "utf8" }
  );

  const ok = run.exitCode === 0 && !run.error && Boolean(run.lastMessage);
  const result = {
    ok,
    mode,
    modelUsed,
    fallbackUsed,
    threadId: run.threadId,
    exitCode: run.exitCode,
    ...(mode === "reviewer" ? { round: round ?? 1, verdict: parseVerdict(run.lastMessage) } : {}),
    ...(values["include-staged-diff"] ? { diffLines, diffStatSummary, diffWarning } : {}),
    usage: run.usage,
    logPath,
    error: ok ? null : run.error || "No final agent message returned from codex.",
    lastMessage: run.lastMessage,
  };

  console.log(JSON.stringify(result, null, 2));
  process.exit(ok ? 0 : 1);
}

main();
