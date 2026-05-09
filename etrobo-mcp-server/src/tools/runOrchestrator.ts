import { execFile } from "node:child_process";
import path from "node:path";

function runShell(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile("bash", ["-lc", command], { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const anyErr = error as NodeJS.ErrnoException & { code?: number };
        resolve({
          stdout,
          stderr: `${stderr}\n${anyErr.message}`.trim(),
          code: typeof anyErr.code === "number" ? anyErr.code : null,
        });
        return;
      }
      resolve({ stdout, stderr, code: 0 });
    });
  });
}

function parseOkCodes(raw?: string): Set<number> {
  const text = raw ?? "0";
  const out = new Set<number>();
  for (const token of text.split(",")) {
    const n = Number(token.trim());
    if (Number.isInteger(n)) out.add(n);
  }
  if (out.size === 0) out.add(0);
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object") return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function postJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object") return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function postJsonNoThrow(url: string): Promise<Record<string, unknown> | null> {
  try {
    return await postJson(url);
  } catch {
    return null;
  }
}

async function autoCalibrationConfirmWorker(
  stop: { done: boolean },
  baseUrl: string,
  pollMs: number,
  startupGraceMs: number,
): Promise<void> {
  const latestUrl = `${baseUrl.replace(/\/+$/, "")}/telemetry/latest`;
  const confirmUrl = `${baseUrl.replace(/\/+$/, "")}/commands/calibration-confirm`;
  let lastSentAt = 0;
  await sleep(Math.max(0, startupGraceMs));
  while (!stop.done) {
    const latest = await fetchJson(latestUrl);
    const ok = latest?.ok === true;
    const telemetry = ok && latest ? (latest.telemetry as Record<string, unknown> | undefined) : undefined;
    const stateIdRaw = telemetry?.state_id;
    const stateId = typeof stateIdRaw === "number" ? stateIdRaw : Number(stateIdRaw);
    // Calibration state id == 1
    if (Number.isFinite(stateId) && stateId === 1) {
      const now = Date.now();
      if (now - lastSentAt >= 1000) {
        await postJson(confirmUrl);
        lastSentAt = now;
      }
    }
    await sleep(Math.max(100, pollMs));
  }
}

function flowCommands(mode: "full_record_cycle" | "docker_remote_cycle" | "autotune_actions_trace"): string[] {
  if (mode === "docker_remote_cycle") {
    return ["make build", "make transfer", "make start-remote", "make pull-runs"];
  }
  if (mode === "autotune_actions_trace") {
    return ["make autotune-actions-trace"];
  }
  return ["make full-record", "make pull-runs"];
}

