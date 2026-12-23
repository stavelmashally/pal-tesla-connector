import { connect } from "cloudflare:sockets";
import { describe, expect, inject, it, vi } from "vitest";

import { PalGateCloud } from "../src/palgate-cloud.ts";
import { deriveToken, type PalGateSession } from "../src/palgate-protocol.ts";

const session: PalGateSession = {
  phone: "972501234567",
  token: "00112233445566778899aabbccddeeff",
  tokenType: 2,
};

it.each([
  [0, "01"],
  [1, "11"],
  [2, "21"],
] as const)("derives the same type %i token as pylgate", async (tokenType, prefix) => {
  expect(await deriveToken({ ...session, tokenType }, 1_766_500_000_000)).toBe(
    `${prefix}00E26D9733874017E92FEAC967FA54C1A2A96DD4DC2E`,
  );
});

const openSocket = () => connect({ hostname: "127.0.0.1", port: inject("originPort") });
const arrived = async (device: string) => {
  const response = await fetch(`http://127.0.0.1:${inject("originPort")}/count/${device}`);
  return Number(await response.text());
};

describe("on a real connection", () => {
  it.each(["KEEPALIVE", "CHUNKED"])("sends one request for each call (%s)", async (device) => {
    const provider = new PalGateCloud(session, openSocket);
    const signal = AbortSignal.timeout(2_000);
    expect(await provider.open({ deviceId: device }, signal)).toEqual({ kind: "accepted" });
    expect(await provider.open({ deviceId: device }, signal)).toEqual({ kind: "accepted" });
    expect(await arrived(device)).toBe(2);
  });

  it.each(["CLOSE", "RESET"])("does not send again after %s without a reply", async (device) => {
    const provider = new PalGateCloud(session, openSocket);
    await provider.open({ deviceId: "WARMUP" }, AbortSignal.timeout(2_000));
    await expect(provider.open({ deviceId: device }, AbortSignal.timeout(2_000))).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await arrived(device)).toBe(1);
  });

  it("closes the connection when the time is over and does not send again", async () => {
    const provider = new PalGateCloud(session, openSocket);
    await expect(provider.open({ deviceId: "SILENT" }, AbortSignal.timeout(100))).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await arrived("SILENT")).toBe(1);
  });
});

async function openWith(reply: string) {
  let sent = "";
  const sockets = vi.fn(() => {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    return {
      readable,
      writable: new WritableStream<Uint8Array>({
        async write(chunk) {
          sent += new TextDecoder().decode(chunk);
          void writer.write(new TextEncoder().encode(reply)).then(() => writer.close());
        },
      }),
      closed: Promise.resolve(),
      close: () => Promise.resolve(),
    } as unknown as Socket;
  });
  const provider = new PalGateCloud(session, sockets);
  const outcome = await provider
    .open({ deviceId: "DEVICE1", outputId: "2" }, new AbortController().signal)
    .catch(() => ({ kind: "error" }));
  return { kind: outcome.kind, sent, connections: sockets.mock.calls.length };
}

const http = (status: number, body: string) => `HTTP/1.1 ${status} X\r\n\r\n${body}`;

describe("request and reply", () => {
  it("asks for the exact device and output and does not send the session token", async () => {
    const { sent } = await openWith(http(200, "{}"));
    expect(sent).toMatch(
      /^GET \/v1\/bt\/device\/DEVICE1\/open-gate\?openBy=100&outputNum=2 HTTP\/1\.1\r\nhost: api1\.pal-es\.com\r\n/,
    );
    expect(sent).toMatch(/\r\nconnection: close\r\n\r\n$/);
    expect(sent.toLowerCase()).not.toContain(session.token);
  });

  it.each([
    ["accepted", 200, '{"err":null,"status":"ok","msg":"Gate opened: true"}'],
    ["unknown", 200, '{"err":null,"status":"ok","msg":"Gate opened: false"}'],
    ["unknown", 200, '{"status":"ok"}'],
    ["unknown", 200, '{"status":"ok","msg":"queued"}'],
    ["unknown", 200, "<html></html>"],
    ["unknown", 302, ""],
    ["unknown", 408, '{"err":"timeout","status":"failed"}'],
    ["unknown", 500, '{"err":"x","status":"failed"}'],
    ["rejected", 200, '{"err":"x","status":"failed"}'],
    ["rejected", 400, '{"err":"not authorized","status":"failed"}'],
    ["authorization_expired", 401, ""],
  ])("reports %s for HTTP %i %s on one connection", async (kind, status, body) => {
    expect(await openWith(http(status, body))).toMatchObject({ kind, connections: 1 });
  });

  it.each([
    ["no reply", ""],
    ["no HTTP", "garbage\r\n\r\n"],
    ["a cut body", 'HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\n{"status":"ok"}'],
    ["a cut chunk", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n99\r\n{}"],
    ["a very long reply", `HTTP/1.1 200 OK\r\nX: ${"a".repeat(70_000)}`],
  ])("gives no result for %s", async (_, reply) => {
    expect(await openWith(reply)).toMatchObject({ kind: "error", connections: 1 });
  });
});
