import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import YAML from "yaml";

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

export async function tuneActionsTraceLeftTool(input: {
  mission_timeout_ms?: number;
  kp?: number;
  ki?: number;
  kd?: number;
  max_turn_pwm?: number;
  generate_header?: boolean;
}) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const yamlPath = path.join(repoRoot, "spike", "config", "actions_trace_left.yaml");
  if (!fs.existsSync(yamlPath)) {
    throw new Error(`file not found: ${yamlPath}`);
  }

  const before = fs.readFileSync(yamlPath, "utf-8");
  const root = asObj(YAML.parse(before), "root");
  const missions = root["missions"];
  if (!Array.isArray(missions) || missions.length === 0) {
    throw new Error("missions is empty");
  }
  const mission = asObj(missions[0], "missions[0]");
  const steps = mission["steps"];
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("steps is empty");
  }
  const step1 = asObj(steps[0], "steps[0]");
  const trace = asObj(step1["trace"], "steps[0].trace");
  const pid = asObj(trace["pid"], "steps[0].trace.pid");

  if (input.mission_timeout_ms !== undefined) mission["mission_timeout_ms"] = input.mission_timeout_ms;
  if (input.kp !== undefined) pid["kp"] = input.kp;
  if (input.ki !== undefined) pid["ki"] = input.ki;
  if (input.kd !== undefined) pid["kd"] = input.kd;
  if (input.max_turn_pwm !== undefined) trace["max_turn_pwm"] = input.max_turn_pwm;

  const after = YAML.stringify(root);
  fs.writeFileSync(yamlPath, after, "utf-8");

  let genResult: { code: number | null; stdout: string; stderr: string } | null = null;
  if (input.generate_header ?? true) {
    genResult = await runMake("make gen-mission", repoRoot, 180000);
  }

  return {
    action: "tune_actions_trace_left",
    path: yamlPath,
    changed: before !== after,
    generate_header: input.generate_header ?? true,
    generate_result: genResult,
  };
}

