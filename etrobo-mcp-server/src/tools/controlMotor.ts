import { RaspiApiClient } from "../clients/raspiApiClient.js";

export async function motorTestTool(input: {
  left_pwm: number;
  right_pwm: number;
  duration_ms?: number;
}) {
  const api = new RaspiApiClient();
  const response = await api.motorTest(input.left_pwm, input.right_pwm, input.duration_ms ?? 1000);
  return {
    action: "motor_test",
    api: api.describe(),
    request: input,
    response,
  };
}
