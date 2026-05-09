import path from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AuditLogger } from "./audit/auditLogger.js";
import { TelemetryFileClient } from "./clients/telemetryFileClient.js";
import { EtroboModel } from "./etroboModel.js";
import { assertReadOnlyOperation, assertWriteEnabled } from "./safety/writeGuard.js";
import { evaluateStatePolicy, readCurrentStateId, STATE_NAME, type Capability } from "./statePolicy.js";
import { analyzeLatestRunTool } from "./tools/analyzeLatestRun.js";
import { analyzeLineTraceTool } from "./tools/analyzeLineTrace.js";
import { autotuneCycleTool } from "./tools/autotuneCycle.js";
import { calibrationControlTool } from "./tools/calibrationControl.js";
import { checkMotorHealthTool } from "./tools/checkMotorHealth.js";
import { applyConfigPatchTool, rollbackConfigTool, validateConfigPatchTool } from "./tools/configPatch.js";
import { compareRunsTool } from "./tools/compareRuns.js";
import { motorTestTool } from "./tools/controlMotor.js";
import { shutdownRunTool, startRunTool, stopRunTool } from "./tools/controlRun.js";
import { getLatestRunTool } from "./tools/getLatestRun.js";
import { getRobotConfigTool } from "./tools/getRobotConfig.js";
import { getHealthStatusTool } from "./tools/health.js";
import { judgeTraceRunTool } from "./tools/judgeTraceRun.js";
import { listMissionProfilesTool } from "./tools/listMissionProfiles.js";
import { setMissionProfileConfigTool } from "./tools/missionProfileConfig.js";
import { runOneCycleTool } from "./tools/runOneCycle.js";
import { getLatestTelemetrySummaryTool } from "./tools/telemetrySummary.js";
import { tuneActionsTraceLeftTool } from "./tools/tuneActionsTraceLeft.js";
import { tuneTraceProfileTool } from "./tools/tuneTraceProfile.js";
import { updateRobotConfigTool } from "./tools/updateRobotConfig.js";
import { validateWorkspaceTool } from "./tools/validateWorkspace.js";
import { waitForStateTool } from "./tools/waitForState.js";
import { installWatchdog } from "./watchdog.js";

const server = new McpServer({
  name: "etrobo-mcp-server",
  version: "0.2.0",
});

const repoRoot = path.resolve(process.cwd(), "..");
const model = new EtroboModel(repoRoot);
const audit = new AuditLogger(repoRoot);

const capabilityMap: Record<Capability, string[]> = {
  core: ["etrobo_ping", "get_server_status"],
  observe: [
    "get_latest_run",
    "get_latest_telemetry_summary",
    "get_health_status",
    "check_motor_health",
    "list_mission_profiles",
    "get_robot_config",
    "list_runs",
  ],
  analyze: ["analyze_line_trace", "analyze_latest_run", "judge_trace_run", "compare_runs"],
  control: [
    "start_run",
    "stop_run",
    "shutdown_run",
    "motor_test",
    "wait_for_state",
    "calibration_control",
    "autotune_cycle",
    "set_mission_profile_config",
    "run_one_cycle",
  ],
  dangerous: [
    "validate_workspace",
    "validate_config_patch",
    "apply_config_patch",
    "rollback_config",
    "update_robot_config",
    "tune_actions_trace_left",
    "tune_trace_profile",
  ],
  vision: [],
};

const recommendedNextToolMap: Record<string, string> = {
  etrobo_ping: "get_server_status",
  get_server_status: "list_runs",
  list_runs: "get_latest_run",
  get_latest_run: "analyze_latest_run",
  get_latest_telemetry_summary: "analyze_line_trace",
  get_health_status: "check_motor_health",
  check_motor_health: "analyze_latest_run",
  list_mission_profiles: "set_mission_profile_config",
  get_robot_config: "validate_workspace",
  analyze_line_trace: "judge_trace_run",
  analyze_latest_run: "autotune_cycle",
  judge_trace_run: "tune_actions_trace_left",
  compare_runs: "autotune_cycle",
  start_run: "wait_for_state",
  stop_run: "get_latest_run",
  shutdown_run: "get_server_status",
  motor_test: "check_motor_health",
  wait_for_state: "judge_trace_run",
  calibration_control: "start_run",
  autotune_cycle: "tune_actions_trace_left",
  set_mission_profile_config: "run_one_cycle",
  run_one_cycle: "compare_runs",
  validate_workspace: "start_run",
  validate_config_patch: "apply_config_patch",
  apply_config_patch: "validate_workspace",
  update_robot_config: "validate_workspace",
  tune_actions_trace_left: "start_run",
  tune_trace_profile: "start_run",
  rollback_config: "validate_workspace",
};

