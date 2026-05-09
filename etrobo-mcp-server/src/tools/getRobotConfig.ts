import fs from "node:fs";
import path from "node:path";

function readTextOrNull(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, "utf-8");
}

export async function getRobotConfigTool() {
  const repoRoot = path.resolve(process.cwd(), "..");
  const raspiSettings = path.join(repoRoot, "raspi", "config", "settings.py");
  const raspiMission = path.join(repoRoot, "raspi", "config", "mission.yaml");
  const spikeMissionLeft = path.join(repoRoot, "spike", "config", "missions_left.yaml");
  const spikeMissionRight = path.join(repoRoot, "spike", "config", "missions_right.yaml");

  return {
    pid_related: {
      raspi_settings_py: readTextOrNull(raspiSettings),
    },
    speed_controller_related: {
      mission_yaml: readTextOrNull(raspiMission),
    },
    limiter_related: {
      mission_yaml: readTextOrNull(raspiMission),
    },
    sensor_calibration_related: {
      mission_yaml: readTextOrNull(raspiMission),
    },
    mission_related: {
      missions_left_yaml: readTextOrNull(spikeMissionLeft),
      missions_right_yaml: readTextOrNull(spikeMissionRight),
    },
    paths: {
      raspi_settings: raspiSettings,
      raspi_mission: raspiMission,
      spike_missions_left: spikeMissionLeft,
      spike_missions_right: spikeMissionRight,
    },
  };
}
