import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { countLineLost, summarizeMotion } from "../domain/analysis.js";

export async function getLatestRunTool() {
  const client = new TelemetryFileClient();
  const run = client.getLatestRun();
  const motion = summarizeMotion(run.telemetryRows);
  const status = Number(run.meta.events_count ?? 0) > 0 ? "completed_or_faulted" : "unknown";

  return {
    run_id: run.runId,
    executed_at: run.meta.finalized_at ?? null,
    used_config: {
      missions_left: "missions_left.yml",
      missions_right: "missions_right.yml",
      config_hash: run.telemetryRows.at(-1)?.config_hash ?? null,
      selected_profile_id: run.telemetryRows.at(-1)?.selected_profile_id ?? null,
    },
    status,
    line_lost_count: countLineLost(run.telemetryRows),
    avg_speed: motion.avg_actual_speed,
    max_pwm: motion.max_pwm,
    anomaly_flags: {
      recovery_seen: run.telemetryRows.some((r) => Number(r.is_recovery ?? 0) === 1),
      battery_low_seen: run.telemetryRows.some((r) => (Number(r.flags ?? 0) & 64) !== 0),
      sensor_invalid_seen: run.telemetryRows.some((r) => (Number(r.flags ?? 0) & 128) !== 0),
    },
    telemetry_rows: run.telemetryRows.length,
    paths: {
      run_dir: run.runDir,
      telemetry_csv: run.telemetryPath,
      events_csv: run.eventsPath,
    },
  };
}
