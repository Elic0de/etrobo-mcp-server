import { judgeTraceRunTool } from "./judgeTraceRun.js";
import { autotuneCycleTool } from "./autotuneCycle.js";
import { runOrchestratorTool } from "./runOrchestrator.js";
import { tuneActionsTraceLeftTool } from "./tuneActionsTraceLeft.js";
import { waitForStateTool } from "./waitForState.js";

type RunCycleInput = {
  orchestrator?: {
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
  };
  wait_for_state?: {
    state_id?: number;
    state_ids?: number[];
    timeout_ms?: number;
    poll_ms?: number;
    control_api_base_url?: string;
  };
  judge?: {
    state_id?: number;
    mission_id?: number;
    step_id?: number;
    steer_sat_threshold?: number;
  };
  tune?: {
    mission_timeout_ms?: number;
    kp?: number;
    ki?: number;
    kd?: number;
    max_turn_pwm?: number;
    generate_header?: boolean;
  };
};

export async function runCycleTool(input?: RunCycleInput) {
  const orchestrator = await runOrchestratorTool({
    auto_calibration_confirm: input?.orchestrator?.auto_calibration_confirm ?? true,
    auto_shutdown: input?.orchestrator?.auto_shutdown ?? "on_success",
    ...input?.orchestrator,
  });
  if (!orchestrator.ok) {
    return {
      action: "run_cycle",
      ok: false,
      failed_stage: "run_orchestrator",
      orchestrator,
    };
  }

  const waitResult = await waitForStateTool({
    state_id: input?.wait_for_state?.state_id,
    state_ids: input?.wait_for_state?.state_ids ?? [7, 8, 9],
    timeout_ms: input?.wait_for_state?.timeout_ms ?? 120000,
    poll_ms: input?.wait_for_state?.poll_ms ?? 200,
    control_api_base_url: input?.wait_for_state?.control_api_base_url,
  });
  if (!waitResult.ok) {
    return {
      action: "run_cycle",
      ok: false,
      failed_stage: "wait_for_state",
      orchestrator,
      wait_for_state: waitResult,
    };
  }

  const judge = await judgeTraceRunTool(input?.judge);
  const autotune = await autotuneCycleTool();
  const autoInput = autotune.recommended_tune_actions_trace_left_input ?? {};
  const tuneInput = { ...autoInput, ...(input?.tune ?? {}) };
  const tune = await tuneActionsTraceLeftTool(tuneInput);

  return {
    action: "run_cycle",
    ok: true,
    stages: {
      orchestrator,
      wait_for_state: waitResult,
      judge,
      autotune,
      tune,
    },
  };
}
