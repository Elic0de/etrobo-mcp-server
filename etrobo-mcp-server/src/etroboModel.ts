export type ConnectionStatus = "local" | "raspi" | "spike" | "offline";

export interface TelemetrySummary {
  line_error_avg: number;
  line_error_max: number;
  pwm_saturation_count: number;
  speed_avg: number;
}

export interface HealthStatus {
  ok: boolean;
  suspected_issues: string[];
}

export class EtroboModel {
  repoRoot: string;
  latestRunId?: string;
  currentMission?: string;
  currentState?: string;
  connectionStatus: ConnectionStatus;
  lastTelemetry?: TelemetrySummary;
  lastHealth?: HealthStatus;

  constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
    this.connectionStatus = "local";
  }
}
