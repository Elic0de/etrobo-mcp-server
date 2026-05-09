import { RaspiApiClient } from "../clients/raspiApiClient.js";

type CalibrationControlInput = {
  operation: "apply_values" | "confirm" | "skip";
  black?: number;
  white?: number;
  blue?: number;
  edge_sign?: 1 | -1;
  control_api_base_url?: string;
};

export async function calibrationControlTool(input: CalibrationControlInput) {
  const api = new RaspiApiClient(input.control_api_base_url);

  if (input.operation === "confirm") {
    const response = await api.calibrationConfirm();
    return { action: "calibration_control", operation: input.operation, api: api.describe(), response };
  }

  if (input.operation === "skip") {
    const response = await api.calibrationSkip();
    return { action: "calibration_control", operation: input.operation, api: api.describe(), response };
  }

  const black = input.black;
  const white = input.white;
  const blue = input.blue;
  if (black === undefined || white === undefined || blue === undefined) {
    throw new Error("apply_values requires black/white/blue");
  }
  const edgeSign = input.edge_sign ?? 1;
  const response = await api.calibrationApplyValues({ black, white, blue, edge_sign: edgeSign });
  return {
    action: "calibration_control",
    operation: input.operation,
    api: api.describe(),
    request: { black, white, blue, edge_sign: edgeSign },
    response,
  };
}
