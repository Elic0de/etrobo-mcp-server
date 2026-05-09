import { readFileSync } from "node:fs";
import path from "node:path";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export class RaspiApiClient {
  private readonly baseUrl: string;
  private static cachedDotEnvBaseUrl: string | null | undefined;

  constructor(baseUrl?: string) {
    const resolvedBaseUrl = baseUrl
      ?? RaspiApiClient.readControlApiBaseUrlFromDotEnv()
      ?? process.env.ETROBO_CONTROL_API_BASE_URL
      ?? "http://127.0.0.1:8080";
    this.baseUrl = resolvedBaseUrl.replace(/\/+$/, "");
  }

  describe(): string {
    return `raspi control api client: ${this.baseUrl}`;
  }

  async health(): Promise<unknown> {
    return this.getJson("/health");
  }

  async status(): Promise<unknown> {
    return this.getJson("/status");
  }

  async currentState(): Promise<unknown> {
    return this.getJson("/state/current");
  }

  async runProfile(missionStartId: number, missionEndId: number, ttlMs = 1200): Promise<unknown> {
    return this.postJson("/commands/run-profile", {
      mission_start_id: missionStartId,
      mission_end_id: missionEndId,
      ttl_ms: ttlMs,
    });
  }

  async emergencyStop(): Promise<unknown> {
    return this.postJson("/commands/emergency-stop", {});
  }

  async shutdown(): Promise<unknown> {
    return this.postJson("/commands/shutdown", {});
  }

  async telemetryLatest(): Promise<unknown> {
    return this.getJson("/telemetry/latest");
  }

  async calibrationConfirm(): Promise<unknown> {
    return this.postJson("/commands/calibration-confirm", {});
  }

  async calibrationSkip(): Promise<unknown> {
    return this.postJson("/commands/calibration-skip", {});
  }

  async calibrationApplyValues(params: {
    black: number;
    white: number;
    blue: number;
    edge_sign?: 1 | -1;
  }): Promise<unknown> {
    return this.postJson("/commands/calibration-apply-values", params);
  }

  async motorTest(leftPwm: number, rightPwm: number, durationMs = 1000): Promise<unknown> {
    return this.postJson("/commands/motor-test", {
      left_pwm: leftPwm,
      right_pwm: rightPwm,
      duration_ms: durationMs,
    });
  }

  async setMissionProfile(params: {
    profile_name: string;
    enable_select_state?: boolean;
    auto_confirm_ms?: number;
  }): Promise<unknown> {
    return this.postJson("/commands/set-mission-profile", params);
  }

  async configSelectProfile(params: {
    profile_id: number;
    confirm?: boolean;
    ttl_ms?: number;
  }): Promise<unknown> {
    return this.postJson("/commands/config-select-profile", {
      profile_id: params.profile_id,
      confirm: params.confirm ?? true,
      ttl_ms: params.ttl_ms ?? 1200,
    });
  }

  private async getJson(path: string): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`);
    return this.decodeJson(response);
  }

  private async postJson(path: string, body: JsonValue): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return this.decodeJson(response);
  }

  private async decodeJson(response: Response): Promise<unknown> {
    const text = await response.text();
    let data: unknown = text;
    try {
      data = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!response.ok) {
      throw new Error(`raspi api error: status=${response.status} body=${JSON.stringify(data)}`);
    }
    return data;
  }

  private static readControlApiBaseUrlFromDotEnv(): string | null {
    if (RaspiApiClient.cachedDotEnvBaseUrl !== undefined) {
      return RaspiApiClient.cachedDotEnvBaseUrl;
    }

    try {
      const repoRoot = path.resolve(process.cwd(), "..");
      const dotEnvPath = path.join(repoRoot, ".env");
      const text = readFileSync(dotEnvPath, "utf8");
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const m = trimmed.match(/^ETROBO_CONTROL_API_BASE_URL\s*=\s*(.+)\s*$/);
        if (!m) continue;
        const value = m[1].replace(/^["']|["']$/g, "").trim();
        RaspiApiClient.cachedDotEnvBaseUrl = value || null;
        return RaspiApiClient.cachedDotEnvBaseUrl;
      }
    } catch {
      // ignore missing .env or parse errors
    }

    RaspiApiClient.cachedDotEnvBaseUrl = null;
    return RaspiApiClient.cachedDotEnvBaseUrl;
  }
}
