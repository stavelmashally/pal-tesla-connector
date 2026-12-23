# Research

Date of all checks: 2026-12-23. "Read" means that the source text was read. "Not tested" means that no real account, car or gate was used.

## PalGate

| Question            | Finding                                                                                                                                                                                      | Evidence                                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Official public API | None found. [PAL](https://www.pal-es.com/) describes the app and the cloud, but no developer API. This project uses the protocol that community projects use. PAL can change it at any time. | Read                                                                                                                         |
| Linking             | The app scans a QR code with `{"id": "<uuid>"}`. The client waits on `GET un/secondary/init/<uuid>` and receives a user ID, a session token and a token type.                                | [ha-palgate](https://github.com/doron1/ha-palgate) `config_flow.py`, [pylgate](https://github.com/DonutByte/pylgate) example |
| Permission          | The gate administrator must permit Linked Device for the user. Without it, PalGate returns HTTP 400 "Secondary device not authorized!". The app usually permits two linked devices.          | ha-palgate README                                                                                                            |
| Discovery           | `GET devices` returns all controllers of the account. A true `outputN` field is an output that the user can operate.                                                                         | ha-palgate `_gates()`                                                                                                        |
| Names               | `customNameN` is the name from the app and `nameN` is the default name.                                                                                                                      | ha-palgate `_gates()`                                                                                                        |
| Address             | `GET device/<id>/open-gate?openBy=100&outputNum=<N>`. One device with two outputs can be two gates.                                                                                          | ha-palgate `api.py`                                                                                                          |
| Result              | Success is HTTP 200 with no `err`, `status: "ok"` and `msg: "Gate opened: true"`. It confirms the command, not the movement. The API gives no gate position.                                 | pylgate tests, ha-palgate README                                                                                             |
| Proximity           | A device has a `localOnly` field, and pylgate does not open such a device through the cloud. The link command excludes these devices.                                                        | pylgate tests                                                                                                                |
| Request token       | It includes the time and is valid for approximately 5 seconds.                                                                                                                               | pylgate `token_generator.py`                                                                                                 |
| Session expiry      | No source gives a lifetime or a token rotation. The session is thus a static Worker secret. HTTP 401 gives `authorization_expired`.                                                          | Uncertain, not tested                                                                                                        |

[Homebridge PalGate](https://github.com/RoeiOfri/homebridge-palgate-opener) always uses output 1. It is not a good model for two outputs.

### Licenses

ha-palgate is Apache-2.0. Homebridge PalGate is MIT, but its token file declares GPL-3.0. pylgate is GPL-3.0. No code was copied. `src/palgate-cloud.ts` is a new implementation on Web Crypto. Its author read these projects to learn the protocol. A test compares its result with values that pylgate calculated for an invented session.

## Grok and Tesla

| Question                                              | Finding                                                                                                                                                                                                                                                 | Evidence                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Custom connector                                      | Supported at grok.com/connectors, New Connector, Custom. The server must be on the public internet.                                                                                                                                                     | [Grok Connectors](https://docs.grok.com/grok/connectors), read                                                                      |
| Authentication                                        | The official page says only "complete any required authentication". A third-party guide says that the form takes a name and a URL only, and that a bridge with OAuth, dynamic client registration and PKCE works. This server supplies these functions. | [Teslemetry](https://teslemetry.com/docs/mcp/grok), [Google Home bridge](https://fullyautomatedthings.com/guides/grok-google-home/) |
| Redirect host                                         | The same guide shows `grok.com` on the approval page and also permits `x.ai`. The exact URL is not documented.                                                                                                                                          | Not tested                                                                                                                          |
| Connectors in the car                                 | The guide says that connectors go to the car with the Grok account. Tesla or Grok documentation that confirms this was not found.                                                                                                                       | Uncertain, not tested                                                                                                               |
| Car requirements                                      | AMD computer, software 2025.26 or later, Premium Connectivity.                                                                                                                                                                                          | Same guide, third party                                                                                                             |
| Hebrew                                                | A news report from September 2026 says that Israeli cars received a Hebrew version of Grok.                                                                                                                                                             | [Wire Israel](https://www.wireisrael.com/news/ai-cars-grok-gemini-27)                                                               |
| Confirmation before a tool call                       | No documentation found. The server can not make sure that Grok asks.                                                                                                                                                                                    | Not tested                                                                                                                          |
| [Tesla Grok page](https://www.tesla.com/support/grok) | The site refused automated access (HTTP 403).                                                                                                                                                                                                           | Not read                                                                                                                            |

## Cloudflare

| Limit on the Free plan | Value                                                                       | Use here                                                       |
| ---------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Worker requests        | 100,000 each day                                                            | Some for each spoken request                                   |
| CPU time               | 10 ms for each request                                                      | Measured on the mock deployment, see below                     |
| Durable Objects        | SQLite storage only. 100,000 requests each day, 100,000 row writes each day | Two calls and approximately two row writes for each activation |
| Workers KV             | Used by the OAuth library for clients and grants                            | Writes only at registration, login and token refresh           |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [remote MCP guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/). No paid service is necessary by design. See the CPU result below for the one risk.

### CPU time on the mock deployment

Measured on 2026-12-23 with `wrangler tail` on `POST /mcp`. Gate requests are rare, so most of them start a new Worker instance, and the first request in an instance is the important one.

| Build                               | First request in a new instance | Later requests |
| ----------------------------------- | ------------------------------- | -------------- |
| Without startup warm-up, 14 samples | 7 to 25 ms, usually about 21 ms | 1 to 6 ms      |
| With startup warm-up, 5 samples     | 6 to 15 ms, median 9 ms         | 1 to 10 ms     |

Cloudflare did not stop a request in these tests, also above 10 ms. It does not promise this. If it stops a request before the reservation, no command goes out. If it stops a request after the reservation, that gate stays blocked until the owner reviews it. If `exceededCpu` appears in the Workers metrics, a paid plan or a smaller MCP library is necessary.

In the first seconds after the first deployment, the simulated call log failed and the connector reported `outcome_unknown`. The guard blocked both gates correctly. The failure did not occur again in later deployments. Its cause is not known. Only the mock has this log.

## Decisions

- **OAuth in the same Worker**, with [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider). Grok has no field for a static token. One random owner passphrase replaces an identity service.
- **MCP SDK 2.5** with `createMcpHandler`. It serves the 2025 and 2026 protocol versions without sessions.
- **Two entry points.** The mock build does not contain the PalGate client. `pnpm check:bundles` proves this on the built files.
- **The guard only records.** The Worker reserves, sends and records. If it stops after the reservation, the open row becomes uncertain and blocks the gate.
- **A single-use socket, not `fetch`, for the open command.** The Workers runtime can send a GET again when a reused connection closes before the reply. [workerd #8100](https://github.com/cloudflare/workerd/issues/8100) confirms this, and an independent review reproduced it here as two commands from one call. `src/http-once.ts` opens one TLS connection, sends one request and closes it. Tests with a real TCP origin count the requests. A read-only request without credentials to the PalGate host from the local Workers runtime returned HTTP 401 in 106 ms, so the TLS connection operates. The PalGate host is on Azure, thus the Workers restriction on connections to Cloudflare addresses does not apply.
- **Only the exact message `Gate opened: true` is a success.** A different message gives an unknown result and blocks the gate until review. If PalGate changes the message, the first supervised test shows it.
- **A 5 second gap between the gates.** The brief asks for one dispatch when requests for the two gates are simultaneous. A fast provider reply could let the second request pass. The gap prevents this.
- **App names do not match by themselves.** Only the spoken name and the aliases that the owner approved can open a gate.
- **Package versions** were at least one week old at selection.
