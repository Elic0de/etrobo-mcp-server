import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { analyzeLineTrace } from "../domain/analysis.js";

function improvementPctLowerIsBetter(before: number, after: number): string {
  if (before === 0) return "0%";
  const v = ((before - after) / Math.abs(before)) * 100;
  const sign = v >= 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

export async function compareRunsTool(input: { runA: string; runB: string }) {
  const client = new TelemetryFileClient();
  const a = client.getRunById(input.runA);
  const b = client.getRunById(input.runB);

  const am = analyzeLineTrace(a.telemetryRows);
  const bm = analyzeLineTrace(b.telemetryRows);

  const improved = bm.line_error_amplitude < am.line_error_amplitude;

  return {
    runA: input.runA,
    runB: input.runB,
    improved,
    diff: {
      line_error_max: improvementPctLowerIsBetter(am.line_error_amplitude, bm.line_error_amplitude),
      stability: improvementPctLowerIsBetter(am.sway_index, bm.sway_index),
      pwm_saturation_count: improvementPctLowerIsBetter(
        am.pwm_saturation_count,
        bm.pwm_saturation_count,
      ),
    },
  };
}
