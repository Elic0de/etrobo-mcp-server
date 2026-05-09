import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import YAML from "yaml";
import { RaspiApiClient } from "../clients/raspiApiClient.js";

type Obj = Record<string, unknown>;

function runMake(command: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("bash", ["-lc", command], { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const anyErr = error as NodeJS.ErrnoException & { code?: number };
        resolve({
          code: typeof anyErr.code === "number" ? anyErr.code : null,
          stdout,
          stderr: `${stderr}\n${anyErr.message}`.trim(),
        });
        return;
      }
      resolve({ code: 0, stdout, stderr });
    });
  });
}

function asObj(v: unknown, name: string): Obj {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`invalid object: ${name}`);
  }
  return v as Obj;
}

export async function setMissionProfileConfigTool(input: {
  profile_id?: number;
  profile_name?: string;
  enable_select_state?: boolean;
  auto_confirm_ms?: number;
  generate_header?: boolean;
  control_api_base_url?: string;
}) {
  const api = new RaspiApiClient(input.control_api_base_url);
  if (input.profile_id !== undefined) {
    const response = await api.configSelectProfile({
      profile_id: input.profile_id,
      confirm: true,
      ttl_ms: input.auto_confirm_ms ?? 1200,
    });
    return {
      action: "set_mission_profile_config",
      via: "raspi_api_debug_command",
      api: api.describe(),
      request: {
        profile_id: input.profile_id,
      },
      response,
      recommended_next_tool: "run_one_cycle",
    };
  }
  if (!input.profile_name || input.profile_name.trim().length === 0) {
    throw new Error("profile_name or profile_id is required");
  }
  const profileName = input.profile_name.trim();
  try {
    const response = await api.setMissionProfile({
      profile_name: profileName,
      enable_select_state: input.enable_select_state,
      auto_confirm_ms: input.auto_confirm_ms,
    });
    return {
      action: "set_mission_profile_config",
      via: "raspi_api",
      api: api.describe(),
      request: {
        profile_name: profileName,
        enable_select_state: input.enable_select_state,
        auto_confirm_ms: input.auto_confirm_ms,
      },
      response,
      recommended_next_tool: "run_one_cycle",
    };
  } catch {
    // Fallback to local patch flow for environments where API is not yet deployed.
  }

  const repoRoot = path.resolve(process.cwd(), "..");
  const yamlPath = path.join(repoRoot, "config", "robot_config.yaml");
  if (!fs.existsSync(yamlPath)) {
    throw new Error(`file not found: ${yamlPath}`);
  }
  const before = fs.readFileSync(yamlPath, "utf-8");
  const root = asObj(YAML.parse(before), "robot_config");
  root.kMissionProfileName = profileName;
  if (input.enable_select_state !== undefined) {
    root.kEnableMissionProfileSelectState = input.enable_select_state;
  }
  if (input.auto_confirm_ms !== undefined) {
    root.kMissionProfileSelectAutoConfirmMs = input.auto_confirm_ms;
  }

  const after = YAML.stringify(root);
  fs.writeFileSync(yamlPath, after, "utf-8");

  let genResult: { code: number | null; stdout: string; stderr: string } | null = null;
  if (input.generate_header ?? true) {
    genResult = await runMake("make gen-robot-config", repoRoot, 180000);
  }

  return {
    action: "set_mission_profile_config",
    via: "local_file_fallback",
    path: yamlPath,
    changed: before !== after,
    applied: {
      profile_name: root.kMissionProfileName,
      enable_select_state: root.kEnableMissionProfileSelectState,
      auto_confirm_ms: root.kMissionProfileSelectAutoConfirmMs,
    },
    generate_header: input.generate_header ?? true,
    generate_result: genResult,
    recommended_next_tool: "run_one_cycle",
  };
}
