import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { analyzeMotorHealth } from "../domain/analysis.js";

export async function getHealthStatusTool() {
  const run = new TelemetryFileClient().getLatestRun();
  const motor = analyzeMotorHealth(run.telemetryRows);

  const suspectedIssues: string[] = [];
  if (motor.suspected_encoder_fault) suspectedIssues.push("encoder_fault");
  if (motor.suspected_motor_bias) suspectedIssues.push("motor_bias");

  return {
    run_id: run.runId,
    ok: suspectedIssues.length === 0,
    suspected_issues: suspectedIssues,
    motor,
  };
}
