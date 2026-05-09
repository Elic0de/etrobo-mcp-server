import { RaspiApiClient } from "../clients/raspiApiClient.js";

export async function startRunTool(input: {
  mission_start_id: number;
  mission_end_id: number;
  ttl_ms?: number;
  control_api_base_url?: string;
}) {
  const api = new RaspiApiClient(input.control_api_base_url);
  const response = await api.runProfile(input.mission_start_id, input.mission_end_id, input.ttl_ms ?? 1200);
  return {
    action: "start_run",
    api: api.describe(),
    request: input,
    response,
  };
}

export async function stopRunTool(input?: { control_api_base_url?: string }) {
  const api = new RaspiApiClient(input?.control_api_base_url);
  const response = await api.emergencyStop();
  return {
    action: "stop_run",
    api: api.describe(),
    response,
  };
}

export async function shutdownRunTool(input?: { control_api_base_url?: string }) {
  const api = new RaspiApiClient(input?.control_api_base_url);
  const response = await api.shutdown();
  return {
    action: "shutdown_run",
    api: api.describe(),
    response,
  };
}
