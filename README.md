# ClawMuse_MCP

ClawMuse exposes Meta Muse Spark as a bounded request/response tool and adds an experimental encrypted phone relay. The package includes a native OpenClaw plugin and a standalone stdio MCP server.

Three paths are available:

- `muse_spark_ask` calls the Meta Muse Spark Model API.
- `muse_phone_ask` (experimental) sends a request to the Muse agent in the paired Meta AI phone app through the OC_CHAT encrypted relay; it does not call the Model API.
- `muse_phone_inbox` (experimental) drains messages that the paired phone sent to the host through the same encrypted relay (reverse channel). Incoming messages also wake the host automatically.

The host (for example OpenClaw) remains the orchestrator. Muse itself cannot initiate arbitrary messages or access unrelated phone data; only the paired phone endpoint can send user messages to the host, and every relay envelope is signed and encrypted end to end. The host decides whether to pass a reply to Soey or another agent.

## Requirements

- Node.js 20+
- OpenClaw 2026.11.5+ for the native plugin
- A Meta Model API key with access to Muse Spark (only for `muse_spark_ask`)
- API access available for the account and region

Meta documents an OpenAI-compatible Chat Completions endpoint at `https://api.meta.ai/v1/chat/completions`, bearer-token authentication, and model ID `muse-spark-1.3`. Recheck current model access, terms, and pricing before live use.

## Build and tests

```sh
npm ci
npm test
```

Building does not require an API key and makes no Meta requests. The tests use generated test keys and mock relay I/O; they do not call Meta or an external relay. Cross-runtime checks use test-only private keys stored in `test/fixtures/oc-chat-envelope-v1.json`; regenerate with `npm run build && node scripts/generate-relay-vector.mjs`. After Android `testDebugUnitTest`, verify its generated envelope with `node scripts/check-android-envelope.mjs <android-project>/app/build/relay-envelope-from-android.json`.

## Phone-app relay path (experimental)

The native plugin's `muse_phone_ask` tool sends a bounded, signed and encrypted
request to the paired phone endpoint and waits for a correlated encrypted
reply. The relay sees only endpoint metadata and opaque ciphertext. The phone
must be paired, have Muse Bridge running, and have its user-enabled
Accessibility service available while Meta AI is in the foreground.

