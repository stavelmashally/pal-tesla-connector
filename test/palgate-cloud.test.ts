import { describe, expect, it } from "vitest";

import { deriveToken, PalGateCloud, type PalGateSession } from "../src/palgate-cloud.ts";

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

async function openWith(status: number, body: string, output: string | undefined = "2") {
  const requests: Request[] = [];
  const provider = new PalGateCloud(session, async (input, init) => {
    requests.push(new Request(input as URL, init));
    return new Response(body, { status });
  });
  const outcome = await provider.open(
    { deviceId: "DEVICE1", outputId: output },
    new AbortController().signal,
  );
  return { kind: outcome.kind, requests };
}

describe("open request", () => {
  it("sends one GET to the exact device and output, without the session token", async () => {
    const { requests } = await openWith(
      200,
      '{"err":null,"status":"ok","msg":"Gate opened: true"}',
    );
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET https://api1.pal-es.com/v1/bt/device/DEVICE1/open-gate?openBy=100&outputNum=2",
    ]);
    expect(JSON.stringify([...(requests[0]?.headers ?? [])])).not.toContain(session.token);
  });

  it.each([
    ["accepted", 200, '{"err":null,"status":"ok","msg":"Gate opened: true"}'],
    ["unknown", 200, '{"err":null,"status":"ok","msg":"Gate opened: false"}'],
    ["unknown", 200, "<html></html>"],
    ["unknown", 200, "{}"],
    ["unknown", 302, ""],
    ["unknown", 408, ""],
    ["unknown", 500, '{"err":"x","status":"failed"}'],
    ["rejected", 200, '{"err":"x","status":"failed"}'],
    ["rejected", 400, '{"err":"not authorized","status":"failed"}'],
    ["authorization_expired", 401, ""],
  ])("reports %s for HTTP %i %s", async (kind, status, body) => {
    expect((await openWith(status, body)).kind).toBe(kind);
  });
});
