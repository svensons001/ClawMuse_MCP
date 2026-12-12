# ClawMuse_MCP

A small stdio MCP server that lets an MCP-capable host ask Meta Muse Spark one request at a time.

It does **not** connect to the Muse mobile app, import its conversation history, or let Muse initiate messages. The host (for example OpenClaw) remains the orchestrator and decides whether to pass a reply to Soey or another agent.

## Requirements

- Node.js 20+
- A Meta Model API key with access to Muse Spark
- API access available for the account and region

Meta documents an OpenAI-compatible Chat Completions endpoint at `https://api.meta.ai/v1/chat/completions`, bearer-token authentication, and model ID `muse-spark-1.3`. Recheck current model access, terms, and pricing before live use.

## Local setup

```sh
npm install
npm run build
MODEL_API_KEY='your-key' npm start
```

The key is read only from the process environment. Do not put it in this repository, MCP arguments, chat, or logs.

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

This project is licensed under the [MIT License](LICENSE). Earlier versions remain subject to the licenses under which they were offered; this change does not revoke rights already granted.

## Sources

- [Meta Model API protocols](https://dev.meta.ai/docs/protocols)
- [Meta Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions)
- [Meta authentication](https://dev.meta.ai/docs/authentication)
