import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { askMuseSpark } from "./muse-api.js";

const MODEL = process.env.MUSE_SPARK_MODEL?.trim() || "muse-spark-1.3";
const MAX_MESSAGE_CHARS = 20_000;
const MAX_CONTEXT_CHARS = 12_000;

const server = new McpServer({
  name: "clawmuse-mcp",
  version: "0.1.0",
});

server.registerTool(
  "muse_spark_ask",
  {
    title: "Ask Muse Spark",
    description:
      "Send one bounded request to Meta Muse Spark and return its text reply. " +
      "This is request/response only: it does not retain conversation state, " +
      "read the Muse mobile app, or execute actions. Include only context that " +
      "is necessary and appropriate to send to Meta.",
    inputSchema: {
      message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS)
        .describe("The question or prompt for Muse Spark."),
      context: z.string().max(MAX_CONTEXT_CHARS).optional()
        .describe("Optional context for this single request; it is not stored by this server."),
    },
  },
  async ({ message, context }, extra) => {
    const apiKey = process.env.MODEL_API_KEY?.trim();
    if (!apiKey) {
      return {
        isError: true,
        content: [{ type: "text", text: "MODEL_API_KEY is not configured for this MCP server." }],
      };
    }

    try {
      const reply = await askMuseSpark({
        apiKey,
        message,
        context,
        model: MODEL,
        signal: extra.signal,
      });
      return { content: [{ type: "text", text: reply }] };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown network error";
      return {
        isError: true,
        content: [{ type: "text", text: `Muse Spark request failed: ${reason}` }],
      };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
