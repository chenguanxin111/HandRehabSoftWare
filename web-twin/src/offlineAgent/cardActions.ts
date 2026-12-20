import { getActiveUserId, scopedStorageKey } from "../storage/authStore";
import { readMemory } from "../storage/coachMemory";
import { loadAdoptedPrescription, loadSessionRecords } from "../storage/localArchive";
import { loadAllFingerCalibrations, loadBaseline, loadFingerCalibration } from "../training/baselineStore";
import { getActiveSharedSingleFingerSession } from "../training/sharedSingleFingerSession";
import type { TrainingHand } from "../types/protocol";
import type { AssistantMessage } from "./ruleAssistant";

const riskKey = (hand: TrainingHand) => scopedStorageKey("coach.lastRisk." + hand);
export function invalidateCards(hand: TrainingHand) {
  localStorage.setItem(riskKey(hand), String(Date.now()));
}

export function actionContext(hand: TrainingHand) {
  const last = loadSessionRecords().find(r => r.handedness === hand);
  const plan = loadAdoptedPrescription(hand);
  const memory = readMemory(hand);
  return JSON.stringify([getActiveUserId(), hand, localStorage.getItem(riskKey(hand)),
    last?.sessionId, last?.assessment.userFeedback.fatigue, loadBaseline(hand)?.capturedAt,
    Object.values(loadAllFingerCalibrations(hand)).map(c => c.capturedAt),
    plan?.prescriptionId, plan?.adoptedAt, memory.updatedAt]);
}

export function canActivate(message: AssistantMessage, hand: TrainingHand, blocked: boolean) {
  const card = message.card;
  if (!card || blocked || message.dismissed || message.safetyTriggered || card.hand !== hand ||
    !card.expiresAt || card.expiresAt <= Date.now() || message.contextKey !== actionContext(hand)) return false;
  const shared = getActiveSharedSingleFingerSession();
  if (shared?.userId === getActiveUserId() && shared.getSnapshot().safetyLocked) return false;
  const last = loadSessionRecords().find(r => r.handedness === hand);
  if ((last?.assessment.userFeedback.fatigue ?? 0) >= 4 || readMemory(hand).reason === "discomfort") return false;
  if (card.finger != null && ![1,2,3,4].includes(card.finger)) return false;
  if (card.kind === "calibration") return card.actions.includes("calibrate");
  if (card.kind !== "task") return false;
  const rx = message.planCard;
  if (rx) return card.actions.includes("adopt") && card.cardId === rx.prescriptionId &&
    rx.handedness === hand && !rx.userConfirmed && rx.status !== "revoked" && rx.status !== "superseded" &&
    !!(loadBaseline(hand) || loadSessionRecords().some(r => r.handedness === hand && r.mode !== "twin_single_finger" && r.mode !== "game_orchard" &&
      r.assessment.dataHonesty.sourcesUsed.some(s => s === "vision_rear" || s === "vision_front") &&
      r.assessment.fingerRom.some(n => n > 0)));
  if (card.view === "table_tennis") return card.actions.includes("start") && card.finger == null;
  return card.actions.includes("start") && !!card.finger && !!loadFingerCalibration(hand,card.finger) &&
    card.view === "guided";
}
