import { execFile } from "node:child_process";
import path from "node:path";
import { analyzeLatestRunTool } from "./analyzeLatestRun.js";
import { autotuneCycleTool } from "./autotuneCycle.js";
import { calibrationControlTool } from "./calibrationControl.js";
import { shutdownRunTool, startRunTool } from "./controlRun.js";
import { judgeTraceRunTool } from "./judgeTraceRun.js";
import { setMissionProfileConfigTool } from "./missionProfileConfig.js";
import { tuneActionsTraceLeftTool } from "./tuneActionsTraceLeft.js";
import { tuneTraceProfileTool } from "./tuneTraceProfile.js";
import { waitForStateTool } from "./waitForState.js";

function runShell(command: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("bash", ["-lc", command], { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const anyErr = error as NodeJS.ErrnoException & { code?: number };
        resolve({
          code: typeof anyErr.code === "number" ? anyErr.code : null,
          stdout,
          stderr: `${stderr}\n${anyErr.message}`.trim(),
        });
        return;
      }
      resolve({ code: 0, stdout, stderr });
    });
  });
}

type RunOneCycleInput = {
  preflight?: {
    build?: boolean;
    transfer?: boolean;
    start_remote?: boolean;
    start_remote_mode?: "detach" | "probe";
    start_remote_probe_seconds?: number;
    start_remote_timeout_is_success?: boolean;
    ensure_raspi_api?: boolean;
    pull_runs_before_analyze?: boolean;
    remote_archive_after_pull?: boolean;
    pull_runs_after_shutdown?: boolean;
    remote_archive_after_shutdown?: boolean;
    stop_remote_api_after_shutdown?: boolean;
    timeout_ms?: number;
  };
  profile_config?: {
    profile_id?: number;
    profile_name?: string;
    enable_select_state?: boolean;
    auto_confirm_ms?: number;
    generate_header?: boolean;
    control_api_base_url?: string;
  };
  calibration?: {
    enabled?: boolean;
    apply_values?: { black: number; white: number; blue: number; edge_sign?: 1 | -1 };
    auto_confirm?: boolean;
  };
  start_run?: {
    mission_start_id?: number;
    mission_end_id?: number;
    ttl_ms?: number;
  };
  wait?: {
    state_ids?: number[];
    timeout_ms?: number;
    poll_ms?: number;
    stable_count?: number;
  };
  tune?: {
    auto_apply?: boolean;
    profile_id?: number;
    course?: "left" | "right";
    mission_timeout_ms?: number;
    kp?: number;
    ki?: number;
    kd?: number;
    max_turn_pwm?: number;
    generate_header?: boolean;
  };
  always_shutdown?: boolean;
};

function buildPlaybook(failedStage: string | null, analyzeResult?: any, waitResult?: any): string[] {
  if (failedStage === "build") {
    return ["make build のstderrを確認", "make verify を実行", "設定差分を見直して再実行"];
  }
  if (failedStage === "start_remote" || failedStage === "raspi_api") {
    return ["通信先IPとサービス状態を確認", "make remote-api-status を確認", "必要なら make stop-remote-api && make start-remote-api"];
  }
  if (failedStage === "wait_for_state") {
    return ["stop_run を実行して安全停止", "latest telemetry の state_id 推移を確認", "timeout_ms を延長して再実行"];
  }
  if (failedStage === "calibration_apply" || failedStage === "calibration_confirm") {
    return ["make remote-api-status を確認", "debug socket/transport の疎通を確認", "calibration state_id=1 を確認して再実行"];
  }
  if (waitResult?.matched_state_id === 8) {
    return ["FailSafe原因を logs/events で確認", "check_motor_health を実行", "原因修正後に run_one_cycle を再実行"];
  }
  if (analyzeResult?.result === "unstable_line_trace") {
    return ["autotune提案を適用済みか確認", "compare_runs で改善率を確認", "必要なら target brightness と pid を微調整"];
  }
  return ["compare_runs で前回比を確認", "改善が小さければ ki/kd を小刻みに調整", "安定後に本番プロファイルへ反映"];
}

function readAcceptedFlag(v: unknown): boolean | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const resp = o.response;
  if (!resp || typeof resp !== "object") return null;
  const accepted = (resp as Record<string, unknown>).accepted;
  return typeof accepted === "boolean" ? accepted : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


