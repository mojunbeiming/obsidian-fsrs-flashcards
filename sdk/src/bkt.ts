/**
 * Bayesian Knowledge Tracing, one knowledge node at a time.
 *
 * FSRS answers "when should this card come back". This answers a different
 * question: "how likely is it that this node is learned at all". The two are
 * kept separate on purpose -- the map's mastery reading and the challenge level
 * of an expedition use this, while scheduling never does.
 *
 * Four parameters, standard BKT: prior mastery, learning rate, guess (correct
 * without knowing) and slip (wrong while knowing). The defaults are the common
 * starting values; nothing here pretends they are calibrated for one person.
 */
export interface BktModel {
  pInit: number;
  pLearn: number;
  pGuess: number;
  pSlip: number;
}

export const DEFAULT_BKT: BktModel = { pInit: 0.15, pLearn: 0.15, pGuess: 0.2, pSlip: 0.1 };

/** Posterior mastery after one observation, then the learning transition. */
export function updateMastery(prior: number, correct: boolean, model: BktModel = DEFAULT_BKT): number {
  const p = Math.max(0.0001, Math.min(0.9999, prior));
  const correctGivenKnown = 1 - model.pSlip;
  const correctGivenUnknown = model.pGuess;
  const wrongGivenKnown = model.pSlip;
  const wrongGivenUnknown = 1 - model.pGuess;
  const likelihoodKnown = correct ? correctGivenKnown : wrongGivenKnown;
  const likelihoodUnknown = correct ? correctGivenUnknown : wrongGivenUnknown;
  const joint = p * likelihoodKnown + (1 - p) * likelihoodUnknown;
  const posterior = joint > 0 ? (p * likelihoodKnown) / joint : p;
  return posterior + (1 - posterior) * model.pLearn;
}

/** Replay one node's answers in order (rating >= 3 counts as correct). */
export function masteryOf(
  ratings: readonly { rating: number; undone?: boolean; practice?: boolean }[],
  model: BktModel = DEFAULT_BKT,
): number {
  let p = model.pInit;
  for (const entry of ratings) {
    if (entry.undone || entry.practice) continue;
    p = updateMastery(p, entry.rating >= 3, model);
  }
  return p;
}

export type FlowTier = "anxious" | "channel" | "bored";

/** Where the recent accuracy sits relative to the flow channel. */
export function flowTier(recentAccuracy: number, sample: number): FlowTier {
  if (sample < 8) return "channel";
  if (recentAccuracy < 0.65) return "anxious";
  if (recentAccuracy > 0.85) return "bored";
  return "channel";
}

export interface FlowAdjustment {
  tier: FlowTier;
  /** Scale applied to the session's new-card limit. */
  newLimitScale: number;
  /** Retention the expedition asks the session to hold. */
  challengeRetention: number;
  /** One line the panel shows, so the adjustment is never silent. */
  reason: string;
}

/**
 * The adjustment stays at session level: it changes how many new cards this
 * session introduces and what the expedition asks for. It never rewrites the
 * user's desiredRetention, because silently changing the scheduler's target is
 * a decision the user did not make.
 */
export function flowAdjustment(tier: FlowTier, accuracy: number): FlowAdjustment {
  if (tier === "anxious") {
    return {
      tier,
      newLimitScale: 0.5,
      challengeRetention: 0.8,
      reason: "近期正确率 " + Math.round(accuracy * 100) + "%：本次少放新卡、挑战线降到 80%",
    };
  }
  if (tier === "bored") {
    return {
      tier,
      newLimitScale: 1.5,
      challengeRetention: 0.9,
      reason: "近期正确率 " + Math.round(accuracy * 100) + "%：本次多放新卡、挑战线提到 90%",
    };
  }
  return {
    tier,
    newLimitScale: 1,
    challengeRetention: 0.85,
    reason: "近期正确率 " + Math.round(accuracy * 100) + "%：保持 85% 挑战线",
  };
}
