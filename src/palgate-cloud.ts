import { connect } from "cloudflare:sockets";
import { z } from "zod";

import { type HttpReply, sendOnce } from "./http-once.ts";
import type { GateProvider, ProviderOutcome } from "./palgate.ts";
import {
  PALGATE_HOST,
  PALGATE_PATH,
  palgateHeaders,
  type PalGateSession,
} from "./palgate-protocol.ts";
import { type GateTarget, targetOutput } from "./registry.ts";

export type OpenSocket = () => Socket;

const connectToPalGate: OpenSocket = () =>
  connect({ hostname: PALGATE_HOST, port: 443 }, { secureTransport: "on", allowHalfOpen: false });

export class PalGateCloud implements GateProvider {
  readonly #session: PalGateSession;
  readonly #openSocket: OpenSocket;

  constructor(session: PalGateSession, openSocket: OpenSocket = connectToPalGate) {
    this.#session = session;
    this.#openSocket = openSocket;
  }

  async open(target: GateTarget, signal: AbortSignal): Promise<ProviderOutcome> {
    const query = new URLSearchParams({ openBy: "100", outputNum: targetOutput(target) });
    const path = `${PALGATE_PATH}/device/${encodeURIComponent(target.deviceId)}/open-gate?${query}`;
    const headers = { host: PALGATE_HOST, ...(await palgateHeaders(this.#session)) };
    return readOutcome(await sendOnce(this.#openSocket(), path, headers, signal));
  }
}

const replySchema = z.object({
  err: z.unknown().optional(),
  status: z.string().optional(),
  msg: z.string().optional(),
});

/** Only a clear reply gives a certain result. All other replies are unknown. */
function readOutcome({ status: httpStatus, body }: HttpReply): ProviderOutcome {
  if (httpStatus === 401) return { kind: "authorization_expired" };

  const reply = replySchema.safeParse(parseBody(body));
  if (!reply.success) return { kind: "unknown" };
  const { err, status, msg } = reply.data;

  const answered = httpStatus === 200 || (httpStatus >= 400 && httpStatus < 500);
  if (!answered || httpStatus === 408) return { kind: "unknown" };
  if (err || status === "failed") return { kind: "rejected" };
  if (httpStatus === 200 && status === "ok" && msg === "Gate opened: true") {
    return { kind: "accepted" };
  }
  return { kind: "unknown" };
}

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