function buildDecision(failedStage: string | null, analyzeResult?: any, waitResult?: any) {
  if (failedStage) {
    return {
      status: "failed",
      failed_stage: failedStage,
      why: `run_one_cycle failed at ${failedStage}`,
      recommended_next_tool: failedStage === "wait_for_state" ? "stop_run" : "validate_workspace",
    };
  }
  if (waitResult?.matched_state_id === 8) {
    return {
      status: "completed_with_failsafe",
      failed_stage: null,
      why: "cycle reached FailSafe state",
      recommended_next_tool: "check_motor_health",
    };
  }
  if (analyzeResult?.result === "unstable_line_trace") {
    return {
      status: "completed_unstable",
      failed_stage: null,
      why: "analysis indicates unstable line trace",
      recommended_next_tool: "compare_runs",
    };
  }
  return {
    status: "completed_stable_or_improving",
    failed_stage: null,
    why: "cycle completed and no critical instability was detected",
    recommended_next_tool: "compare_runs",
  };
}

export async function runOneCycleTool(input?: RunOneCycleInput) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const pre = input?.preflight ?? {};
  const controlApiBaseUrl = input?.profile_config?.control_api_base_url;
  const timeoutMs = pre.timeout_ms ?? 600000;
  const results: Record<string, unknown> = {};
  const shouldPullRunsAfterShutdown = pre.pull_runs_after_shutdown ?? true;
  const shouldRemoteArchiveAfterShutdown = pre.remote_archive_after_shutdown ?? true;
  const shouldStopRemoteApiAfterShutdown = pre.stop_remote_api_after_shutdown ?? false;
  const startedAt = Date.now();
  let currentStage = "preflight";

  const throwIfTimedOut = () => {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`run_one_cycle timeout: elapsed>${timeoutMs}ms stage=${currentStage}`);
    }
  };

  const runShutdownSequence = async () => {
    if (input?.always_shutdown ?? true) {
      results.shutdown = await shutdownRunTool({ control_api_base_url: controlApiBaseUrl });
      if (shouldStopRemoteApiAfterShutdown) {
        results.stop_remote_api = await runShell("make stop-remote-api", repoRoot, Math.min(timeoutMs, 120000));
      }
    }
    if (shouldPullRunsAfterShutdown) {
      results.pull_runs = await runShell("make pull-runs", repoRoot, Math.min(timeoutMs, 300000));
    }
    if (shouldRemoteArchiveAfterShutdown) {
      results.remote_archive_runs = await runShell("make remote-archive-runs", repoRoot, Math.min(timeoutMs, 300000));
    }
  };

  try {

  if (pre.build ?? true) {
    currentStage = "build";
    throwIfTimedOut();
    const r = await runShell("make build", repoRoot, timeoutMs);
    results.build = r;
    if (r.code !== 0) {
      const failedStage = "build";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
  }
  if (pre.transfer ?? true) {
    currentStage = "transfer";
    throwIfTimedOut();
    const r = await runShell("make transfer", repoRoot, timeoutMs);
    results.transfer = r;
    if (r.code !== 0) {
      const failedStage = "transfer";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
  }
  if (pre.start_remote ?? true) {
    currentStage = "start_remote";
    throwIfTimedOut();
    const startMode = pre.start_remote_mode ?? "detach";
    const probeSec = pre.start_remote_probe_seconds ?? 20;
    const timeoutIsSuccess = pre.start_remote_timeout_is_success ?? true;
    const startCmd = startMode === "detach"
      ? "make start-remote-detach"
      : `timeout ${probeSec}s make start-remote`;
    const r = await runShell(startCmd, repoRoot, timeoutMs);
    results.start_remote = r;
    const startRemoteOk = r.code === 0 || (startMode === "probe" && timeoutIsSuccess && r.code === 124);
    if (!startRemoteOk) {
      const failedStage = "start_remote";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
    if (startMode === "probe" && r.code === 124 && timeoutIsSuccess) {
      results.start_remote_note = "start-remote is long-running; timeout treated as startup success";
    }
  }
  if (pre.ensure_raspi_api ?? true) {
    currentStage = "raspi_api";
    throwIfTimedOut();
    const r = await runShell("make start-remote-api", repoRoot, Math.min(timeoutMs, 120000));
    results.raspi_api = r;
    if (r.code !== 0) {
      const failedStage = "raspi_api";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
  }

  if (input?.calibration?.enabled ?? true) {
    currentStage = "wait_for_calibration_state";
    throwIfTimedOut();
    const waitCalibration = await waitForStateTool({
      state_ids: [1],
      timeout_ms: 30000,
      poll_ms: 200,
      stable_count: 2,
      control_api_base_url: controlApiBaseUrl,
    });
    results.wait_for_calibration_state = waitCalibration;
    if (!waitCalibration.ok) {
      const failedStage = "wait_for_calibration_state";
      await runShutdownSequence();
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage, undefined, waitCalibration),
        playbook: buildPlaybook(failedStage, undefined, waitCalibration),
        stages: results,
      };
    }

    currentStage = "calibration_apply";
    throwIfTimedOut();
    const defaultCalibrationValues = { black: 4, white: 94, blue: 49 as number, edge_sign: 1 as 1 | -1 };
    const applyValues = input?.calibration?.apply_values ?? defaultCalibrationValues;
    results.calibration_apply = await calibrationControlTool({
      operation: "apply_values",
      ...applyValues,
      control_api_base_url: controlApiBaseUrl,
    });
    if (readAcceptedFlag(results.calibration_apply) === false) {
      const failedStage = "calibration_apply";
      await runShutdownSequence();
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
    if (input?.calibration?.auto_confirm ?? true) {
      let confirmed = false;
      for (let i = 0; i < 3; i += 1) {
        results.calibration_confirm = await calibrationControlTool({
          operation: "confirm",
          control_api_base_url: controlApiBaseUrl,
        });
        if (readAcceptedFlag(results.calibration_confirm) !== false) {
          confirmed = true;
          break;
        }
        await sleep(300);
      }
      if (!confirmed) {
        const failedStage = "calibration_confirm";
        await runShutdownSequence();
        return {
          action: "run_one_cycle",
          ok: false,
          failed_stage: failedStage,
          decision: buildDecision(failedStage),
          playbook: buildPlaybook(failedStage),
          stages: results,
        };
      }
    }
  }

  const profileConfig = input?.profile_config;
  if (!profileConfig) {
    const failedStage = "profile_config_required";
    await runShutdownSequence();
    return {
      action: "run_one_cycle",
      ok: false,
      failed_stage: failedStage,
      decision: {
        status: "failed",
        failed_stage: failedStage,
        why: "profile_config is required. ask user to specify profile_id (e.g. 11).",
        recommended_next_tool: "set_mission_profile_config",
      },
      playbook: ["profile_id をユーザー確認", "run_one_cycle を profile_config.profile_id 指定で再実行"],
      stages: results,
    };
  }

  if (profileConfig) {
    if (profileConfig.profile_id !== undefined) {
      currentStage = "wait_for_config_select_state";
      throwIfTimedOut();
      const waitConfigSelect = await waitForStateTool({
        state_ids: [2],
        timeout_ms: 30000,
        poll_ms: 200,
        stable_count: 2,
        control_api_base_url: controlApiBaseUrl,
      });
      results.wait_for_config_select_state = waitConfigSelect;
      if (!waitConfigSelect.ok) {
        const failedStage = "wait_for_config_select_state";
        await runShutdownSequence();
        return {
          action: "run_one_cycle",
          ok: false,
          failed_stage: failedStage,
          decision: buildDecision(failedStage, undefined, waitConfigSelect),
          playbook: buildPlaybook(failedStage, undefined, waitConfigSelect),
          stages: results,
        };
      }
    }

    currentStage = "profile_config";
    throwIfTimedOut();
    const profile = await setMissionProfileConfigTool({
      profile_id: profileConfig.profile_id,
      profile_name: profileConfig.profile_name,
      enable_select_state: profileConfig.enable_select_state,
      auto_confirm_ms: profileConfig.auto_confirm_ms ?? 1500,
      generate_header: profileConfig.generate_header ?? true,
      control_api_base_url: profileConfig.control_api_base_url,
    });
    results.profile_config = profile;
  }

  currentStage = "start_run";
  throwIfTimedOut();
  const run = await startRunTool({
    mission_start_id: input?.start_run?.mission_start_id ?? 1,
    mission_end_id: input?.start_run?.mission_end_id ?? 1,
    ttl_ms: input?.start_run?.ttl_ms ?? 1200,
    control_api_base_url: controlApiBaseUrl,
  });
  results.start_run = run;

  currentStage = "wait_for_state";
  throwIfTimedOut();
  const wait = await waitForStateTool({
    state_ids: input?.wait?.state_ids ?? [7, 8, 9],
    timeout_ms: input?.wait?.timeout_ms ?? 120000,
    poll_ms: input?.wait?.poll_ms ?? 200,
    stable_count: input?.wait?.stable_count ?? 2,
    control_api_base_url: controlApiBaseUrl,
  });
  results.wait_for_state = wait;
  if (!wait.ok) {
    const failedStage = "wait_for_state";
    await runShutdownSequence();
    return {
      action: "run_one_cycle",
      ok: false,
      failed_stage: failedStage,
      decision: buildDecision(failedStage, undefined, wait),
      playbook: buildPlaybook(failedStage, undefined, wait),
      stages: results,
    };
  }

  currentStage = "shutdown";
  await runShutdownSequence();

  if (shouldPullRunsAfterShutdown) {
    const r = results.pull_runs as { code?: number } | undefined;
    if (r && r.code !== undefined && r.code !== 0) {
      const failedStage = "pull_runs";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
  }
  if (shouldRemoteArchiveAfterShutdown) {
    const r = results.remote_archive_runs as { code?: number } | undefined;
    if (r && r.code !== undefined && r.code !== 0) {
      const failedStage = "remote_archive_runs";
      return {
        action: "run_one_cycle",
        ok: false,
        failed_stage: failedStage,
        decision: buildDecision(failedStage),
        playbook: buildPlaybook(failedStage),
        stages: results,
      };
    }
  }

  currentStage = "analyze_latest_run";
  throwIfTimedOut();
  const analyze = await analyzeLatestRunTool();
  const judge = await judgeTraceRunTool();
  const autotune = await autotuneCycleTool();
  results.analyze_latest_run = analyze;
  results.judge_trace_run = judge;
  results.autotune_cycle = autotune;

  if (input?.tune?.auto_apply ?? true) {
    currentStage = "tune";
    throwIfTimedOut();
    const autoInput = autotune.recommended_tune_actions_trace_left_input ?? {};
    const tuneInput = {
      ...autoInput,
      mission_timeout_ms: input?.tune?.mission_timeout_ms,
      kp: input?.tune?.kp ?? autoInput.kp,
      ki: input?.tune?.ki ?? autoInput.ki,
      kd: input?.tune?.kd ?? autoInput.kd,
      max_turn_pwm: input?.tune?.max_turn_pwm,
      generate_header: input?.tune?.generate_header ?? true,
    };
    const effectiveTuneProfileId = input?.tune?.profile_id ?? profileConfig.profile_id;
    if (effectiveTuneProfileId !== undefined) {
      results.tune_trace_profile = await tuneTraceProfileTool({
        profile_id: effectiveTuneProfileId,
        course: input?.tune?.course,
        ...tuneInput,
      });
    } else {
      results.tune_actions_trace_left = await tuneActionsTraceLeftTool(tuneInput);
    }
  }

  return {
    action: "run_one_cycle",
    ok: true,
    failed_stage: null,
    decision: buildDecision(null, analyze, wait),
    playbook: buildPlaybook(null, analyze, wait),
    stages: results,
    recommended_next_tool: buildDecision(null, analyze, wait).recommended_next_tool,
  };
  } catch (error) {
    results.error = { message: error instanceof Error ? error.message : String(error), stage: currentStage };
    try {
      await runShutdownSequence();
    } catch (shutdownError) {
      results.shutdown_error = shutdownError instanceof Error ? shutdownError.message : String(shutdownError);
    }
    const failedStage = currentStage;
    return {
      action: "run_one_cycle",
      ok: false,
      failed_stage: failedStage,
      decision: buildDecision(failedStage),
      playbook: buildPlaybook(failedStage),
      stages: results,
    };
  }
}
