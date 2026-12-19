# ClawMuse_MCP

ClawMuse exposes Meta Muse Spark as a bounded request/response tool. The package includes a native OpenClaw plugin and a standalone stdio MCP server.

It does **not** connect to the Muse mobile app, import its conversation history, or let Muse initiate messages. The host (for example OpenClaw) remains the orchestrator and decides whether to pass a reply to Soey or another agent.

## Requirements

- Node.js 20+
- A Meta Model API key with access to Muse Spark
- API access available for the account and region

Meta documents an OpenAI-compatible Chat Completions endpoint at `https://api.meta.ai/v1/chat/completions`, bearer-token authentication, and model ID `muse-spark-1.3`. Recheck current model access, terms, and pricing before live use.

## Build

```sh
npm ci
npm run build
```

Building does not require an API key and makes no Meta requests.

## Native OpenClaw plugin

The package registers `muse_spark_ask` as a native OpenClaw tool. Its manifest declares `plugins.entries.clawmuse-mcp.config.apiKey` as a SecretRef input; the resolved key is read only from the plugin runtime config and is never logged or returned. Keep the plugin disabled until the key is entered through OpenClaw's protected secret flow.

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

The server limits each reply to 1,024 output tokens and each request to 90 seconds. Calls may incur Meta API charges. Avoid forwarding private or sensitive conversation content unless it is appropriate for Meta's API under the selected account mode and terms.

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

## License

This project is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). Earlier versions remain subject to the licenses under which they were offered; this change does not revoke rights already granted.

## Sources

- [Meta Model API protocols](https://dev.meta.ai/docs/protocols)
- [Meta Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions)
- [Meta authentication](https://dev.meta.ai/docs/authentication)

## Licensing

Noncommercial use is permitted under the [PolyForm Noncommercial License 1.0.0](LICENSE). Commercial use requires a separate written license from Sven Hotzkow. See [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md) for how to request one; commercial use is not authorized until approval is confirmed in writing.
