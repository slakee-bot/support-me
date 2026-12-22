/**
 * Tracks the Soroban event listener's cursor-recovery state and poll liveness
 * in-process so `GET /health` can report an out-of-retention gap (#268) or a
 * listener that has stopped polling / is failing every poll (#680) instead of
 * only ever showing up in logs. Mirrors executorHealth.ts: the listener
 * writes here, the health route only reads.
 */

/**
 * A listener is reported stale once it has gone this many poll intervals
 * without a successful poll (#680). A single missed interval is normal
 * scheduling jitter; several in a row means the timer was cleared (reset
 * pause) or every poll is throwing.
 */
const STALE_POLL_INTERVALS = 3;

/** Fallback poll cadence used until the listener reports its real interval. */
const DEFAULT_EXPECTED_INTERVAL_MS = 5_000;

export interface EventListenerHealthReport {
  /** Last-known position, mirrored from the DB-persisted checkpoint. */
  lastCursor: string | null;
  /**
   * Set when the stored cursor was rejected by the RPC as outside the
   * node's retention window and the listener had to restart from the
   * oldest retained ledger — events between the old cursor and that
   * ledger were never seen and never will be.
   */
  gapDetected: boolean;
  gapDetectedAt: string | null;
  /** The ledger the listener actually resumed from after the gap. */
  recoveredFromLedger: number | null;
  /** True once the listener's poll loop has started in this process. */
  started: boolean;
  /** ISO timestamp of the last poll that completed without throwing. */
  lastPollAt: string | null;
  /** Error message from the most recent failed poll; cleared by the next success. */
  lastPollError: string | null;
  lastPollErrorAt: string | null;
  expectedIntervalMs: number;
  msSinceLastPoll: number | null;
  /**
   * True when the listener should be polling but has not completed a
   * successful poll within `expectedIntervalMs * STALE_POLL_INTERVALS`.
   */
  stale: boolean;
}

class EventListenerHealthTracker {
  private lastCursor: string | null = null;
  private gapDetectedAt: string | null = null;
  private recoveredFromLedger: number | null = null;
  private started = false;
  private startedAt: number | null = null;
  private lastPollAt: number | null = null;
  private lastPollError: string | null = null;
  private lastPollErrorAt: number | null = null;
  private expectedIntervalMs = DEFAULT_EXPECTED_INTERVAL_MS;

  setCursor(cursor: string | null): void {
    this.lastCursor = cursor;
  }

  /**
   * Records that the listener's poll loop started (#680), so staleness can be
   * judged against its real cadence rather than a fixed guess.
   */
  markStarted(expectedIntervalMs?: number): void {
    this.started = true;
    this.startedAt = Date.now();
    if (expectedIntervalMs && expectedIntervalMs > 0) {
      this.expectedIntervalMs = expectedIntervalMs;
    }
  }

  /**
   * Records that the poll loop was intentionally stopped (#680) — a network
   * reset pause or shutdown. Clears `started` so a deliberate stop is not
   * misreported as a stale/failing listener; the cursor and gap are kept.
   */
  markStopped(): void {
    this.started = false;
  }

  /** Records a poll that completed without throwing (#680). */
  recordPollSuccess(at = Date.now()): void {
    this.lastPollAt = at;
    this.lastPollError = null;
    this.lastPollErrorAt = null;
  }

  /** Records a poll that threw, so a listener failing every tick is visible (#680). */
  recordPollError(error: unknown, at = Date.now()): void {
    this.lastPollError = error instanceof Error ? error.message : String(error);
    this.lastPollErrorAt = at;
  }

  /** Records that the stored cursor was outside retention and recovery ran. */
  recordGap(recoveredFromLedger: number, at = new Date()): void {
    this.gapDetectedAt = at.toISOString();
    this.recoveredFromLedger = recoveredFromLedger;
  }

  /** Clears the gap flag — called once an operator acknowledges it, or on full reset. */
  clearGap(): void {
    this.gapDetectedAt = null;
    this.recoveredFromLedger = null;
  }

  reset(): void {
    this.lastCursor = null;
    this.clearGap();
    this.started = false;
    this.startedAt = null;
    this.lastPollAt = null;
    this.lastPollError = null;
    this.lastPollErrorAt = null;
    this.expectedIntervalMs = DEFAULT_EXPECTED_INTERVAL_MS;
  }

  getHealth(now = Date.now()): EventListenerHealthReport {
    const reference = this.lastPollAt ?? this.startedAt;
    const msSinceLastPoll = reference != null ? now - reference : null;
    const stale =
      this.started &&
      msSinceLastPoll != null &&
      msSinceLastPoll > this.expectedIntervalMs * STALE_POLL_INTERVALS;

    return {
      lastCursor: this.lastCursor,
      gapDetected: this.gapDetectedAt !== null,
      gapDetectedAt: this.gapDetectedAt,
      recoveredFromLedger: this.recoveredFromLedger,
      started: this.started,
      lastPollAt: this.lastPollAt != null ? new Date(this.lastPollAt).toISOString() : null,
      lastPollError: this.lastPollError,
      lastPollErrorAt:
        this.lastPollErrorAt != null ? new Date(this.lastPollErrorAt).toISOString() : null,
      expectedIntervalMs: this.expectedIntervalMs,
      msSinceLastPoll,
      stale,
    };
  }
}

export const eventListenerHealth = new EventListenerHealthTracker();