function attachRecommendedNextTool(toolName: string, result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const record = result as Record<string, unknown>;
  if (record.recommended_next_tool !== undefined) {
    return result;
  }
  const recommended = recommendedNextToolMap[toolName];
  if (!recommended) {
    return result;
  }
  return {
    ...record,
    recommended_next_tool: recommended,
  };
}

function registerTool(
  name: string,
  capability: Capability,
  opts: {
    title: string;
    description: string;
    inputSchema: Record<string, z.ZodTypeAny>;
    write?: boolean;
    run: (input: any) => Promise<unknown>;
  },
): void {
  server.registerTool(
    name,
    {
      title: opts.title,
      description: `${opts.description} [capability:${capability}]`,
      inputSchema: opts.inputSchema,
      outputSchema: { data: z.unknown() },
    },
    async (input) => {
      audit.log("tool_called", { tool: name, capability, input });
      try {
        const stateId = await readCurrentStateId();
        if (stateId !== null) {
          model.currentState = `${stateId}:${STATE_NAME[stateId] ?? "Unknown"}`;
        }
        const policy = evaluateStatePolicy(name, capability, stateId);
        if (!policy.allow) {
          const blocked = {
            action: name,
            ok: false,
            blocked_by_state_policy: true,
            current_state_id: stateId,
            current_state_name: stateId !== null ? (STATE_NAME[stateId] ?? "Unknown") : "unknown",
            reason: policy.reason,
            recommended_next_tool: policy.recommended_next_tool ?? recommendedNextToolMap[name] ?? null,
          };
          audit.log("tool_result", { tool: name, ok: false, blocked_by_state_policy: true, state_id: stateId });
          return {
            structuredContent: { data: blocked },
            content: [{ type: "text", text: JSON.stringify(blocked, null, 2) }],
          };
        }

        if (opts.write) {
          assertWriteEnabled(name);
        } else {
          assertReadOnlyOperation(name);
        }

        const raw = await opts.run(input ?? {});
        const result = attachRecommendedNextTool(name, raw);
        audit.log("tool_result", { tool: name, ok: true });
        return {
          structuredContent: { data: result },
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        const errPayload = {
          action: name,
          ok: false,
          error: errMsg,
        };
        audit.log("tool_result", {
          tool: name,
          ok: false,
          error: errMsg,
        });
        return {
          isError: true,
          structuredContent: { data: errPayload },
          content: [{ type: "text", text: JSON.stringify(errPayload, null, 2) }],
        };
      }
    },
  );
}

registerTool("etrobo_ping", "core", {
  title: "ETROBO Ping Liveness",
  description: "Use when you only need a minimal liveness check before calling other tools.",
  inputSchema: {},
  run: async () => ({ ok: true, server: "etrobo-mcp-server" }),
});

registerTool("get_server_status", "core", {
  title: "ETROBO Server Status Snapshot",
  description: "Use when you need the current capability map and audit path before planning tool flow.",
  inputSchema: {},
  run: async () => {
    audit.log("tools/list");
    return {
      model,
      capabilities: capabilityMap,
      audit_log_path: audit.path,
    };
  },
});

registerTool("list_runs", "observe", {
  title: "Telemetry Run ID List",
  description: "Use when you need candidate run IDs before selecting one for analysis or comparison.",
  inputSchema: { limit: z.number().int().min(1).max(200).optional() },
  run: async (input: { limit?: number }) => {
    const runs = new TelemetryFileClient().listRuns();
    return {
      count: runs.length,
      runs: runs.slice(0, input.limit ?? 30),
    };
  },
});

registerTool("get_latest_run", "observe", {
  title: "Latest Run Summary And Paths",
  description: "Use when you need latest run facts and file paths as the first step of diagnosis.",
  inputSchema: {},
  run: async () => {
    const result = await getLatestRunTool();
    model.latestRunId = result.run_id;
    return result;
  },
});

registerTool("get_latest_telemetry_summary", "observe", {
  title: "Latest Telemetry Quick Summary",
  description: "Use when you need a lightweight metric snapshot before deeper analysis.",
  inputSchema: {},
  run: async () => {
    const result = await getLatestTelemetrySummaryTool();
    model.latestRunId = result.run_id;
    model.lastTelemetry = result.summary;
    return result;
  },
});

registerTool("get_health_status", "observe", {
  title: "Latest Run Health Diagnostics",
  description: "Use when you suspect hardware-side issues and want a quick health verdict.",
  inputSchema: {},
  run: async () => {
    const result = await getHealthStatusTool();
    model.lastHealth = {
      ok: result.ok,
      suspected_issues: result.suspected_issues,
    };
    model.latestRunId = result.run_id;
    return result;
  },
});

registerTool("check_motor_health", "observe", {
  title: "Motor Encoder Health Check",
  description: "Use when tuning results look unstable and you need to exclude motor or encoder anomalies.",
  inputSchema: {},
  run: async () => {
    const result = await checkMotorHealthTool();
    model.latestRunId = result.run_id;
    return result;
  },
});

registerTool("get_robot_config", "observe", {
  title: "Robot Config Snapshot For Tuning",
  description: "Use when you need current config values before applying any patch or tuning change.",
  inputSchema: {},
  run: async () => getRobotConfigTool(),
});

registerTool("list_mission_profiles", "observe", {
  title: "List Mission Profile Files",
  description: "Use when you need selectable mission profile candidates from spike config before running cycle.",
  inputSchema: {},
  run: async () => listMissionProfilesTool(),
});

registerTool("analyze_line_trace", "analyze", {
  title: "Analyze Latest Line Trace Metrics",
  description: "Use when you need trace-specific oscillation and saturation metrics for PID decisions.",
  inputSchema: {},
  run: async () => {
    const result = await analyzeLineTraceTool();
    model.latestRunId = result.run_id;
    return result;
  },
});

registerTool("analyze_latest_run", "analyze", {
  title: "Analyze Latest Run Stability",
  description: "Use when you need likely causes and confidence before deciding next control action.",
  inputSchema: {},
  run: async () => {
    const result = await analyzeLatestRunTool();
    model.latestRunId = result.run_id;
    return result;
  },
});

registerTool("judge_trace_run", "analyze", {
  title: "Judge Trace Run Quality",
  description: "Use when you need state-filtered quality scoring after a run or tuning cycle.",
  inputSchema: {
    state_id: z.number().int().min(0).max(99).optional(),
    mission_id: z.number().int().min(0).max(999).optional(),
    step_id: z.number().int().min(0).max(999).optional(),
    steer_sat_threshold: z.number().min(0).max(100).optional(),
  },
  run: async (input: {
    state_id?: number;
    mission_id?: number;
    step_id?: number;
    steer_sat_threshold?: number;
  }) => judgeTraceRunTool(input),
});

registerTool("compare_runs", "analyze", {
  title: "Compare Two Runs Metrics",
  description: "Use when you need objective before-and-after evidence for a tuning change.",
  inputSchema: {
    runA: z.string().min(1),
    runB: z.string().min(1),
  },
  run: async (input: { runA: string; runB: string }) => compareRunsTool(input),
});

registerTool("start_run", "control", {
  title: "Start Mission Run Command",
  description: "Use when you are ready to execute a mission range on robot hardware.",
  inputSchema: {
    mission_start_id: z.number().int().min(1).max(999),
    mission_end_id: z.number().int().min(1).max(999),
    ttl_ms: z.number().int().min(100).max(10000).optional(),
  },
  write: true,
  run: async (input: { mission_start_id: number; mission_end_id: number; ttl_ms?: number }) => {
    model.connectionStatus = "spike";
    return startRunTool(input);
  },
});

registerTool("stop_run", "control", {
  title: "Emergency Stop Command",
  description: "Use immediately when safety risk or unexpected behavior is observed.",
  inputSchema: {},
  write: true,
  run: async () => stopRunTool(),
});

registerTool("shutdown_run", "control", {
  title: "Robot Shutdown Command",
  description: "Use when run operations are complete and you need a controlled shutdown.",
  inputSchema: {},
  write: true,
  run: async () => shutdownRunTool(),
});

registerTool("motor_test", "control", {
  title: "Direct PWM Motor Test",
  description: "Use when validating basic actuator response in isolation from mission logic.",
  inputSchema: {
    left_pwm: z.number().int().min(-100).max(100),
    right_pwm: z.number().int().min(-100).max(100),
    duration_ms: z.number().int().min(50).max(10000).optional(),
  },
  write: true,
  run: async (input: { left_pwm: number; right_pwm: number; duration_ms?: number }) => motorTestTool(input),
});

registerTool("wait_for_state", "control", {
  title: "Wait Until Target State",
  description: "Use after start or orchestrator execution to wait for a specific state transition.",
  inputSchema: {
    state_id: z.number().int().min(0).max(99).optional(),
    state_ids: z.array(z.number().int().min(0).max(99)).min(1).optional(),
    timeout_ms: z.number().int().min(100).max(600000).optional(),
    poll_ms: z.number().int().min(50).max(10000).optional(),
    control_api_base_url: z.string().url().optional(),
  },
  run: async (input: { state_id?: number; state_ids?: number[]; timeout_ms?: number; poll_ms?: number; control_api_base_url?: string }) =>
    waitForStateTool(input),
});

registerTool("calibration_control", "control", {
  title: "Calibration Apply Confirm Skip",
  description: "Use during calibration phase to apply values or advance calibration flow safely.",
  inputSchema: {
    operation: z.enum(["apply_values", "confirm", "skip"]),
    black: z.number().int().min(0).max(1023).optional(),
    white: z.number().int().min(0).max(1023).optional(),
    blue: z.number().int().min(0).max(1023).optional(),
    edge_sign: z.union([z.literal(1), z.literal(-1)]).optional(),
    control_api_base_url: z.string().url().optional(),
  },
  write: true,
  run: async (input: {
    operation: "apply_values" | "confirm" | "skip";
    black?: number;
    white?: number;
    blue?: number;
    edge_sign?: 1 | -1;
    control_api_base_url?: string;
  }) => calibrationControlTool(input),
});

registerTool("autotune_cycle", "control", {
  title: "Autotune PID Proposal Cycle",
  description: "Use when you need PID proposal from latest telemetry before manual apply.",
  inputSchema: {
    kp_min: z.number().min(0).max(5).optional(),
    kp_max: z.number().min(0).max(5).optional(),
    ki_min: z.number().min(0).max(1).optional(),
    ki_max: z.number().min(0).max(1).optional(),
    kd_min: z.number().min(0).max(5).optional(),
    kd_max: z.number().min(0).max(5).optional(),
  },
  run: async (input: {
    kp_min?: number;
    kp_max?: number;
    ki_min?: number;
    ki_max?: number;
    kd_min?: number;
    kd_max?: number;
  }) => autotuneCycleTool(input),
});

registerTool("set_mission_profile_config", "dangerous", {
  title: "Set Mission Profile Config",
  description: "Use when you want Codex to set mission profile selection config before cycle execution.",
  inputSchema: {
    profile_id: z.number().int().min(1).max(999).optional(),
    profile_name: z.string().min(1).optional(),
    enable_select_state: z.boolean().optional(),
    auto_confirm_ms: z.number().int().min(0).max(120000).optional(),
    generate_header: z.boolean().optional(),
    control_api_base_url: z.string().url().optional(),
  },
  write: true,
  run: async (input: {
    profile_id?: number;
    profile_name?: string;
    enable_select_state?: boolean;
    auto_confirm_ms?: number;
    generate_header?: boolean;
    control_api_base_url?: string;
  }) => setMissionProfileConfigTool(input),
});

registerTool("run_one_cycle", "control", {
  title: "Execute One Full Robot Cycle",
  description: "Use when you want build/start/calibration/run/wait/analyze/tune/shutdown in one controlled cycle.",
  inputSchema: {
    preflight: z.object({
      build: z.boolean().optional(),
      transfer: z.boolean().optional(),
      start_remote: z.boolean().optional(),
      start_remote_mode: z.enum(["detach", "probe"]).optional(),
      start_remote_probe_seconds: z.number().int().min(5).max(300).optional(),
      start_remote_timeout_is_success: z.boolean().optional(),
      ensure_raspi_api: z.boolean().optional(),
      pull_runs_before_analyze: z.boolean().optional(),
      remote_archive_after_pull: z.boolean().optional(),
      pull_runs_after_shutdown: z.boolean().optional(),
      remote_archive_after_shutdown: z.boolean().optional(),
      stop_remote_api_after_shutdown: z.boolean().optional(),
      timeout_ms: z.number().int().min(1000).max(3600000).optional(),
    }).optional(),
    profile_config: z.object({
      profile_id: z.number().int().min(1).max(999).optional(),
      profile_name: z.string().min(1).optional(),
      enable_select_state: z.boolean().optional(),
      auto_confirm_ms: z.number().int().min(0).max(120000).optional(),
      generate_header: z.boolean().optional(),
      control_api_base_url: z.string().url().optional(),
    }).optional(),
    calibration: z.object({
      enabled: z.boolean().optional(),
      apply_values: z.object({
        black: z.number().int().min(0).max(1023),
        white: z.number().int().min(0).max(1023),
        blue: z.number().int().min(0).max(1023),
        edge_sign: z.union([z.literal(1), z.literal(-1)]).optional(),
      }).optional(),
      auto_confirm: z.boolean().optional(),
    }).optional(),
    start_run: z.object({
      mission_start_id: z.number().int().min(1).max(999).optional(),
      mission_end_id: z.number().int().min(1).max(999).optional(),
      ttl_ms: z.number().int().min(100).max(10000).optional(),
    }).optional(),
    wait: z.object({
      state_ids: z.array(z.number().int().min(0).max(99)).min(1).optional(),
      timeout_ms: z.number().int().min(100).max(600000).optional(),
      poll_ms: z.number().int().min(50).max(10000).optional(),
      stable_count: z.number().int().min(1).max(10).optional(),
    }).optional(),
    tune: z.object({
      auto_apply: z.boolean().optional(),
      profile_id: z.number().int().min(1).max(999).optional(),
      course: z.enum(["left", "right"]).optional(),
      mission_timeout_ms: z.number().int().min(100).max(120000).optional(),
      kp: z.number().min(0).max(5).optional(),
      ki: z.number().min(0).max(1).optional(),
      kd: z.number().min(0).max(5).optional(),
      max_turn_pwm: z.number().int().min(0).max(100).optional(),
      generate_header: z.boolean().optional(),
    }).optional(),
    always_shutdown: z.boolean().optional(),
  },
  write: true,
  run: async (input: {
    preflight?: {
      build?: boolean;
      transfer?: boolean;
      start_remote?: boolean;
      start_remote_mode?: "detach" | "probe";
      start_remote_probe_seconds?: number;
      start_remote_timeout_is_success?: boolean;
      ensure_raspi_api?: boolean;
      pull_runs_before_analyze?: boolean;
      remote_archive_after_pull?: boolean;
      pull_runs_after_shutdown?: boolean;
      remote_archive_after_shutdown?: boolean;
      stop_remote_api_after_shutdown?: boolean;
      timeout_ms?: number;
    };
    profile_config?: {
      profile_id?: number;
      profile_name?: string;
      enable_select_state?: boolean;
      auto_confirm_ms?: number;
      generate_header?: boolean;
      control_api_base_url?: string;
    };
    calibration?: { enabled?: boolean; apply_values?: { black: number; white: number; blue: number; edge_sign?: 1 | -1 }; auto_confirm?: boolean };
    start_run?: { mission_start_id?: number; mission_end_id?: number; ttl_ms?: number };
    wait?: { state_ids?: number[]; timeout_ms?: number; poll_ms?: number; stable_count?: number };
    tune?: {
      auto_apply?: boolean;
      profile_id?: number;
      course?: "left" | "right";
      mission_timeout_ms?: number;
      kp?: number;
      ki?: number;
      kd?: number;
      max_turn_pwm?: number;
      generate_header?: boolean;
    };
    always_shutdown?: boolean;
  }) => runOneCycleTool(input),
});

registerTool("validate_workspace", "dangerous", {
  title: "Workspace Validation Make Target",
  description: "Use before or after config changes to confirm workspace consistency.",
  inputSchema: {
    target: z.enum(["verify", "mission-check", "test", "build"]).optional(),
    timeout_ms: z.number().int().min(1000).max(3600000).optional(),
  },
  run: async (input: { target?: "verify" | "mission-check" | "test" | "build"; timeout_ms?: number }) =>
    validateWorkspaceTool(input),
});

registerTool("validate_config_patch", "dangerous", {
  title: "Validate Config Patch Only",
  description: "Use before apply to check config content safety without writing files.",
  inputSchema: {
    target: z.enum(["missions_left", "missions_right", "raspi_mission", "raspi_settings"]),
    content: z.string().min(1),
  },
  run: async (input: { target: "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings"; content: string }) =>
    validateConfigPatchTool(input),
});

registerTool("apply_config_patch", "dangerous", {
  title: "Apply Config Patch With Backup",
  description: "Use when validated patch is ready and you need tracked write with backup.",
  inputSchema: {
    target: z.enum(["missions_left", "missions_right", "raspi_mission", "raspi_settings"]),
    content: z.string().min(1),
  },
  write: true,
  run: async (input: { target: "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings"; content: string }) =>
    applyConfigPatchTool(input),
});

registerTool("update_robot_config", "dangerous", {
  title: "Direct Robot Config Update",
  description: "Use when you intentionally replace config content outside patch workflow.",
  inputSchema: {
    target: z.enum(["missions_left", "missions_right", "raspi_mission", "raspi_settings"]),
    content: z.string().min(1),
    backup: z.boolean().optional(),
  },
  write: true,
  run: async (input: {
    target: "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings";
    content: string;
    backup?: boolean;
  }) => updateRobotConfigTool(input),
});

registerTool("tune_actions_trace_left", "dangerous", {
  title: "Tune Trace Left Action PID",
  description: "Use when applying PID or timeout updates to trace-left action configuration.",
  inputSchema: {
    mission_timeout_ms: z.number().int().min(100).max(120000).optional(),
    kp: z.number().min(0).max(5).optional(),
    ki: z.number().min(0).max(1).optional(),
    kd: z.number().min(0).max(5).optional(),
    max_turn_pwm: z.number().int().min(0).max(100).optional(),
    generate_header: z.boolean().optional(),
  },
  write: true,
  run: async (input: {
    mission_timeout_ms?: number;
    kp?: number;
    ki?: number;
    kd?: number;
    max_turn_pwm?: number;
    generate_header?: boolean;
  }) => tuneActionsTraceLeftTool(input),
});

registerTool("tune_trace_profile", "dangerous", {
  title: "Tune Trace Profile By Profile ID",
  description: "Use when you are asked to tune a specific mission profile id like profile_id=11.",
  inputSchema: {
    profile_id: z.number().int().min(1).max(999),
    course: z.enum(["left", "right"]).optional(),
    mission_timeout_ms: z.number().int().min(100).max(120000).optional(),
    kp: z.number().min(0).max(5).optional(),
    ki: z.number().min(0).max(1).optional(),
    kd: z.number().min(0).max(5).optional(),
    max_turn_pwm: z.number().int().min(0).max(100).optional(),
    generate_header: z.boolean().optional(),
  },
  write: true,
  run: async (input: {
    profile_id: number;
    course?: "left" | "right";
    mission_timeout_ms?: number;
    kp?: number;
    ki?: number;
    kd?: number;
    max_turn_pwm?: number;
    generate_header?: boolean;
  }) => tuneTraceProfileTool(input),
});

registerTool("rollback_config", "dangerous", {
  title: "Rollback Latest Config Backup",
  description: "Use when a recent config apply caused regression and quick restore is needed.",
  inputSchema: {
    target: z.enum(["missions_left", "missions_right", "raspi_mission", "raspi_settings"]),
  },
  write: true,
  run: async (input: { target: "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings" }) =>
    rollbackConfigTool(input),
});

installWatchdog({
  audit,
  stopMission: async () => {
    try {
      await stopRunTool();
    } catch {
      // ignore in shutdown path
    }
  },
  closeRemoteConnection: async () => {
    model.connectionStatus = "offline";
  },
  emergencyStop: async () => {
    try {
      await stopRunTool();
    } catch {
      // ignore in shutdown path
    }
  },
});

async function main() {
  const transportMode = (process.env.ETROBO_MCP_TRANSPORT ?? "stdio").toLowerCase();
  if (transportMode === "http" || transportMode === "streamable-http") {
    await startHttpServer();
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  audit.log("initialize", { name: "etrobo-mcp-server", version: "0.2.0", transport: "stdio" });
}

async function startHttpServer() {
  const host = process.env.ETROBO_MCP_HTTP_HOST ?? "0.0.0.0";
  const port = Number(process.env.ETROBO_MCP_HTTP_PORT ?? "8081");
  const endpoint = process.env.ETROBO_MCP_HTTP_PATH ?? "/mcp";
  const allowedHostsRaw = process.env.ETROBO_MCP_ALLOWED_HOSTS?.trim();
  const allowedHosts = allowedHostsRaw
    ? allowedHostsRaw.split(",").map((v) => v.trim()).filter((v) => v.length > 0)
    : undefined;
  const app = createMcpExpressApp({
    host,
    allowedHosts,
  });
  const transports: Record<string, StreamableHTTPServerTransport> = {};
  let activeTransport: StreamableHTTPServerTransport | null = null;

  const requestHandler = async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    try {
      let transport: StreamableHTTPServerTransport | undefined;
      if (sessionId && transports[sessionId]) {
        transport = transports[sessionId];
      } else if (!sessionId && isInitializeRequest(req.body)) {
        // Re-initialize safely: close previous transport/server binding before reconnect.
        if (activeTransport) {
          try {
            await activeTransport.close();
          } catch {
            // ignore
          }
          try {
            await server.close();
          } catch {
            // ignore
          }
          for (const key of Object.keys(transports)) {
            delete transports[key];
          }
          activeTransport = null;
        }
        // Keep one session per transport and map by negotiated session ID.
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            transports[sid] = transport!;
          },
        });
        transport.onclose = () => {
          const sid = transport?.sessionId;
          if (sid && transports[sid]) delete transports[sid];
          if (activeTransport === transport) activeTransport = null;
        };
        await server.connect(transport);
        activeTransport = transport;
      } else {
        res.status(400).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: No valid session ID provided" },
          id: null,
        });
        return;
      }

      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
      audit.log("http_error", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  app.post(endpoint, requestHandler);
  app.get(endpoint, requestHandler);
  app.delete(endpoint, requestHandler);

  await new Promise<void>((resolve, reject) => {
    app.listen(port, host, (error?: unknown) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

  audit.log("initialize", {
    name: "etrobo-mcp-server",
    version: "0.2.0",
    transport: "streamable-http",
    host,
    port,
    endpoint,
  });
  console.error(`ETROBO MCP HTTP server listening on http://${host}:${port}${endpoint}`);
}

main().catch((error) => {
  audit.log("fatal", { error: error instanceof Error ? error.message : String(error) });
  console.error("Failed to start ETROBO MCP server:", error);
  process.exit(1);
});
