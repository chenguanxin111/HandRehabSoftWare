import type { RehabPrescription } from "../types/protocol";

function splitMinutes(total: number, count: 1 | 2 | 3): number[] {
  const safeTotal = Math.max(count, Math.round(total));
  if (count === 1) return [safeTotal];
  if (count === 2) {
    const first = Math.max(1, Math.ceil(safeTotal * 0.6));
    return [first, Math.max(1, safeTotal - first)];
  }
  const first = Math.max(1, Math.round(safeTotal * 0.45));
  const second = Math.max(1, Math.round(safeTotal * 0.3));
  const third = Math.max(1, safeTotal - first - second);
  return [first, second, third];
}

// durationSec is authoritative. Whole-minute labels are estimates, never timers.
export function taskBudget(
  plan: Partial<RehabPrescription> | null,
  preferred = 8,
) {
  const minutes = plan?.planSummary?.durationMin ?? preferred;
  const count = plan?.extensionOnly || minutes <= 4 ? 1 : minutes <= 9 ? 2 : 3;
  const labels = splitMinutes(minutes, count);
  const totalSec = plan?.durationSec ?? minutes * 60;
  const extensionSec = Math.round((totalSec * labels[0]) / minutes);
  const pinchSec =
    count === 2
      ? totalSec - extensionSec
      : count === 3
        ? Math.round((totalSec * labels[1]) / minutes)
        : 0;
  return {
    labels,
    totalSec,
    extensionSec,
    pinchSec,
    gameSec: totalSec - extensionSec - pinchSec,
  };
}

export function executable(plan: RehabPrescription) {
  return (
    !!plan.planSummary &&
    Number.isFinite(plan.targetFlexionDeg) &&
    plan.targetFlexionDeg >= 20 &&
    plan.targetFlexionDeg <= 90 &&
    Number.isInteger(plan.holdMs) &&
    plan.holdMs >= 200 &&
    plan.holdMs <= 3000 &&
    Number.isInteger(plan.durationSec) &&
    plan.durationSec >= 20 &&
    plan.durationSec <= 1800 &&
    Number.isInteger(plan.planSummary.cycles) &&
    plan.planSummary.cycles >= 1 &&
    plan.planSummary.cycles <= 5 &&
    Number.isInteger(plan.planSummary.durationMin) &&
    plan.planSummary.durationMin >= 3 &&
    (plan.restSec === undefined ||
      (Number.isInteger(plan.restSec) &&
        plan.restSec >= 0 &&
        plan.restSec <= 120)) &&
    (plan.repsPerSet === undefined ||
      (Number.isInteger(plan.repsPerSet) &&
        plan.repsPerSet >= 1 &&
        plan.repsPerSet <= 12))
  );
}
