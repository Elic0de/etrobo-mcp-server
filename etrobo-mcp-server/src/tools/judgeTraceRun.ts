import { TelemetryFileClient, mean, numberFrom } from "../clients/telemetryFileClient.js";
import type { TelemetryRow } from "../utils/types.js";

function abs(v: number): number {
  return Math.abs(v);
}

function stddev(values: number[]): number {
  if (values.length <= 1) return 0;
  const m = mean(values);
  const varSum = values.reduce((acc, v) => acc + (v - m) * (v - m), 0);
  return Math.sqrt(varSum / values.length);
}

function rms(values: number[]): number {
  if (values.length === 0) return 0;
  const m = values.reduce((acc, v) => acc + (v * v), 0) / values.length;
  return Math.sqrt(m);
}

export async function judgeTraceRunTool(input?: {
  state_id?: number;
  mission_id?: number;
  step_id?: number;
  steer_sat_threshold?: number;
}) {
  const stateId = input?.state_id ?? 5;
  const missionId = input?.mission_id;
  const stepId = input?.step_id;
  const steerSatThreshold = input?.steer_sat_threshold ?? 27;

  const run = new TelemetryFileClient().getLatestRun();
  const rows = run.telemetryRows.filter((row) => {
    if (numberFrom(row, ["state_id"]) !== stateId) return false;
    if (missionId !== undefined && numberFrom(row, ["mission_id"]) !== missionId) return false;
    if (stepId !== undefined && numberFrom(row, ["script_step_id"]) !== stepId) return false;
    return true;
  });

  const lineErrF = rows.map((r) => numberFrom(r, ["line_error_filtered"]));
  const steer = rows.map((r) => numberFrom(r, ["steer_cmd"]));
  const actualTurn = rows.map((r) => numberFrom(r, ["actual_turn"]));
  const phaseElapsed = rows.map((r) => numberFrom(r, ["phase_elapsed_ms"]));
  const distanceMm = rows.map((r) => numberFrom(r, ["distance_mm"]));
  const satCount = steer.filter((v) => abs(v) >= steerSatThreshold).length;

  const endRow = run.telemetryRows[run.telemetryRows.length - 1] ?? {};
  const endStateId = numberFrom(endRow, ["state_id"]);

  return {
    action: "judge_trace_run",
    run_id: run.runId,
    telemetry_path: run.telemetryPath,
    filters: {
      state_id: stateId,
      mission_id: missionId ?? null,
      step_id: stepId ?? null,
    },
    summary: {
      sample_count: rows.length,
      end_state_id: endStateId,
      max_distance_mm: distanceMm.length > 0 ? Math.max(...distanceMm) : 0,
      max_phase_elapsed_ms: phaseElapsed.length > 0 ? Math.max(...phaseElapsed) : 0,
      line_error_filtered_rms: rms(lineErrF),
      line_error_filtered_stddev: stddev(lineErrF),
      steer_cmd_stddev: stddev(steer),
      actual_turn_stddev: stddev(actualTurn),
      steer_saturation_count: satCount,
      steer_saturation_ratio: rows.length > 0 ? satCount / rows.length : 0,
    },
    note: "facts only: state-filtered telemetry judge",
  };
}

