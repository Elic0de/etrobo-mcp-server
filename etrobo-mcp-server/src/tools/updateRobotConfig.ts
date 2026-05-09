import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

type ConfigKey = "missions_left" | "missions_right" | "raspi_mission" | "raspi_settings";

const TARGET_PATHS: Record<ConfigKey, string> = {
  missions_left: path.join("spike", "config", "missions_left.yaml"),
  missions_right: path.join("spike", "config", "missions_right.yaml"),
  raspi_mission: path.join("raspi", "config", "mission.yaml"),
  raspi_settings: path.join("raspi", "config", "settings.py"),
};

function parseByType(target: ConfigKey, text: string): void {
  if (target === "raspi_settings") return;
  YAML.parse(text);
}

export async function updateRobotConfigTool(input: {
  target: ConfigKey;
  content: string;
  backup?: boolean;
}) {
  const repoRoot = path.resolve(process.cwd(), "..");
  const rel = TARGET_PATHS[input.target];
  const absPath = path.join(repoRoot, rel);

  if (!fs.existsSync(absPath)) {
    throw new Error(`config file not found: ${absPath}`);
  }

  parseByType(input.target, input.content);

  const before = fs.readFileSync(absPath, "utf-8");
  const backupEnabled = input.backup ?? true;
  let backupPath: string | null = null;

  if (backupEnabled) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${absPath}.bak.${stamp}`;
    fs.copyFileSync(absPath, backupPath);
  }

  fs.writeFileSync(absPath, input.content, "utf-8");

  return {
    action: "update_robot_config",
    target: input.target,
    path: absPath,
    backup_path: backupPath,
    bytes_before: Buffer.byteLength(before, "utf-8"),
    bytes_after: Buffer.byteLength(input.content, "utf-8"),
  };
}
