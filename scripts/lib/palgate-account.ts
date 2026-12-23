import { z } from "zod";

import {
  PALGATE_HOST,
  PALGATE_PATH,
  palgateHeaders,
  type PalGateSession,
  sessionSchema,
} from "../../src/palgate-protocol.ts";
import { type DiscoveredGate, discoverGates } from "./provisioning.ts";

/** Account calls for the local CLI. This module has no function that opens a gate. */
const LINK_TIMEOUT_MS = 3 * 60_000;
const READ_TIMEOUT_MS = 15_000;

const okSchema = z.looseObject({ status: z.literal("ok") });
const linkSchema = z.looseObject({
  user: z.looseObject({ id: z.coerce.string(), token: z.string() }),
  secondary: z.coerce.number(),
});

async function readJson(
  path: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(`https://${PALGATE_HOST}${PALGATE_PATH}/${path}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.status === 401) throw new Error("PalGate did not accept the session. Link again.");
  // The reply can hold private data, so the error does not include it.
  if (!response.ok || !okSchema.safeParse(body).success) {
    throw new Error(`PalGate refused a read request (HTTP ${response.status})`);
  }
  return body;
}

/** Waits until the owner scans the QR code in the PalGate app. */
export async function waitForLink(linkId: string): Promise<PalGateSession> {
  const headers = { accept: "application/json", "user-agent": "gate-connector/1.0" };
  const reply = linkSchema.safeParse(
    await readJson(`un/secondary/init/${linkId}`, headers, LINK_TIMEOUT_MS),
  );
  const session = reply.success
    ? sessionSchema.safeParse({
        phone: reply.data.user.id,
        token: reply.data.user.token,
        tokenType: reply.data.secondary,
      })
    : undefined;
  if (!session?.success) throw new Error("PalGate returned an unexpected link reply");
  return session.data;
}

export async function listGates(session: PalGateSession): Promise<DiscoveredGate[]> {
  return discoverGates(await readJson("devices", await palgateHeaders(session), READ_TIMEOUT_MS));
}
