import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return v as Obj;
}

function parseOne(filePath: string): Obj | null {
  try {
    const text = fs.readFileSync(filePath, "utf-8");
    const root = asObj(YAML.parse(text));
    if (!root) return null;
    const missionsRaw = root.missions;
    const missions = Array.isArray(missionsRaw)
      ? missionsRaw
          .map((m) => asObj(m))
          .filter((m): m is Obj => m !== null)
          .map((m) => ({
            mission_id: m.mission_id ?? null,
            name: m.name ?? null,
            steps_count: Array.isArray(m.steps) ? m.steps.length : 0,
          }))
      : [];
    return {
      file: path.basename(filePath),
      path: filePath,
      set_name: root.set_name ?? null,
      profile_id: root.profile_id ?? null,
      schema_version: root.schema_version ?? null,
      missions,
    };
  } catch {
    return null;
  }
}

export async function listMissionProfilesTool() {
  const repoRoot = path.resolve(process.cwd(), "..");
  const dir = path.join(repoRoot, "spike", "config");
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^missions_.*\.yaml$/.test(f))
    .map((f) => path.join(dir, f))
    .sort();

  const profiles = files
    .map((fp) => parseOne(fp))
    .filter((v): v is Obj => v !== null);

  return {
    action: "list_mission_profiles",
    count: profiles.length,
    profiles,
    note: "facts only: parsed from spike/config/missions_*.yaml",
    recommended_next_tool: "set_mission_profile_config",
  };
}

