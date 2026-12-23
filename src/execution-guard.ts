import { DurableObject } from "cloudflare:workers";

import type { GateProvider, ProviderOutcome } from "./palgate.ts";
import { type GateTarget, targetKey } from "./registry.ts";

export const PROVIDER_TIMEOUT_MS = 5_000;
export const COOLDOWN_MS = 15_000;
export const RATE_WINDOW_MS = 60_000;
export const MAX_DISPATCHES_PER_WINDOW = 3;
/** Two gates can not start inside this gap, also when the first provider reply is fast. */
export const CROSS_GATE_GAP_MS = 5_000;
/** A reservation without a result after this time has an unknown outcome. */
export const STALE_RESERVATION_MS = 3 * PROVIDER_TIMEOUT_MS;
const RETENTION_MS = 24 * 60 * 60 * 1_000;

/**
 * reserved -> accepted | rejected | uncertain
 * uncertain -> reviewed (owner only)
 */
type DispatchState = "reserved" | "accepted" | "rejected" | "uncertain" | "reviewed";

type DispatchRow = {
  request_id: string;
  target_key: string;
  reserved_at: number;
  state: DispatchState;
};

export type LedgerEntry = {
  requestId: string;
  targetKey: string;
  reservedAt: number;
  state: DispatchState;
};

export type Refusal =
  | { readonly kind: "review_required" }
  | { readonly kind: "busy" }
  | { readonly kind: "cooldown"; readonly retryAfterMs: number }
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number };

export type Reservation = { readonly kind: "reserved" } | Refusal;

/**
 * The one coordination point for both gates. Each method runs without an await,
 * so the runtime can not interleave two reservations.
 */
export class ExecutionGuard extends DurableObject {
  readonly #sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.#sql = ctx.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS dispatches (
        request_id TEXT PRIMARY KEY,
        target_key TEXT NOT NULL,
        reserved_at INTEGER NOT NULL,
        state TEXT NOT NULL
      )
    `);
  }

  reserve(requestId: string, key: string): Reservation {
    const now = Date.now();
    this.#expireReservations(now);

    const rows = this.#sql
      .exec<DispatchRow>("SELECT * FROM dispatches ORDER BY reserved_at DESC")
      .toArray();
    const refusal = refuse(rows, key, now);
    if (refusal) return refusal;

    this.#sql.exec(
      "DELETE FROM dispatches WHERE state != 'uncertain' AND reserved_at < ?",
      now - RETENTION_MS,
    );
    this.#sql.exec(
      "INSERT INTO dispatches (request_id, target_key, reserved_at, state) VALUES (?, ?, ?, 'reserved')",
      requestId,
      key,
      now,
    );
    return { kind: "reserved" };
  }

  /** A result can only close an open reservation. It never clears an uncertain one. */
  settle(requestId: string, state: "accepted" | "rejected" | "uncertain"): void {
    this.#sql.exec(
      "UPDATE dispatches SET state = ? WHERE request_id = ? AND state = 'reserved'",
      state,
      requestId,
    );
  }

  ledger(): LedgerEntry[] {
    this.#expireReservations(Date.now());
    return this.#sql
      .exec<DispatchRow>(
        "SELECT * FROM dispatches ORDER BY state = 'uncertain' DESC, reserved_at DESC LIMIT 100",
      )
      .toArray()
      .map((row) => ({
        requestId: row.request_id,
        targetKey: row.target_key,
        reservedAt: row.reserved_at,
        state: row.state,
      }));
  }

  /** Owner recovery. Returns false when the request is not waiting for review. */
  markReviewed(requestId: string): boolean {
    this.#expireReservations(Date.now());
    return (
      this.#sql.exec(
        "UPDATE dispatches SET state = 'reviewed' WHERE request_id = ? AND state = 'uncertain'",
        requestId,
      ).rowsWritten > 0
    );
  }

  #expireReservations(now: number): void {
    this.#sql.exec(
      "UPDATE dispatches SET state = 'uncertain' WHERE state = 'reserved' AND reserved_at <= ?",
      now - STALE_RESERVATION_MS,
    );
  }
}

/** Rows are newest first. */
function refuse(rows: readonly DispatchRow[], key: string, now: number): Refusal | undefined {
  const own = rows.filter((row) => row.target_key === key);
  if (own.some((row) => row.state === "uncertain")) return { kind: "review_required" };
  if (rows.some((row) => row.state === "reserved")) return { kind: "busy" };

  const lastOwn = own[0];
  if (lastOwn && now - lastOwn.reserved_at < COOLDOWN_MS) {
    return { kind: "cooldown", retryAfterMs: COOLDOWN_MS - (now - lastOwn.reserved_at) };
  }
  const oldestCounted = own[MAX_DISPATCHES_PER_WINDOW - 1];
  if (oldestCounted && now - oldestCounted.reserved_at < RATE_WINDOW_MS) {
    return {
      kind: "rate_limited",
      retryAfterMs: RATE_WINDOW_MS - (now - oldestCounted.reserved_at),
    };
  }
  const last = rows[0];
  if (last && now - last.reserved_at < CROSS_GATE_GAP_MS) return { kind: "busy" };
  return undefined;
}

export type GuardStub =
  | Pick<ExecutionGuard, "reserve" | "settle">
  | DurableObjectStub<ExecutionGuard>;

export type Activation = ProviderOutcome | Refusal | { readonly kind: "guard_unavailable" };

/**
 * Reserve, dispatch once, record the result. Nothing here retries.
 * If the Worker stops after the reservation, the row stays and later becomes uncertain.
 */
export async function activateOnce(
  guard: GuardStub,
  provider: GateProvider,
  target: GateTarget,
  requestId: string,
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<Activation> {
  const startedAt = Date.now();
  let reservation: Reservation;
  try {
    reservation = await guard.reserve(requestId, targetKey(target));
  } catch {
    return { kind: "guard_unavailable" };
  }
  if (reservation.kind !== "reserved") return reservation;
  // A late reply can arrive after the reservation expired and the other gate started.
  if (Date.now() - startedAt >= PROVIDER_TIMEOUT_MS) return { kind: "guard_unavailable" };

  const outcome = await dispatch(provider, target, timeoutMs);
  try {
    await guard.settle(requestId, ledgerState(outcome));
  } catch {
    // The open reservation expires to uncertain and blocks this gate until owner review.
  }
  return outcome;
}

async function dispatch(
  provider: GateProvider,
  target: GateTarget,
  timeoutMs: number,
): Promise<ProviderOutcome> {
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = new Promise<ProviderOutcome>((resolve) => {
    signal.addEventListener("abort", () => resolve({ kind: "unknown" }), { once: true });
  });
  try {
    return await Promise.race([provider.open(target, signal), timedOut]);
  } catch {
    return { kind: "unknown" };
  }
}

function ledgerState(outcome: ProviderOutcome): "accepted" | "rejected" | "uncertain" {
  switch (outcome.kind) {
    case "accepted":
      return "accepted";
    case "rejected":
    case "authorization_expired":
      return "rejected";
    case "unknown":
      return "uncertain";
  }
}
