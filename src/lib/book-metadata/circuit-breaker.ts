import { GOOGLE_CB_COOLDOWN_MS, GOOGLE_CB_THRESHOLD, type CircuitBreaker } from "./types";

export type { CircuitBreaker };

export function createCircuitBreaker(): CircuitBreaker {
  return { consecutiveRateLimits: 0, cooldownUntil: 0, trips: 0 };
}

export function isCoolingDown(state: CircuitBreaker, now = Date.now()): boolean {
  return state.cooldownUntil > now;
}

/** Records one 429 response. Opens the circuit after `threshold` consecutive 429s. */
export function recordRateLimit(state: CircuitBreaker, now = Date.now()): void {
  state.consecutiveRateLimits += 1;
  if (state.consecutiveRateLimits >= GOOGLE_CB_THRESHOLD) {
    state.cooldownUntil = now + GOOGLE_CB_COOLDOWN_MS;
    state.trips += 1;
    state.consecutiveRateLimits = 0;
  }
}

export function recordSuccess(state: CircuitBreaker): void {
  state.consecutiveRateLimits = 0;
}

export function cooldownRemainingMs(state: CircuitBreaker, now = Date.now()): number {
  return Math.max(0, state.cooldownUntil - now);
}
