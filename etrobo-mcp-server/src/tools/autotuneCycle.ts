import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { suggestPidFromRows } from "../domain/analysis.js";
import { analyzeLatestRunTool } from "./analyzeLatestRun.js";
import { judgeTraceRunTool } from "./judgeTraceRun.js";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function readCurrentTraceLeftPid(): { kp: number; ki: number; kd: number } | null {
  try {
    const repoRoot = path.resolve(process.cwd(), "..");
    const yamlPath = path.join(repoRoot, "spike", "config", "actions_trace_left.yaml");
    if (!fs.existsSync(yamlPath)) return null;
    const root = YAML.parse(fs.readFileSync(yamlPath, "utf-8")) as any;
    const pid = root?.missions?.[0]?.steps?.[0]?.trace?.pid;
    const kp = typeof pid?.kp === "number" ? pid.kp : undefined;
    const ki = typeof pid?.ki === "number" ? pid.ki : undefined;
    const kd = typeof pid?.kd === "number" ? pid.kd : undefined;
    if (kp === undefined || ki === undefined || kd === undefined) return null;
    return { kp, ki, kd };
  } catch {
    return null;
  }
}

export async function autotuneCycleTool(input?: {
  kp_min?: number;
  kp_max?: number;
  ki_min?: number;
  ki_max?: number;
  kd_min?: number;
  kd_max?: number;
}) {
  const run = new TelemetryFileClient().getLatestRun();
  const currentPid = readCurrentTraceLeftPid();
  const suggest = suggestPidFromRows(run.telemetryRows, currentPid ?? undefined);
  const latest = await analyzeLatestRunTool();
  const judge = await judgeTraceRunTool();

  const tuned = {
    kp: clamp(suggest.recommended_kp, input?.kp_min ?? 0, input?.kp_max ?? 5),
    ki: clamp(suggest.recommended_ki, input?.ki_min ?? 0, input?.ki_max ?? 1),
    kd: clamp(suggest.recommended_kd, input?.kd_min ?? 0, input?.kd_max ?? 5),
  };

  const riskLevel =
    latest.result === "unstable_line_trace" && latest.confidence >= 0.8
      ? "medium"
      : latest.result === "stable"
        ? "low"
        : "high";

  return {
    action: "autotune_cycle",
    applied: false,
    run_id: run.runId,
    diagnosis: latest,
    judge,
    proposal: {
      base_pid: suggest.base_pid,
      pid: tuned,
      reasons: suggest.reasons,
      risks: suggest.risks,
      next_validation_points: suggest.next_validation_points,
    },
    recommended_tune_actions_trace_left_input: {
      kp: tuned.kp,
      ki: tuned.ki,
      kd: tuned.kd,
      generate_header: true,
    },
    decision: {
      risk_level: riskLevel,
      why_not_apply: "autotune_cycleは提案専用です。適用はtune_actions_trace_leftを明示的に実行してください。",
      recommended_next_tool: "tune_actions_trace_left",
    },
    note: "facts only: observe -> analyze -> decide -> apply",
  };
}
