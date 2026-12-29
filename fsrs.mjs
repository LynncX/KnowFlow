// Zero-dependency FSRS-4.5 spaced repetition scheduler for KnowFlow.
// Models Stability (S, days), Difficulty (D, 1..10), and Retrievability (R, 0..1).

export const RATING = {
  AGAIN: 1, // Incorrect / exposed misconception -> immediate re-practice
  HARD: 2,  // Correct with hint / heavy hesitation -> cautious interval
  GOOD: 3,  // Independent correct recall -> standard FSRS growth
  EASY: 4   // Effortless independent transfer -> accelerated growth
};

// Default FSRS-4.5 parameter vector (w0..w16).
const W = [
  0.4072, 1.1829, 3.1262, 15.4722, // w0..w3: initial stability for Again/Hard/Good/Easy
  7.2102, 0.5316, 1.0651, 0.0234,  // w4..w7: difficulty init & mean reversion
  1.616,  0.1544, 1.0824,          // w8..w10: stability growth after recall
  1.9813, 0.0953, 0.2975, 2.2042,  // w11..w14: post-lapse stability
  0.2407, 2.9466                   // w15..w16: hard penalty & easy bonus
];

const FACTOR = 19 / 81;
const DECAY = -0.5;
const MS_PER_DAY = 86_400_000;
const MS_PER_MIN = 60_000;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function retrievability(elapsedDays, stability) {
  if (!Number.isFinite(stability) || stability <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return clamp(Math.pow(1 + FACTOR * (t / stability), DECAY), 0, 1);
}

export function nextIntervalDays(stability, desiredRetention = 0.9, maxDays = 180) {
  if (!Number.isFinite(stability) || stability <= 0) return 0;
  const r = clamp(desiredRetention, 0.7, 0.97);
  const raw = (stability / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
  return clamp(Math.round(raw * 10) / 10, 0.5, maxDays);
}

function initialStability(rating) {
  return Math.max(0.1, W[rating - 1]);
}

function initialDifficulty(rating) {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(d, rating) {
  const nextD = d - W[6] * (rating - 3);
  const d0Good = initialDifficulty(RATING.GOOD);
  return clamp(W[7] * d0Good + (1 - W[7]) * nextD, 1, 10);
}

function stabilityAfterRecall(d, s, r, rating) {
  const hardPenalty = rating === RATING.HARD ? W[15] : 1;
  const easyBonus = rating === RATING.EASY ? W[16] : 1;
  const growth = Math.exp(W[8]) *
    (11 - d) *
    Math.pow(s, -W[9]) *
    (Math.exp(W[10] * (1 - r)) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + growth));
}

function stabilityAfterForget(d, s, r) {
  const next = W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(s + 1, W[13]) - 1) *
    Math.exp(W[14] * (1 - r));
  return clamp(next, 0.1, Math.max(0.1, s));
}

/**
 * Compute next FSRS memory state given current card state and a review rating (1..4).
 */
export function scheduleReview(card, rating, now = Date.now(), { desiredRetention = 0.9 } = {}) {
  if (![1, 2, 3, 4].includes(rating)) {
    throw new Error('复习评分必须是 1 (Again) ~ 4 (Easy) 的整数。');
  }
  const reps = card?.reps ?? 0;
  const lapses = card?.lapses ?? 0;
  const lastReviewedAt = card?.lastReviewedAt ?? null;
  const elapsedDays = lastReviewedAt ? Math.max(0, (now - lastReviewedAt) / MS_PER_DAY) : 0;

  let stability;
  let difficulty;
  let newReps = reps + 1;
  let newLapses = lapses;
  let currentR = reps > 0 ? retrievability(elapsedDays, card.stability) : 0;

  if (reps === 0 || !card?.stability) {
    stability = initialStability(rating);
    difficulty = initialDifficulty(rating);
    if (rating === RATING.AGAIN) newLapses = lapses + 1;
  } else {
    difficulty = nextDifficulty(card.difficulty ?? 5.0, rating);
    if (rating === RATING.AGAIN) {
      stability = stabilityAfterForget(difficulty, card.stability, currentR);
      newLapses = lapses + 1;
    } else if (elapsedDays < 1 && card.stability < 1.0) {
      // Same-day relearning graduation (FSRS-5 short-term stability step):
      // graduating from an immediate re-practice session schedules next day check.
      const base = rating === RATING.HARD ? 0.8 : rating === RATING.GOOD ? 1.5 : 3.0;
      stability = Math.max(card.stability * 1.6, base);
    } else {
      stability = stabilityAfterRecall(difficulty, card.stability, currentR, rating);
    }
  }

  let intervalDays;
  let nextReviewAt;
  if (rating === RATING.AGAIN) {
    // Re-practice soon (10 minutes) rather than waiting days.
    intervalDays = 0;
    nextReviewAt = now + 10 * MS_PER_MIN;
  } else if (rating === RATING.HARD && reps === 0) {
    // First-time assisted/hard recall: verify independently tomorrow.
    intervalDays = 1;
    nextReviewAt = now + MS_PER_DAY;
  } else {
    intervalDays = nextIntervalDays(stability, desiredRetention);
    nextReviewAt = now + Math.round(intervalDays * MS_PER_DAY);
  }

  return {
    stability: Number(stability.toFixed(4)),
    difficulty: Number(difficulty.toFixed(4)),
    retrievability: reps > 0 ? Number(currentR.toFixed(4)) : 1,
    reps: newReps,
    lapses: newLapses,
    intervalDays,
    lastReviewedAt: now,
    nextReviewAt
  };
}

/**
 * Compute real-time mastery score (0..100) and forgetting risk at timestamp `now`.
 */
export function evaluateMemory(card, now = Date.now()) {
  if (!card || !card.reps || !card.stability) {
    return { retrievability: 0, elapsedDays: 0, isDue: false, overdueDays: 0 };
  }
  const elapsedDays = card.lastReviewedAt ? Math.max(0, (now - card.lastReviewedAt) / MS_PER_DAY) : 0;
  const r = retrievability(elapsedDays, card.stability);
  const dueAt = card.nextReviewAt ?? now;
  const isDue = now >= dueAt || r < 0.85;
  const overdueDays = now > dueAt ? Number(((now - dueAt) / MS_PER_DAY).toFixed(2)) : 0;
  return {
    retrievability: Number(r.toFixed(4)),
    elapsedDays: Number(elapsedDays.toFixed(2)),
    isDue,
    overdueDays
  };
}
