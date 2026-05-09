import { mean, numberFrom } from "../clients/telemetryFileClient.js";
import type { TelemetryRow } from "../utils/types.js";

function abs(value: number): number {
  return Math.abs(value);
}

export function countLineLost(rows: TelemetryRow[]): number {
  return rows.filter((row) => {
    const flags = numberFrom(row, ["flags"], 0);
    return (flags & 1) !== 0;
  }).length;
}

export function countPwmSaturated(rows: TelemetryRow[]): number {
  return rows.filter((row) => {
    const flags = numberFrom(row, ["flags"], 0);
    return (flags & 2) !== 0;
  }).length;
}

export function summarizeMotion(rows: TelemetryRow[]) {
  const targetSpeed = rows.map((r) => numberFrom(r, ["target_speed"]));
  const actualSpeed = rows.map((r) => numberFrom(r, ["actual_speed"]));
  const pwmLeft = rows.map((r) => numberFrom(r, ["pwm_left", "pwm_l"]));
  const pwmRight = rows.map((r) => numberFrom(r, ["pwm_right", "pwm_r"]));

  const maxPwm = Math.max(
    0,
    ...pwmLeft.map((v) => abs(v)),
    ...pwmRight.map((v) => abs(v)),
  );

  return {
    avg_target_speed: mean(targetSpeed),
    avg_actual_speed: mean(actualSpeed),
    avg_pwm_left: mean(pwmLeft),
    avg_pwm_right: mean(pwmRight),
    max_pwm: maxPwm,
  };
}

export function analyzeLineTrace(rows: TelemetryRow[]) {
  const lineError = rows.map((r) => numberFrom(r, ["line_error"]));
  const lineErrorFiltered = rows.map((r) => numberFrom(r, ["line_error_filtered"]));
  const steer = rows.map((r) => numberFrom(r, ["steer_cmd"]));
  const targetSpeed = rows.map((r) => numberFrom(r, ["target_speed"]));
  const actualSpeed = rows.map((r) => numberFrom(r, ["actual_speed"]));

  const lineErrAbs = lineError.map((v) => abs(v));
  const divergence = lineError.map((v, i) => abs(v - lineErrorFiltered[i]));
  const steerDelta = steer.slice(1).map((v, i) => abs(v - steer[i]));
  const speedGap = targetSpeed.map((v, i) => abs(v - actualSpeed[i]));

  return {
    sway_index: mean(steerDelta),
    line_error_amplitude: mean(lineErrAbs),
    filtered_divergence: mean(divergence),
    pwm_saturation_count: countPwmSaturated(rows),
    steer_over_variation_count: steerDelta.filter((d) => d > 20).length,
    suspected_line_lost_count: countLineLost(rows),
    speed_gap_mean: mean(speedGap),
  };
}

export function analyzeMotorHealth(rows: TelemetryRow[]) {
  const encLeft = rows.map((r) => numberFrom(r, ["encoder_left"]));
  const encRight = rows.map((r) => numberFrom(r, ["encoder_right"]));
  const pwmLeft = rows.map((r) => numberFrom(r, ["pwm_left", "pwm_l"]));
  const pwmRight = rows.map((r) => numberFrom(r, ["pwm_right", "pwm_r"]));
  const actualSpeed = rows.map((r) => numberFrom(r, ["actual_speed"]));

  const encoderDiff = encLeft.map((v, i) => abs(v - encRight[i]));
  const pwmDiff = pwmLeft.map((v, i) => abs(v - pwmRight[i]));

  const stoppedSamples = rows.filter((r) => {
    const pl = abs(numberFrom(r, ["pwm_left", "pwm_l"]));
    const pr = abs(numberFrom(r, ["pwm_right", "pwm_r"]));
    return pl < 3 && pr < 3;
  });

  const stopDrift = stoppedSamples.filter((r) => {
    const el = abs(numberFrom(r, ["encoder_left"]));
    const er = abs(numberFrom(r, ["encoder_right"]));
    return el > 5 || er > 5;
  }).length;

  return {
    encoder_diff_mean: mean(encoderDiff),
    pwm_diff_mean: mean(pwmDiff),
    speed_response_mean: mean(actualSpeed),
    stop_count_drift_samples: stopDrift,
    suspected_encoder_fault: mean(encoderDiff) > 120 || stopDrift > 5,
    suspected_motor_bias: mean(pwmDiff) > 8,
  };
}

export function suggestPidFromRows(
  rows: TelemetryRow[],
  current?: { kp: number; ki: number; kd: number },
) {
  const metrics = analyzeLineTrace(rows);
  const base = current ?? { kp: 0.35, ki: 0.0, kd: 0.03 };

  let kp = base.kp;
  let ki = base.ki;
  let kd = base.kd;
  const reasons: string[] = [];
  const risks: string[] = [];
  const nextChecks: string[] = [];

  if (metrics.line_error_amplitude > 18) {
    kp += 0.08;
    reasons.push("line_error振れ幅が大きいため追従ゲインを増やす");
    risks.push("過大応答で蛇行が増える可能性");
  }
  if (metrics.sway_index > 12 || metrics.filtered_divergence > 10) {
    kd += 0.03;
    reasons.push("操舵変動が大きいため微分で減衰を追加");
    risks.push("ノイズ増幅で微振動が出る可能性");
  }
  if (metrics.speed_gap_mean > 20) {
    ki += 0.005;
    reasons.push("速度乖離が継続しているため定常偏差補正を追加");
    risks.push("積分飽和で復帰が遅くなる可能性");
  }

  nextChecks.push("line_lost回数とpwm飽和回数が改善するか");
  nextChecks.push("recover遷移頻度が減るか");

  return {
    recommended_kp: Number(kp.toFixed(3)),
    recommended_ki: Number(ki.toFixed(3)),
    recommended_kd: Number(kd.toFixed(3)),
    base_pid: base,
    reasons,
    risks,
    next_validation_points: nextChecks,
    based_on: metrics,
  };
}
