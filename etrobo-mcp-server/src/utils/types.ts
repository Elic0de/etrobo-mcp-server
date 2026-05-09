export type JsonRecord = Record<string, unknown>;

export type TelemetryRow = Record<string, string | number>;

export interface RunContext {
  runDir: string;
  runId: string;
  meta: JsonRecord;
  telemetryPath: string;
  eventsPath: string;
  telemetryRows: TelemetryRow[];
}
