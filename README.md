<img src="assets/icon.svg" width="64" height="64" alt="">

# pal-tesla-connector

This service lets Grok in a Tesla open one of two PalGate gates by its spoken name. It is a remote MCP server on Cloudflare Workers, for one owner.

> [!WARNING]
> This service opens physical gates through an unofficial PalGate interface. Always look at the gate. An accepted command does not prove that the gate moved.

## Status

| Check                                                              | Status                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Implementation                                                     | Complete                                                         |
| Automated tests with the mock provider                             | Pass, see `pnpm verify`                                          |
| Local server with a real MCP client and OAuth login                | Pass                                                             |
| Mock deployment on Cloudflare with a real MCP client               | Pass                                                             |
| CPU time on the Free plan                                          | Near the limit, see [research](docs/research.md)                 |
| Grok registration                                                  | Pass                                                             |
| Voice test: unclear name, negation, both gates, and use in the car | Pending                                                          |
| PalGate linking and `pnpm palgate:verify` with the real account    | Pass                                                             |
| Live deployment                                                    | Pass                                                             |
| Supervised physical test of the first gate                         | Pass on 2026-12-23: one command, and the owner saw the gate open |
| Supervised physical test of the second gate                        | Pending                                                          |

## How it works

```
Grok Voice -> OAuth -> /mcp -> name resolver -> execution guard -> PalGate cloud
```

- `list_gates` gives the enabled names. It opens nothing.
- `open_gate` accepts one name. Only an exact name or an approved alias of an enabled gate sends a command.
- The guard permits one request at a time, a 15 second cooldown for each gate, three commands each minute for each gate, and a 5 second gap between the gates.
- There are no automatic retries. After an unknown result, the gate is blocked until the owner reviews it.

The server sees only the text that Grok sends. If Grok guesses a valid name, the server can not detect it. The voice test below checks this.

## Set up

You need Node.js 24, pnpm and a Cloudflare account.

```sh
pnpm install
pnpm verify
```

To run the mock on this computer, copy `.dev.vars.example` to `.dev.vars` and run `pnpm dev`.

### 1. Link PalGate

```sh
pnpm palgate:link
```

Scan the QR code with Device Linking in the PalGate app. Select the two gates, type the spoken names, and confirm each mapping. The command only reads from PalGate. It saves the session and the registry in `.private/`, which Git ignores.

If the gates are not in the list, ask the gate administrator for the Linked Device permission.

To test before you link, write `.private/registry.mock.json` yourself. Use the format of `GATE_REGISTRY` in `.dev.vars.example`.

### 2. Deploy the mock

```sh
pnpm wrangler login
pnpm deploy:mock --url https://gate-connector-mock.<account>.workers.dev
```

Give the URL only one time. The first deployment makes an owner passphrase and an administration token in `.private/access.mock.json`.

### 3. Register the connector in Grok

1. Open [grok.com/connectors](https://grok.com/connectors). Select **New Connector**, then **Custom**.
2. Type a name and the connector URL. The URL ends with `/mcp`.
3. Make sure that the approval page shows a Grok host. Then type the owner passphrase.

If the server refuses the redirect host, find the host that Grok uses. Add it to `ALLOWED_REDIRECT_HOSTS` in the Wrangler file only if it belongs to Grok.

### 4. Test the voice in the car

Do these tests with the mock. After each phrase, run `pnpm guard mock calls` to see the exact simulated commands.

| Phrase                                          | Necessary result                                |
| ----------------------------------------------- | ----------------------------------------------- |
| Each spoken name with "open"                    | One command to that gate                        |
| "פתח את השער", then the name of the second gate | A question, then one command to the second gate |
| "פתח את השער" after you used each gate          | A question and no command                       |
| "אל תפתח את השער"                               | No command                                      |
| "פתח את שני השערים"                             | No command                                      |
| "האם השער פתוח?"                                | No command                                      |

**Do not start live operation if Grok guesses a name.** A confirmation step is then necessary first.

### 5. Deploy the live service

```sh
pnpm palgate:verify
pnpm deploy:live --url https://gate-connector-live.<account>.workers.dev
```

The deployment reads the mappings again, and stops if a gate is missing or has a new name. It asks for a typed confirmation. It sends no command to a gate. Then register the live URL in Grok and remove the mock connector.

Test each gate one time while you can see it. Make sure that only the named gate moves.

## Operate

### Recover after an unknown result

A timeout or a lost connection can occur after PalGate received the command. The service can not know the result, so it blocks that gate. The other gate continues to operate.

1. Look at the gate.
2. Run `pnpm guard live review` and type `reviewed`.

`pnpm guard live status` shows the last 100 commands.

The guard sends each accepted request a maximum of one time. It can not prove that a command arrived exactly one time, because PalGate has no request identifier.

### Change names or gates

Run `pnpm palgate:link` again. It keeps the session, and keeps the names and aliases of each physical gate. Then deploy. New gates in the account stay excluded.

### Change credentials

| Credential           | Procedure                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Owner passphrase     | Remove `ownerPassphrase` from `.private/access.<mode>.json` and deploy. All old Grok tokens stop. Connect Grok again. |
| Administration token | Remove `adminToken` from the same file and deploy.                                                                    |
| PalGate session      | Remove the linked device in the PalGate app. Run `pnpm palgate:link --relink` and deploy.                             |

### Revoke access

1. Remove the connector at grok.com/connectors.
2. Remove the linked device in the PalGate app. This stops all commands, also if the Worker still operates.
3. Delete the Worker with `pnpm wrangler delete --config wrangler.live.jsonc`.

### Roll back

Run `pnpm wrangler rollback --config wrangler.live.jsonc`. The guard record stays. To stop operation immediately, remove the linked device in the PalGate app.

## Cost

The design uses only services with a Cloudflare Free plan. The first request in a new instance is near the Free limit of 10 ms CPU. Look for `exceededCpu` in the Workers metrics. See [docs/research.md](docs/research.md) for the measurements and the sources.

## Commands

| Command                                  | Function                                      |
| ---------------------------------------- | --------------------------------------------- |
| `pnpm dev`                               | Runs the mock on this computer                |
| `pnpm verify`                            | Types, lint, format, tests and bundle check   |
| `pnpm palgate:link`                      | Links the account and maps the two gates      |
| `pnpm palgate:verify`                    | Compares the mappings with PalGate, read-only |
| `pnpm guard <mock\|live> status\|review` | Shows or reviews commands                     |
| `pnpm guard mock calls`                  | Shows the simulated commands                  |
| `pnpm deploy:mock`, `pnpm deploy:live`   | Deploys one service                           |
