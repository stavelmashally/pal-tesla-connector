import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import { activateOnce } from "../src/execution-guard.ts";
import type { GateProvider, ProviderOutcome } from "../src/palgate.ts";
import { targetKey } from "../src/registry.ts";
import { guard } from "./client.ts";
import { gardenGate, streetGate } from "./settings.ts";

afterEach(() => reset());

const garden = gardenGate.target;
const street = streetGate.target;

function fakeProvider(reply: () => Promise<ProviderOutcome>): GateProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    open(target) {
      calls.push(targetKey(target));
      return reply();
    },
  };
}
const accepting = () => fakeProvider(async () => ({ kind: "accepted" }));
const hanging = () => fakeProvider(() => new Promise(() => {}));

const activate = (provider: GateProvider, target = garden, timeoutMs = 5_000) =>
  activateOnce(guard(), provider, target, crypto.randomUUID(), timeoutMs);

/** Moves all recorded commands into the past. */
const advance = (ms: number) =>
  runInDurableObject(guard(), (_, state) => {
    state.storage.sql.exec("UPDATE dispatches SET reserved_at = reserved_at - ?", ms);
  });

describe("limits", () => {
  it("uses a 15 second cooldown for each gate", async () => {
    const provider = accepting();
    await activate(provider);
    await advance(14_000);
    expect((await activate(provider)).kind).toBe("cooldown");
    await advance(1_000);
    expect((await activate(provider)).kind).toBe("accepted");
    expect(provider.calls).toHaveLength(2);
  });

  it("permits three commands in a rolling minute", async () => {
    const provider = accepting();
    for (let i = 0; i < 3; i += 1) {
      expect((await activate(provider)).kind).toBe("accepted");
      await advance(16_000);
    }
    expect((await activate(provider)).kind).toBe("rate_limited");
    await advance(12_000);
    expect((await activate(provider)).kind).toBe("accepted");
    expect(provider.calls).toHaveLength(4);
  });

  it("keeps a gap between the two gates and then permits the second", async () => {
    const provider = accepting();
    await activate(provider, garden);
    expect((await activate(provider, street)).kind).toBe("busy");
    await advance(5_000);
    expect((await activate(provider, street)).kind).toBe("accepted");
    expect(provider.calls).toEqual(["DEVICE1:1", "DEVICE1:2"]);
  });

  it("does not queue a command for the other gate during a slow request", async () => {
    const reply = Promise.withResolvers<ProviderOutcome>();
    const slow = fakeProvider(() => reply.promise);
    const first = activate(slow, garden);
    await expect.poll(() => slow.calls.length).toBe(1);
    await advance(6_000);
    expect((await activate(slow, street)).kind).toBe("busy");
    reply.resolve({ kind: "accepted" });
    expect((await first).kind).toBe("accepted");
    expect(slow.calls).toEqual(["DEVICE1:1"]);
  });
});

describe("unknown results", () => {
  it("blocks the gate after a timeout, a restart and a long time", async () => {
    const provider = hanging();
    expect((await activate(provider, garden, 20)).kind).toBe("unknown");
    await evictDurableObject(guard());
    await advance(7 * 24 * 60 * 60_000);
    // An other gate can operate. Its reservation also removes old rows.
    expect((await activate(accepting(), street)).kind).toBe("accepted");
    expect((await activate(provider)).kind).toBe("review_required");
    expect(provider.calls).toHaveLength(1);
  });

  it("blocks the gate when the Worker stopped after the reservation", async () => {
    await guard().reserve(crypto.randomUUID(), targetKey(garden));
    await evictDurableObject(guard());
    const provider = accepting();
    expect((await activate(provider)).kind).toBe("busy");
    await advance(15_000);
    expect((await activate(provider)).kind).toBe("review_required");
    expect(provider.calls).toEqual([]);
  });

  it("does not let a late result clear an uncertain command", async () => {
    const id = crypto.randomUUID();
    await guard().reserve(id, targetKey(garden));
    await guard().settle(id, "uncertain");
    await guard().settle(id, "accepted");
    expect(await guard().ledger()).toMatchObject([{ state: "uncertain" }]);
  });

  it("permits new commands only after the owner review", async () => {
    await activate(hanging(), garden, 20);
    await advance(60_000);
    const [entry] = await guard().ledger();
    expect(await guard().markReviewed(entry?.requestId ?? "")).toBe(true);
    expect((await activate(accepting())).kind).toBe("accepted");
  });

  it("reports the real result when the guard can not record it, and then blocks", async () => {
    const provider = accepting();
    const stub = guard();
    const failing = {
      reserve: (id: string, key: string) => stub.reserve(id, key),
      settle: () => Promise.reject(new Error("down")),
    } as unknown as typeof stub;
    expect((await activateOnce(failing, provider, garden, crypto.randomUUID())).kind).toBe(
      "accepted",
    );
    await advance(15_000);
    expect((await activate(provider)).kind).toBe("review_required");
    expect(provider.calls).toHaveLength(1);
  });
});
