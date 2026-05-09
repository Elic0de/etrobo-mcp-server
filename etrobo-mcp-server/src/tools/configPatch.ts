import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const MANIFEST_DIR = path.join(REPO_ROOT, "logs", "mcp");
const MANIFEST_PATH = path.join(MANIFEST_DIR, "config_patch_manifest.json");

type ConfigKey = "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings";

const TARGET_PATHS: Record<ConfigKey, string> = {
  missions_left: path.join("spike", "config", "missions_left.yaml"),
  missions_right: path.join("spike", "config", "missions_right.yaml"),
  raspi_mission: path.join("raspi", "config", "mission.yaml"),
  raspi_settings: path.join("raspi", "config", "settings.py"),
};

function assertValidByType(target: ConfigKey, content: string): void {
  if (target === "raspi_settings") {
    if (!content.includes("=")) {
      throw new Error("raspi_settings content format looks invalid");
    }
    return;
  }
  YAML.parse(content);
}

function readManifest(): Record<string, string> {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8")) as Record<string, string>;
}

function writeManifest(data: Record<string, string>): void {
  fs.mkdirSync(MANIFEST_DIR, { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(data, null, 2), "utf-8");
}

export async function validateConfigPatchTool(input: { target: ConfigKey; content: string }) {
  const absPath = path.join(REPO_ROOT, TARGET_PATHS[input.target]);
  if (!fs.existsSync(absPath)) {
    throw new Error(`config file not found: ${absPath}`);
  }
  assertValidByType(input.target, input.content);
  return {
    valid: true,
    target: input.target,
    path: absPath,
    bytes: Buffer.byteLength(input.content, "utf-8"),
  };
}

export async function applyConfigPatchTool(input: { target: ConfigKey; content: string }) {
  await validateConfigPatchTool(input);
  const absPath = path.join(REPO_ROOT, TARGET_PATHS[input.target]);
  const before = fs.readFileSync(absPath, "utf-8");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${absPath}.bak.${stamp}`;
  fs.copyFileSync(absPath, backupPath);

  fs.writeFileSync(absPath, input.content, "utf-8");

  const manifest = readManifest();
  manifest[input.target] = backupPath;
  writeManifest(manifest);

  return {
    applied: true,
    target: input.target,
    path: absPath,
    backup_path: backupPath,
    bytes_before: Buffer.byteLength(before, "utf-8"),
    bytes_after: Buffer.byteLength(input.content, "utf-8"),
  };
}

export async function rollbackConfigTool(input: { target: ConfigKey }) {
  const absPath = path.join(REPO_ROOT, TARGET_PATHS[input.target]);
  const manifest = readManifest();
  const backupPath = manifest[input.target];

  if (!backupPath || !fs.existsSync(backupPath)) {
    throw new Error(`rollback backup not found for target: ${input.target}`);
  }

  fs.copyFileSync(backupPath, absPath);

  return {
    rolled_back: true,
    target: input.target,
    path: absPath,
    restored_from: backupPath,
  };
}
