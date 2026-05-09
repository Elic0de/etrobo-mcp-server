import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { analyzeMotorHealth } from "../domain/analysis.js";

export async function checkMotorHealthTool() {
  const run = new TelemetryFileClient().getLatestRun();
  return {
    run_id: run.runId,
    diagnosis: analyzeMotorHealth(run.telemetryRows),
    note: "facts only: no actuator command is emitted",
  };
}
