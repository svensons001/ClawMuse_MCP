import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { askMuseSpark } from "./muse-api.js";

const MAX_MESSAGE_CHARS = 20_000;
const MAX_CONTEXT_CHARS = 12_000;

export default defineToolPlugin({
  id: "clawmuse-mcp",
  name: "ClawMuse MCP",
  description: "Expose Meta Muse Spark as a native OpenClaw tool.",
  configSchema: Type.Object({
    apiKey: Type.Optional(
      Type.Object({
        source: Type.Union([
          Type.Literal("env"),
          Type.Literal("file"),
          Type.Literal("exec"),
          Type.Literal("store"),
        ]),
        provider: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" }),
        id: Type.String({ minLength: 1, maxLength: 256 }),
      }, { additionalProperties: false }),
    ),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  }, { additionalProperties: false }),
  tools: (tool) => [
    tool({
      name: "muse_spark_ask",
      label: "Ask Muse Spark",
      description:
        "Send one bounded request to Meta Muse Spark and return its text reply. " +
        "This is request/response only: it does not retain conversation state, " +
        "read the Muse mobile app, or execute actions. Include only context that " +
        "is necessary and appropriate to send to Meta.",
      parameters: Type.Object({
        message: Type.String({ minLength: 1, maxLength: MAX_MESSAGE_CHARS }),
        context: Type.Optional(Type.String({ maxLength: MAX_CONTEXT_CHARS })),
      }),
      outputSchema: Type.Object(
        { reply: Type.String() },
        { additionalProperties: false },
      ),
      execute: async ({ message, context }, config, { signal }) => {
        const normalizedMessage = message.trim();
        if (!normalizedMessage) {
          throw new Error('message must not be empty.');
        }
        const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
        if (!apiKey) {
          throw new Error(
            "Muse Spark API key is not configured. Set plugins.entries.clawmuse-mcp.config.apiKey using a SecretRef.",
          );
        }
        const model = typeof config.model === "string" && config.model.trim()
          ? config.model.trim()
          : "muse-spark-1.3";
        const reply = await askMuseSpark({
          apiKey,
          message: normalizedMessage,
          context,
          model,
          signal,
        });
        return { reply };
      },
    }),
  ],
});
