import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { analyzeLineTrace, analyzeMotorHealth } from "../domain/analysis.js";

export async function analyzeLatestRunTool() {
  const run = new TelemetryFileClient().getLatestRun();
  const line = analyzeLineTrace(run.telemetryRows);
  const motor = analyzeMotorHealth(run.telemetryRows);

  const causes: string[] = [];
  const recommendations: string[] = [];
  let confidence = 0.55;
  let result = "stable";

  if (line.line_error_amplitude > 15 || line.pwm_saturation_count > 10 || line.sway_index > 10) {
    result = "unstable_line_trace";
    confidence += 0.18;
    causes.push("line_error too large");
    causes.push("steer_cmd saturation");
    recommendations.push("reduce kp");
    recommendations.push("adjust target brightness");
  }

  if (motor.suspected_encoder_fault) {
    confidence += 0.09;
    causes.push("possible encoder anomaly");
    recommendations.push("inspect encoder wiring and wheel backlash");
  }

  return {
    run_id: run.runId,
    result,
    confidence: Number(Math.min(confidence, 0.99).toFixed(2)),
    causes,
    recommendations,
    metrics: {
      line,
      motor,
    },
  };
}