export async function runOrchestratorTool(input?: {
  mode?: "full_record_cycle" | "docker_remote_cycle" | "autotune_actions_trace";
  commands?: string[];
  ok_run_exit_codes?: string;
  timeout_ms?: number;
  dry_run?: boolean;
  ensure_raspi_api?: boolean;
  auto_calibration_confirm?: boolean;
  auto_shutdown?: "never" | "on_success" | "on_failure" | "always";
  control_api_base_url?: string;
  calibration_poll_ms?: number;
  calibration_startup_grace_ms?: number;
}) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const mode = input?.mode ?? "full_record_cycle";
  const commands = (input?.commands && input.commands.length > 0) ? input.commands : flowCommands(mode);
  const okCodes = parseOkCodes(input?.ok_run_exit_codes);
  const timeoutMs = input?.timeout_ms ?? 600000;
  const dryRun = input?.dry_run ?? false;
  const autoCalibrationConfirm = input?.auto_calibration_confirm ?? true;
  const autoShutdown = input?.auto_shutdown ?? "on_success";
  const ensureRaspiApi = input?.ensure_raspi_api ?? (autoCalibrationConfirm || autoShutdown !== "never");
  const controlApiBaseUrl = input?.control_api_base_url ?? process.env.ETROBO_CONTROL_API_BASE_URL ?? "http://192.168.0.23:8080";
  const calibrationPollMs = input?.calibration_poll_ms ?? 500;
  const calibrationStartupGraceMs = input?.calibration_startup_grace_ms ?? 5000;
  const apiBase = controlApiBaseUrl.replace(/\/+$/, "");
  let abortSafetyArmed = !dryRun;
  let abortSafetyTriggered = false;

  const onAbortSignal = () => {
    if (!abortSafetyArmed || abortSafetyTriggered) return;
    abortSafetyTriggered = true;
    void postJsonNoThrow(`${apiBase}/commands/emergency-stop`);
    void postJsonNoThrow(`${apiBase}/commands/shutdown`);
  };
  process.once("SIGINT", onAbortSignal);
  process.once("SIGTERM", onAbortSignal);

  const steps: Array<Record<string, unknown>> = [];
  let allOk = true;
  let raspiApiStep: Record<string, unknown> | null = null;
  if (!dryRun && ensureRaspiApi) {
    const result = await runShell("make raspi-api", repoRoot, Math.min(timeoutMs, 120000));
    const ok = result.code === 0;
    raspiApiStep = {
      command: "make raspi-api",
      exit_code: result.code,
      ok,
      stdout: result.stdout,
      stderr: result.stderr,
    };
    if (!ok) {
      allOk = false;
    }
  }

  try {
    if (!allOk) {
      return {
        action: "run_orchestrator",
        mode,
        repo_root: repoRoot,
        dry_run: dryRun,
        ensure_raspi_api: ensureRaspiApi,
        auto_calibration_confirm: autoCalibrationConfirm,
        auto_shutdown: autoShutdown,
        control_api_base_url: controlApiBaseUrl,
        ok_run_exit_codes: Array.from(okCodes.values()).sort((a, b) => a - b),
        preflight: {
          raspi_api: raspiApiStep,
        },
        steps,
        ok: allOk,
        shutdown: {
          attempted: false,
          ok: null,
          response: null,
        },
      };
    }

    for (const command of commands) {
      if (dryRun) {
        steps.push({ command, skipped: true, ok: true });
        continue;
      }
      const stop = { done: false };
      const worker = autoCalibrationConfirm
        ? autoCalibrationConfirmWorker(stop, controlApiBaseUrl, calibrationPollMs, calibrationStartupGraceMs)
        : null;
      const result = await runShell(command, repoRoot, timeoutMs);
      stop.done = true;
      if (worker) {
        await worker;
      }
      const ok = result.code !== null && okCodes.has(result.code);
      steps.push({
        command,
        exit_code: result.code,
        ok,
        auto_calibration_confirm: autoCalibrationConfirm,
        stdout: result.stdout,
        stderr: result.stderr,
      });
      if (!ok) {
        allOk = false;
        break;
      }
    }

    const shouldShutdown = !dryRun && (
      autoShutdown === "always"
      || (autoShutdown === "on_success" && allOk)
      || (autoShutdown === "on_failure" && !allOk)
    );
    const shutdownResult = shouldShutdown
      ? await postJson(`${apiBase}/commands/shutdown`)
      : null;

    return {
      action: "run_orchestrator",
      mode,
      repo_root: repoRoot,
      dry_run: dryRun,
      ensure_raspi_api: ensureRaspiApi,
      auto_calibration_confirm: autoCalibrationConfirm,
      auto_shutdown: autoShutdown,
      control_api_base_url: controlApiBaseUrl,
      ok_run_exit_codes: Array.from(okCodes.values()).sort((a, b) => a - b),
      preflight: {
        raspi_api: raspiApiStep,
      },
      steps,
      ok: allOk,
      shutdown: {
        attempted: shouldShutdown,
        ok: shouldShutdown ? shutdownResult !== null : null,
        response: shutdownResult,
      },
    };
  } finally {
    abortSafetyArmed = false;
    process.removeListener("SIGINT", onAbortSignal);
    process.removeListener("SIGTERM", onAbortSignal);
  }
}