> **Complete installation guide:** the full end-to-end setup — relay server,
> this plugin, the Muse app, APK build, pairing, and the live test — is
> documented in [Muse_Bridge/INSTALL.md](https://github.com/svensons001/Muse_Bridge/blob/main/INSTALL.md).

Configure `plugins.entries.clawmuse-mcp.config.phoneBridge` with:

- `relayUrl`: an externally reachable HTTPS URL
- `relayToken`: an identity-scoped relay credential entered as a SecretRef
- `openclawPrivateKey`: the OpenClaw RSA private key entered as a SecretRef
- `phonePeerId` and `phonePublicKey`: the paired phone identity

Never put raw tokens or private keys in the repository or ordinary chat.
The relay's legacy global token is admin-only and must never be embedded in the
phone. Generate independent random endpoint tokens; the relay stores only
SHA-256 hashes keyed by endpoint ID.

The shared draft E2E contract is OC-CHAT-E2E-V1.md in the OC_CHAT_RELAY
repository. It defines RSA-3072 endpoint IDs, RSA-OAEP/SHA-256 + AES-256-GCM
payloads, and SHA256withRSA envelope signatures.

## Reverse channel (phone to host)

The paired Muse Bridge app can send a bounded user message to the host:

1. The app seals a `user_message` envelope (v1, `messageId`, `text`) for the
   host's endpoint public key and posts it to the relay.
2. The plugin's inbox listener long-polls the host's relay inbox, verifies the
   sender against the paired phone identity, deduplicates by `messageId`, and
   acks the envelope.
3. Each new message is queued for `muse_phone_inbox` and enqueues an OpenClaw
   system event (`openclaw system event --mode now`) so the agent wakes and can
   react without any chat input.

Envelopes from unexpected senders, tampered payloads, and expired envelopes are
rejected. The listener starts as soon as the phone bridge configuration is
resolved; no manual polling setup is required.

### Implementation status

- Plugin-side envelope cryptography, relay request/response routing, and the
  reverse inbox channel are implemented and covered by tests, including
  wrong-sender rejection and deduplication.
- The Android bridge has encrypted identity/config storage, manual pairing UI,
  bounded inbox polling, an at-most-once replay marker, and a fail-closed
  Accessibility submit/read workflow. Its primitives have cross-runtime test
  vectors shared with the plugin.
- A live encrypted phone → relay → host roundtrip (reverse channel) has been
  verified end to end on a paired Android device; the forward Muse roundtrip
  depends on the user-controlled Accessibility setup on the phone.

Before enabling the phone tool, provision distinct endpoint-scoped tokens and
public keys, then complete the user-controlled Accessibility setup. The
existing Muse Model API tool remains independent and retains its own SecretRef
key.

## Native OpenClaw plugin

The package registers `muse_spark_ask` as a native OpenClaw tool, plus the
experimental `muse_phone_ask`, `muse_phone_inbox`, and
`muse_phone_pairing_info` tools when a phone bridge is configured. Its
manifest declares `plugins.entries.clawmuse-mcp.config.apiKey` as a SecretRef
input; the resolved key is read only from the plugin runtime config and is
never logged or returned. Keep the plugin disabled until the key is entered
through OpenClaw's protected secret flow.

After building, install a local checkout without enabling it:

```sh
openclaw plugins install --link --no-enable /absolute/path/to/ClawMuse_MCP
```

Example configuration after the plugin is installed and the credential exists in OpenClaw's Secret Store:

```json5
plugins: {
  entries: {
    "clawmuse-mcp": {
      enabled: true,
      config: {
        apiKey: {
          source: "store",
          provider: "default",
          id: "META_MODEL_API_KEY",
        },
        // Optional; defaults to muse-spark-1.3.
        model: "muse-spark-1.3",
      },
    },
  },
}
```

The example contains only a SecretRef, not the credential itself. Enabling the plugin alone does not call Meta; a tool invocation does.

## Standalone stdio MCP server

```sh
MODEL_API_KEY='your-key' npm start
```

For this legacy stdio mode, the key is read from the process environment. Do not put it in this repository, MCP arguments, chat, or logs. Direct `mcp.servers.*.env` configuration is separate from the native plugin's SecretRef contract.

## MCP tool

`muse_spark_ask`

- `message` (required): request, up to 20,000 characters
- `context` (optional): one-call context, up to 12,000 characters
- Returns the model's text response
- Retains no conversation state and exposes no arbitrary URL, tool execution, or outbound messaging

The server limits each reply to 8,192 output tokens (Muse Spark is a reasoning model; reasoning tokens share this budget) and each request to 90 seconds. Calls may incur Meta API charges. Avoid forwarding private or sensitive conversation content unless it is appropriate for Meta's API under the selected account mode and terms.

## OpenClaw MCP registration

Register the built command as an MCP server in OpenClaw's MCP-capable configuration, with the environment variable supplied by the secret-management mechanism supported by that runtime. Example command shape:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/ClawMuse_MCP/dist/index.js"],
  "env": {
    "MODEL_API_KEY": "${MODEL_API_KEY}"
  }
}
```

The exact configuration location depends on the OpenClaw MCP host/version; verify its schema before installation. Do not copy the example key placeholder into a committed config.

Maintainers can inspect the repository's [Actions tab](https://github.com/svensons001/ClawMuse_MCP/actions) for Copilot dispatch workflow run status.

## License

Dual-licensed — choose either:

- [PolyForm Noncommercial License 1.0.0](LICENSE) — free for noncommercial use; commercial use requires separate permission from the copyright holder.
- [MIT License](LICENSE-MIT) — permissive alternative.

Copyright (c) 2026 Sven Hotzkow. Dependencies retain their own licenses.
## Sources

- [Meta Model API protocols](https://dev.meta.ai/docs/protocols)
- [Meta Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions)
- [Meta authentication](https://dev.meta.ai/docs/authentication)

## Licensing

Noncommercial use is permitted under the [PolyForm Noncommercial License 1.0.0](LICENSE). Commercial use requires a separate written license from Sven Hotzkow. See [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md) for how to request one; commercial use is not authorized until approval is confirmed in writing.
