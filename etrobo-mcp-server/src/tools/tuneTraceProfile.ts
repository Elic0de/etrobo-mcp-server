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

function containsTracePid(root: Obj): boolean {
  const missions = root.missions;
  if (!Array.isArray(missions) || missions.length === 0) return false;
  const mission0 = asObj(missions[0], "missions[0]");
  const steps = mission0.steps;
  if (!Array.isArray(steps) || steps.length === 0) return false;
  const step0 = asObj(steps[0], "steps[0]");
  const trace = asObj(step0.trace, "steps[0].trace");
  const pid = asObj(trace.pid, "steps[0].trace.pid");
  return typeof pid.kp === "number" && typeof pid.ki === "number" && typeof pid.kd === "number";
}

export async function tuneTraceProfileTool(input: {
  profile_id: number;
  course?: "left" | "right";
  mission_timeout_ms?: number;
  kp?: number;
  ki?: number;
  kd?: number;
  max_turn_pwm?: number;
  generate_header?: boolean;
}) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const configDir = path.join(repoRoot, "spike", "config");
  const files = fs.readdirSync(configDir)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => path.join(configDir, f));

  const candidates: Array<{ path: string; root: Obj }> = [];
  for (const fp of files) {
    try {
      const root = asObj(YAML.parse(fs.readFileSync(fp, "utf-8")), fp);
      if (Number(root.profile_id) !== input.profile_id) continue;
      if (!containsTracePid(root)) continue;
      candidates.push({ path: fp, root });
    } catch {
      // skip invalid/irrelevant files
    }
  }
  if (candidates.length === 0) {
    throw new Error(`no trace-tunable profile file found for profile_id=${input.profile_id}`);
  }

  let target = candidates[0];
  if (input.course) {
    const matched = candidates.find((c) => c.path.includes(`_${input.course}.yaml`));
    if (matched) target = matched;
  }

  const before = fs.readFileSync(target.path, "utf-8");
  const root = target.root;
  const mission0 = asObj((root.missions as unknown[])[0], "missions[0]");
  const step0 = asObj((mission0.steps as unknown[])[0], "steps[0]");
  const trace = asObj(step0.trace, "steps[0].trace");
  const pid = asObj(trace.pid, "steps[0].trace.pid");

  if (input.mission_timeout_ms !== undefined) mission0.mission_timeout_ms = input.mission_timeout_ms;
  if (input.kp !== undefined) pid.kp = input.kp;
  if (input.ki !== undefined) pid.ki = input.ki;
  if (input.kd !== undefined) pid.kd = input.kd;
  if (input.max_turn_pwm !== undefined) trace.max_turn_pwm = input.max_turn_pwm;

  const after = YAML.stringify(root);
  fs.writeFileSync(target.path, after, "utf-8");

  let genResult: { code: number | null; stdout: string; stderr: string } | null = null;
  if (input.generate_header ?? true) {
    genResult = await runMake("make gen-mission", repoRoot, 180000);
  }

  return {
    action: "tune_trace_profile",
    profile_id: input.profile_id,
    course: input.course ?? null,
    path: target.path,
    matched_candidates: candidates.map((c) => c.path),
    changed: before !== after,
    generate_header: input.generate_header ?? true,
    generate_result: genResult,
    recommended_next_tool: "run_one_cycle",
  };
}

