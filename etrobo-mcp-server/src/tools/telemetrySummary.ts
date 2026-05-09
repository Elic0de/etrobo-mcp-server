import { TelemetryFileClient, mean, numberFrom } from "../clients/telemetryFileClient.js";
import { countPwmSaturated } from "../domain/analysis.js";
import type { TelemetrySummary } from "../etroboModel.js";

export async function getLatestTelemetrySummaryTool(): Promise<{
  run_id: string;
  summary: TelemetrySummary;
}> {
  const run = new TelemetryFileClient().getLatestRun();
  const lineError = run.telemetryRows.map((row) => Math.abs(numberFrom(row, ["line_error"])));
  const speed = run.telemetryRows.map((row) => numberFrom(row, ["actual_speed", "speed"]));

  const summary: TelemetrySummary = {
    line_error_avg: Number(mean(lineError).toFixed(3)),
    line_error_max: Number(Math.max(0, ...lineError).toFixed(3)),
    pwm_saturation_count: countPwmSaturated(run.telemetryRows),
    speed_avg: Number(mean(speed).toFixed(3)),
  };

  return {
    run_id: run.runId,
    summary,
  };
}
