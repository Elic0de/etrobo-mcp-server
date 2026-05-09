import { TelemetryFileClient } from "../clients/telemetryFileClient.js";
import { analyzeLineTrace } from "../domain/analysis.js";

export async function analyzeLineTraceTool() {
  const run = new TelemetryFileClient().getLatestRun();
  return {
    run_id: run.runId,
    analysis: analyzeLineTrace(run.telemetryRows),
    note: "facts only: read-only telemetry diagnostics",
  };
}
