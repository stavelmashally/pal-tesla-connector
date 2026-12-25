# 🚗 pal-tesla-connector

**Open your PalGate gates by talking to your Tesla.**

For example:

> **You:** Open the garden gate.
>
> **Grok:** The request to open the garden gate was accepted.

Once it's set up, there's no app to open and no remote to find. This is a small MCP server that gives Grok, the voice assistant in your Tesla, a tool for opening your gates. You host it yourself on Cloudflare Workers. It uses only services with a free plan, though the first request after a quiet period can run [close to the free CPU limit](docs/research.md#cpu-time-on-the-mock-deployment).

## How it works

```mermaid
flowchart LR
  You([You, driving]) -->|voice| Grok
  Grok -->|MCP + OAuth| Worker[Your Worker]
  Worker -->|one command| PalGate[PalGate cloud]
  PalGate --> Gate([Gate])
```

Grok passes along the name it heard. The Worker checks it against the names you chose, in Hebrew or English. If one matches and the safety checks pass, it sends PalGate a single command.

## Built for a real gate

A voice assistant can mishear, guess or retry. A gate shouldn't.

- 🎯 **Exact names only.** The server never picks a gate for you. If the name is missing or unknown, it sends nothing and tells Grok to ask.
- ☝️ **One request, one command.** The server never retries, and each gate has a 15-second cooldown.
- 🛑 **Stops when unsure.** If a reply gets lost, that gate stays locked out until you review it.
- 🔒 **Yours alone.** Grok can connect only with your passphrase. Your PalGate session is kept in a Git-ignored folder and a Worker secret.
- 🧪 **Safe to try.** The mock deployment uses simulated gates and has no code that can reach PalGate.

## Get started

You need a Tesla with Grok, a Cloudflare account, Node.js 24, pnpm, and a PalGate account with Device Linking allowed. The connector currently expects exactly two gates.

```sh
pnpm install
pnpm palgate:link      # scan a QR code and name your gates
pnpm wrangler login
pnpm deploy:mock --url https://gate-connector-mock.<account>.workers.dev
```

Add the URL it prints as a custom connector at [grok.com/connectors](https://grok.com/connectors), then try it with your voice. Follow the [setup guide](docs/guide.md) for the voice tests and for going live.

Curious about the details? The [research notes](docs/research.md) cover the PalGate protocol, Grok connectors and the design decisions.

## ⚠️ Before you use it

This opens physical gates through an unofficial PalGate interface that can change at any time. An accepted command doesn't prove the gate moved, so always look before you drive.

The server only sees the name Grok sends. If Grok guesses a valid name, the server can't tell, so run the [voice tests](docs/guide.md#4-test-the-voice-in-the-car) with the mock first. Voice control from inside the car hasn't been confirmed yet.

This is an independent project, not affiliated with PalGate, Tesla or xAI.

[MIT](LICENSE)
