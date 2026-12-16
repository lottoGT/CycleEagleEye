import { MAX_PLAUSIBLE_POWER_W } from './api.js';
/**
 * 沒有功率計的車手，用速度、坡度、體重、車重、CdA 估算功率（重力 + 滾動阻力 + 風阻）。
 * 物理常數沿用舊版 VirtualPowerEngine。不考慮風與跟車減阻，所以估算值只是參考，
 * 一律以 powerEstimated: true 標示。
 */

const GRAVITY = 9.80665;
/** kg/m³，約 20°C、低海拔 */
const AIR_DENSITY = 1.204;
/** 公路車柏油路面滾動阻力係數 */
const CRR = 0.0045;
const DRIVETRAIN_EFFICIENCY = 0.97;
/** 低於這個速度（4.5 km/h，步行／定點 GPS 漂移）視為停車，估算值為 0 */
const STOPPED_BELOW_MPS = 1.25;
/** 估算用坡度上下限（%），限制 DEM 網格階梯或高度雜訊造成的極端值 */
const MAX_ESTIMATE_GRADE_PCT = 25;

export interface PowerEstimateInput {
  speedMps: number;
  gradePct: number;
  riderKg: number;
  bikeKg: number;
  cdaM2: number;
}

/** 估算踩踏功率（W，四捨五入成整數）。下坡滑行時不會是負值。 */
export function estimatePowerW(input: PowerEstimateInput): number {
  const v = input.speedMps;
  if (!Number.isFinite(v) || !Number.isFinite(input.gradePct) || !(v >= STOPPED_BELOW_MPS)) return 0;
  const clampedGrade = Math.max(-MAX_ESTIMATE_GRADE_PCT, Math.min(MAX_ESTIMATE_GRADE_PCT, input.gradePct));
  const mass = input.riderKg + input.bikeKg;
  const theta = Math.atan(clampedGrade / 100);
  const gravity = mass * GRAVITY * Math.sin(theta) * v;
  const rolling = mass * GRAVITY * Math.cos(theta) * CRR * v;
  const aero = 0.5 * AIR_DENSITY * input.cdaM2 * v ** 3;
  const wheel = gravity + rolling + aero;
  return Math.max(0, Math.round(wheel / DRIVETRAIN_EFFICIENCY));
}

export interface ResolvePowerInput {
  /** 功率計量到的值；沒有就是 undefined/null */
  measuredW?: number | null;
  /** 速度未知時不估算 */
  speedMps: number | null;
  /** 坡度未知（不在路線上、也沒有海拔）時不估算 */
  gradePct: number | null;
  riderKg: number;
  bikeKg: number;
  cdaM2: number;
}

export interface ResolvedPower {
  powerW: number | null;
  powerEstimated: boolean;
  wPerKg: number | null;
}

/** 有量測值就用量測值；否則能估就估（標 estimated），資料不夠就是 null */
export function resolvePower(input: ResolvePowerInput): ResolvedPower {
  let powerW: number | null = null;
  let powerEstimated = false;
  if (input.measuredW != null) {
    powerW = input.measuredW;
  } else if (input.speedMps != null && input.gradePct != null) {
    powerW = estimatePowerW({
      speedMps: input.speedMps,
      gradePct: input.gradePct,
      riderKg: input.riderKg,
      bikeKg: input.bikeKg,
      cdaM2: input.cdaM2,
    });
    powerEstimated = true;
    // GPS 跳點造成的離譜速度會估出幾十萬瓦，這種值寧可不顯示
    if (powerW > MAX_PLAUSIBLE_POWER_W) {
      powerW = null;
      powerEstimated = false;
    }
  }
  const wPerKg =
    powerW !== null && input.riderKg > 0 ? Math.round((powerW / input.riderKg) * 100) / 100 : null;
  return { powerW, powerEstimated, wPerKg };
}
