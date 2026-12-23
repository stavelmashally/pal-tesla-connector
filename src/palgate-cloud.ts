import { z } from "zod";

import type { GateProvider, ProviderOutcome } from "./palgate.ts";
import { type GateTarget, targetOutput } from "./registry.ts";

/**
 * Unofficial PalGate cloud protocol. See docs/research.md for the sources.
 * This is an independent implementation of the protocol. It copies no GPL code.
 */
export const PALGATE_API = "https://api1.pal-es.com/v1/bt";
const USER_AGENT = "gate-connector/1.0";

export const sessionSchema = z
  .object({
    /** The PalGate user ID: a phone number in international format, digits only. */
    phone: z.string().regex(/^[1-9][0-9]{7,14}$/),
    token: z.string().regex(/^[0-9a-fA-F]{32}$/),
    tokenType: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  })
  .strict();

export type PalGateSession = z.infer<typeof sessionSchema>;

const BLOCK = 16;
const TOKEN_CLOCK_OFFSET_SECONDS = 2;
const DERIVATION_KEY_PREFIX = [0xfa, 0xd3, 0x25, 0x72, 0x81, 0x29];
const DERIVATION_KEY_SUFFIX = [0x3a, 0xb4, 0x5a, 0x65];

/** Derives the request token. The cloud accepts it for some seconds only. */
export async function deriveToken(session: PalGateSession, nowMs: number): Promise<string> {
  const phone = new Uint8Array(8);
  new DataView(phone.buffer).setBigUint64(0, BigInt(session.phone));
  const userId = phone.subarray(2);

  const derivationKey = Uint8Array.from([
    ...DERIVATION_KEY_PREFIX,
    ...userId,
    ...DERIVATION_KEY_SUFFIX,
  ]);
  const timeKey = await decryptBlock(derivationKey, fromHex(session.token));

  const timeBlock = new Uint8Array(BLOCK);
  timeBlock.set([0x0a, 0x0a], 1);
  new DataView(timeBlock.buffer).setUint32(
    10,
    Math.floor(nowMs / 1_000) + TOKEN_CLOCK_OFFSET_SECONDS,
  );
  const proof = await encryptBlock(timeKey, timeBlock);

  return toHex(Uint8Array.from([session.tokenType * 0x10 + 0x01, ...userId, ...proof]));
}

export async function palgateHeaders(session: PalGateSession): Promise<Headers> {
  return new Headers({
    accept: "application/json",
    "user-agent": USER_AGENT,
    "x-bt-token": await deriveToken(session, Date.now()),
  });
}

export class PalGateCloud implements GateProvider {
  readonly #session: PalGateSession;
  readonly #fetch: typeof fetch;

  constructor(
    session: PalGateSession,
    fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.#session = session;
    this.#fetch = fetcher;
  }

  async open(target: GateTarget, signal: AbortSignal): Promise<ProviderOutcome> {
    const url = new URL(`${PALGATE_API}/device/${encodeURIComponent(target.deviceId)}/open-gate`);
    url.searchParams.set("openBy", "100");
    url.searchParams.set("outputNum", targetOutput(target));
    const response = await this.#fetch(url, {
      headers: await palgateHeaders(this.#session),
      redirect: "manual",
      signal,
    });
    return readOutcome(response);
  }
}

const replySchema = z.object({
  err: z.unknown().optional(),
  status: z.string().optional(),
  msg: z.string().optional(),
});

/** Only a clear reply gives a certain result. All other replies are unknown. */
async function readOutcome(response: Response): Promise<ProviderOutcome> {
  if (response.status === 401) return { kind: "authorization_expired" };

  const reply = replySchema.safeParse(await response.json().catch(() => undefined));
  if (!reply.success) return { kind: "unknown" };
  const { err, status, msg } = reply.data;

  const refused = Boolean(err) || status === "failed";
  if (response.status >= 400 && response.status < 500 && refused) return { kind: "rejected" };
  if (!response.ok) return { kind: "unknown" };
  if (refused) return { kind: "rejected" };
  if (status === "ok" && !/false/i.test(msg ?? "")) return { kind: "accepted" };
  return { kind: "unknown" };
}

const ZERO_IV = new Uint8Array(BLOCK);

function importKey(key: Uint8Array<ArrayBuffer>, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, "AES-CBC", false, [usage]);
}

/** Web Crypto has no ECB mode. CBC with a zero IV gives the same first block. */
async function encryptBlock(
  key: Uint8Array<ArrayBuffer>,
  block: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: ZERO_IV },
    await importKey(key, "encrypt"),
    block,
  );
  return new Uint8Array(encrypted, 0, BLOCK);
}

/** CBC decryption needs valid padding, so this appends an encrypted padding block. */
async function decryptBlock(
  key: Uint8Array<ArrayBuffer>,
  block: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const padding = await encryptBlock(
    key,
    block.map((byte) => byte ^ BLOCK),
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: ZERO_IV },
    await importKey(key, "decrypt"),
    Uint8Array.from([...block, ...padding]),
  );
  return new Uint8Array(decrypted);
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}
