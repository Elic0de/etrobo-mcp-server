import { execFile } from "node:child_process";
import path from "node:path";

function runCommand(command: string, args: string[], cwd: string, timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const anyErr = error as NodeJS.ErrnoException & { code?: number };
        resolve({ stdout, stderr: `${stderr}\n${anyErr.message}`.trim(), code: typeof anyErr.code === "number" ? anyErr.code : null });
        return;
      }
      resolve({ stdout, stderr, code: 0 });
    });
  });
}

export async function validateWorkspaceTool(input?: { target?: "verify" | "mission-check" | "test" | "build"; timeout_ms?: number }) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const target = input?.target ?? "verify";
  const timeoutMs = input?.timeout_ms ?? 180000;
  const result = await runCommand("make", [target], repoRoot, timeoutMs);
  return {
    action: "validate_workspace",
    target,
    repo_root: repoRoot,
    exit_code: result.code,
    ok: result.code === 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
