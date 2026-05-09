import { RaspiApiClient } from "../clients/raspiApiClient.js";

type WaitForStateInput = {
  state_id?: number;
  state_ids?: number[];
  timeout_ms?: number;
  poll_ms?: number;
  stable_count?: number;
  control_api_base_url?: string;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function inferNextState(stateId: number): { next_state: number | null; next_state_reason: string } {
  if (stateId === 7) {
    return { next_state: 9, next_state_reason: "Goal到達後は安全終了のためShutdownへ遷移する想定" };
  }
  if (stateId === 8) {
    return { next_state: 9, next_state_reason: "FailSafe到達後は安全終了のためShutdownへ遷移する想定" };
  }
  if (stateId === 9) {
    return { next_state: null, next_state_reason: "Shutdown到達済みのため次状態なし" };
  }
  return { next_state: null, next_state_reason: "次状態はこのツールでは確定できない" };
}

function readStateFromStatus(status: unknown): { stateId: number | null; telemetry: Record<string, unknown> | null } {
  if (!status || typeof status !== "object") return { stateId: null, telemetry: null };
  const telemetry = (status as { telemetry_latest?: unknown }).telemetry_latest;
  if (!telemetry || typeof telemetry !== "object") return { stateId: null, telemetry: null };
  const raw = (telemetry as Record<string, unknown>).state_id;
  const stateId = typeof raw === "number" ? raw : Number(raw);
  return { stateId: Number.isFinite(stateId) ? stateId : null, telemetry: telemetry as Record<string, unknown> };
}

function readStateFromCurrentState(state: unknown): { stateId: number | null; telemetry: Record<string, unknown> | null } {
  if (!state || typeof state !== "object") return { stateId: null, telemetry: null };
  const ok = (state as { ok?: unknown }).ok === true;
  if (!ok) return { stateId: null, telemetry: null };
  const raw = (state as { current_state_id?: unknown }).current_state_id;
  const stateId = typeof raw === "number" ? raw : Number(raw);
  const telemetry = (state as { telemetry_latest?: unknown }).telemetry_latest;
  return {
    stateId: Number.isFinite(stateId) ? stateId : null,
    telemetry: telemetry && typeof telemetry === "object" ? (telemetry as Record<string, unknown>) : null,
  };
}

export async function waitForStateTool(input: WaitForStateInput) {
  const targetStateIds = (
    input.state_ids && input.state_ids.length > 0
      ? input.state_ids
      : input.state_id !== undefined
        ? [input.state_id]
        : []
  ).filter((v, i, arr) => Number.isFinite(v) && arr.indexOf(v) === i);
  if (targetStateIds.length === 0) {
    throw new Error("wait_for_state requires state_id or non-empty state_ids");
  }

  const timeoutMs = input.timeout_ms ?? 30000;
  const pollMs = input.poll_ms ?? 200;
  const stableCount = Math.max(1, Math.min(10, input.stable_count ?? 1));
  const api = new RaspiApiClient(input.control_api_base_url);

  const startedAt = Date.now();
  let lastStateId: number | null = null;
  let lastTelemetry: Record<string, unknown> | null = null;
  let failureReason = "timeout";
  let matchedStateId: number | null = null;
  let consecutiveMatches = 0;
  let lastErrorMessage: string | null = null;

  while (Date.now() - startedAt <= timeoutMs) {
    let latestTelemetry: Record<string, unknown> | null = null;
    let stateId: number | null = null;
    try {
      const current = await api.currentState();
      const fromCurrent = readStateFromCurrentState(current);
      latestTelemetry = fromCurrent.telemetry;
      stateId = fromCurrent.stateId;
      lastErrorMessage = null;
    } catch (error) {
      failureReason = "current_state fetch failed";
      lastErrorMessage = error instanceof Error ? error.message : String(error);
    }

    if (stateId === null) {
      try {
        const status = await api.status();
        const fromStatus = readStateFromStatus(status);
        latestTelemetry = fromStatus.telemetry;
        stateId = fromStatus.stateId;
      } catch (error) {
        failureReason = "current_state/status fetch failed";
        lastErrorMessage = error instanceof Error ? error.message : String(error);
      }
    }

    if (stateId === null) {
      try {
        const latest = await api.telemetryLatest();
        const ok = latest && typeof latest === "object" && (latest as { ok?: unknown }).ok === true;
        const telemetry = ok
          ? ((latest as { telemetry?: Record<string, unknown> }).telemetry ?? null)
          : null;
        if (telemetry) {
          latestTelemetry = telemetry;
          const raw = telemetry.state_id;
          const v = typeof raw === "number" ? raw : Number(raw);
          stateId = Number.isFinite(v) ? v : null;
        } else {
          failureReason = "telemetry unavailable";
        }
      } catch (error) {
        failureReason = "current_state/status/telemetry fetch failed";
        lastErrorMessage = error instanceof Error ? error.message : String(error);
      }
    }

    if (stateId === null) {
      await sleep(Math.max(50, pollMs));
      continue;
    }

    if (latestTelemetry) {
      lastTelemetry = latestTelemetry;
    }
    lastStateId = stateId;
    if (targetStateIds.includes(stateId)) {
      if (matchedStateId === stateId) {
        consecutiveMatches += 1;
      } else {
        matchedStateId = stateId;
        consecutiveMatches = 1;
      }
    } else {
      matchedStateId = null;
      consecutiveMatches = 0;
    }

    if (targetStateIds.includes(stateId) && consecutiveMatches >= stableCount) {
      const next = inferNextState(stateId);
      return {
        action: "wait_for_state",
        ok: true,
        target_state_ids: targetStateIds,
        stable_count: stableCount,
        matched_count: consecutiveMatches,
        matched_state_id: stateId,
        next_state: next.next_state,
        next_state_reason: next.next_state_reason,
        elapsed_ms: Date.now() - startedAt,
        timeout_ms: timeoutMs,
        last_state_id: lastStateId,
        telemetry: latestTelemetry ?? lastTelemetry,
        failure_reason: null,
      };
    }

    await sleep(Math.max(50, pollMs));
  }

  return {
    action: "wait_for_state",
    ok: false,
    target_state_ids: targetStateIds,
    stable_count: stableCount,
    matched_count: consecutiveMatches,
    matched_state_id: null,
    next_state: null,
    next_state_reason: "タイムアウトまたはテレメトリ不達のため次状態を判定できない",
    elapsed_ms: Date.now() - startedAt,
    timeout_ms: timeoutMs,
    last_state_id: lastStateId,
    telemetry: lastTelemetry,
    failure_reason: failureReason,
    error: lastErrorMessage,
  };
}
