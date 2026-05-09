import fs from "node:fs";
import path from "node:path";
import type { JsonRecord, RunContext, TelemetryRow } from "../utils/types.js";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const DEFAULT_RUNS_DIR = path.resolve(REPO_ROOT, "logs", "runs");

function safeJsonParse(text: string): JsonRecord {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      return parsed as JsonRecord;
    }
  } catch {
    // ignore and fallback
  }
  return {};
}

function parseValue(raw: string): number | string {
  if (raw.trim() === "") return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function parseCsv(content: string): TelemetryRow[] {
  const lines = content.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((x) => x.trim());
  const rows: TelemetryRow[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    if (cols.length < header.length) continue;
    const row: TelemetryRow = {};
    for (let j = 0; j < header.length; j += 1) {
      row[header[j]] = parseValue(cols[j] ?? "");
    }
    rows.push(row);
  }
  return rows;
}

function listRunDirs(runsDir: string): string[] {
  if (!fs.existsSync(runsDir)) return [];
  return fs
    .readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(runsDir, entry.name))
    .sort((a, b) => b.localeCompare(a));
}

export class TelemetryFileClient {
  private readonly runsDir: string;

  constructor(runsDir = DEFAULT_RUNS_DIR) {
    this.runsDir = runsDir;
  }

  getLatestRun(): RunContext {
    const dirs = this.listRuns().map((r) => r.runDir);
    for (const runDir of dirs) {
      const telemetryPath = path.join(runDir, "telemetry.csv");
      const metaPath = path.join(runDir, "meta.json");
      const eventsPath = path.join(runDir, "events.csv");
      if (!fs.existsSync(telemetryPath)) continue;

      const meta = fs.existsSync(metaPath)
        ? safeJsonParse(fs.readFileSync(metaPath, "utf-8"))
        : {};
      const telemetryRows = parseCsv(fs.readFileSync(telemetryPath, "utf-8"));
      const runId = String(meta.run_id ?? path.basename(runDir));

      return { runDir, runId, meta, telemetryPath, eventsPath, telemetryRows };
    }
    throw new Error(`no telemetry run found under: ${this.runsDir}`);
  }

  listRuns(): Array<{ runId: string; runDir: string }> {
    return listRunDirs(this.runsDir).map((runDir) => ({
      runId: path.basename(runDir),
      runDir,
    }));
  }

  getRunById(runId: string): RunContext {
    const runDir = path.join(this.runsDir, runId);
    const telemetryPath = path.join(runDir, "telemetry.csv");
    const metaPath = path.join(runDir, "meta.json");
    const eventsPath = path.join(runDir, "events.csv");

    if (!fs.existsSync(telemetryPath)) {
      throw new Error(`run not found: ${runId}`);
    }

    const meta = fs.existsSync(metaPath) ? safeJsonParse(fs.readFileSync(metaPath, "utf-8")) : {};
    const telemetryRows = parseCsv(fs.readFileSync(telemetryPath, "utf-8"));
    const resolvedRunId = String(meta.run_id ?? path.basename(runDir));
    return { runDir, runId: resolvedRunId, meta, telemetryPath, eventsPath, telemetryRows };
  }
}

export function numberFrom(row: TelemetryRow, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}
