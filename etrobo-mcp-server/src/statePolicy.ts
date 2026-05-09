export type Capability = "core" | "observe" | "analyze" | "control" | "dangerous" | "vision";

export type PolicyDecision = {
  allow: boolean;
  reason: string;
  recommended_next_tool?: string;
};

export const STATE_NAME: Record<number, string> = {
  0: "Init",
  1: "Calibration",
  2: "ConfigSelect",
  3: "WaitStart",
  4: "Trace",
  5: "Mission",
  6: "Recovery",
  7: "Goal",
  8: "FailSafe",
  9: "Shutdown",
};

export async function readCurrentStateId(baseUrl?: string): Promise<number | null> {
  const base = (baseUrl ?? process.env.ETROBO_CONTROL_API_BASE_URL ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
  try {
    const response = await fetch(`${base}/telemetry/latest`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    const data = (await response.json()) as { ok?: boolean; telemetry?: { state_id?: unknown } };
    if (data.ok !== true) return null;
    const raw = data.telemetry?.state_id;
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function evaluateStatePolicy(toolName: string, capability: Capability, stateId: number | null): PolicyDecision {
  if (capability !== "control" && capability !== "dangerous") {
    return { allow: true, reason: "read/analyze tool" };
  }
  if (stateId === null) {
    return {
      allow: capability !== "dangerous",
      reason: capability === "dangerous" ? "current state unavailable; blocked for dangerous tool" : "current state unavailable; control tool allowed",
      recommended_next_tool: "wait_for_state",
    };
  }

  const isRunning = stateId === 4 || stateId === 5 || stateId === 6;
  if (toolName === "start_run" && isRunning) {
    return { allow: false, reason: "robot is already running (Trace/Mission/Recovery)", recommended_next_tool: "stop_run" };
  }
  if (toolName === "calibration_control" && stateId !== 1) {
    return { allow: false, reason: "calibration_control is only allowed in Calibration state", recommended_next_tool: "wait_for_state" };
  }
  if ((toolName === "motor_test" || capability === "dangerous" || toolName === "tune_actions_trace_left") && isRunning) {
    return { allow: false, reason: "tool is blocked while robot is running (Trace/Mission/Recovery)", recommended_next_tool: "stop_run" };
  }
  return { allow: true, reason: "state policy passed" };
}
