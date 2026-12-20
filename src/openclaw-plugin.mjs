import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { askMuseSpark } from "./muse-api.js";
import { createHash, createPublicKey } from "node:crypto";
import { execFile } from "node:child_process";
import { endpointId } from "./relay-crypto.js";
import { MusePhoneRelay } from "./muse-phone-relay.js";

const MAX_MESSAGE_CHARS = 20_000;
const MAX_CONTEXT_CHARS = 12_000;
const MAX_PHONE_PROMPT_CHARS = 8_000;
const secretRef = () => Type.Object({
  source: Type.Union([
    Type.Literal("env"),
    Type.Literal("file"),
    Type.Literal("exec"),
    Type.Literal("store"),
  ]),
  provider: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" }),
  id: Type.String({ minLength: 1, maxLength: 256 }),
}, { additionalProperties: false });

let cachedPhoneBridge;
let cachedPhoneBridgeKey;

const PHONE_INBOX_CAP = 50;
const phoneInbox = [];
let inboxServiceRegistered = false;

function wakeClowyForPhoneMessage(text) {
  const eventText = "[Muse Bridge] Neue Nachricht vom Handy (Sven): " + text;
  execFile(
    "openclaw",
    ["system", "event", "--mode", "now", "--text", eventText],
    { timeout: 30_000 },
    (error) => {
      if (error) console.warn("[clawmuse-phone-inbox] system event wake failed:", error.message);
    },
  );
}

function registerPhoneInboxService(api, config) {
  if (inboxServiceRegistered || !config.phoneBridge) return;
  let bridge;
  try {
    bridge = resolvePhoneBridge(config.phoneBridge);
  } catch (error) {
    api.logger?.warn?.("clawmuse-phone-inbox: bridge config rejected: " + String(error?.message ?? error));
    return;
  }
  inboxServiceRegistered = true;
  const handler = (message) => {
    phoneInbox.push({ ...message, receivedAt: new Date().toISOString() });
    if (phoneInbox.length > PHONE_INBOX_CAP) phoneInbox.shift();
    api.logger?.info?.("clawmuse-phone-inbox: received phone message " + message.messageId);
    wakeClowyForPhoneMessage(message.text);
  };
  // Start listening first so a late registerService failure cannot block reception.
  try {
    bridge.listen(handler);
    api.logger?.info?.("clawmuse-phone-inbox: listener started");
  } catch (error) {
    api.logger?.error?.("clawmuse-phone-inbox: listen failed: " + String(error?.message ?? error));
  }
  try {
    api.registerService({
      id: "clawmuse-phone-inbox",
      start: () => bridge.listen(handler),
      stop: () => bridge.stopListening(),
    });
  } catch (error) {
    api.logger?.warn?.("clawmuse-phone-inbox: registerService failed: " + String(error?.message ?? error));
  }
}

function resolvePhoneBridge(value) {
  if (!value || typeof value !== "object") throw new Error("Muse phone bridge is not configured.");
  const relayUrl = typeof value.relayUrl === "string" ? value.relayUrl.trim() : "";
  const relayToken = typeof value.relayToken === "string" ? value.relayToken.trim() : "";
  const openclawPrivateKeyPem = typeof value.openclawPrivateKey === "string" ? value.openclawPrivateKey : "";
  const phonePeerId = typeof value.phonePeerId === "string" ? value.phonePeerId.trim() : "";
  const phonePublicKeyPem = typeof value.phonePublicKey === "string" ? value.phonePublicKey : "";
  if (!relayUrl || !relayToken || !openclawPrivateKeyPem || !phonePeerId || !phonePublicKeyPem) {
    throw new Error("Muse phone bridge configuration is incomplete.");
  }
  const cacheKey = createHash("sha256").update([relayUrl, relayToken, openclawPrivateKeyPem, phonePeerId, phonePublicKeyPem].join("\0")).digest("hex");
  if (!cachedPhoneBridge || cacheKey !== cachedPhoneBridgeKey) {
    cachedPhoneBridge = new MusePhoneRelay({ relayUrl, relayToken, openclawPrivateKeyPem, phonePeerId, phonePublicKeyPem });
    cachedPhoneBridgeKey = cacheKey;
  }
  return cachedPhoneBridge;
}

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
    phoneBridge: Type.Optional(Type.Object({
      relayUrl: Type.String({ minLength: 1, maxLength: 2_048 }),
      relayToken: secretRef(),
      openclawPrivateKey: secretRef(),
      phonePeerId: Type.String({ pattern: "^[a-f0-9]{24}$" }),
      phonePublicKey: Type.String({ minLength: 1, maxLength: 16_384 }),
    }, { additionalProperties: false })),
  }, { additionalProperties: false }),
  tools: (tool) => [
    tool({
      name: "muse_phone_pairing_info",
      label: "Get Muse Bridge public pairing key",
      description:
        "Return the OpenClaw peer ID and PUBLIC key PEM needed for manual Muse Bridge pairing. " +
        "The public key is derived locally from the configured private key; this tool never returns the private key or relay token and makes no network request.",
      parameters: Type.Object({}),
      outputSchema: Type.Object({
        openclawPeerId: Type.String({ pattern: "^[a-f0-9]{24}$" }),
        openclawPublicKeyPem: Type.String({ minLength: 1, maxLength: 16_384 }),
      }, { additionalProperties: false }),
      execute: async (_args, config) => {
        const privateKeyPem = typeof config.phoneBridge?.openclawPrivateKey === "string"
          ? config.phoneBridge.openclawPrivateKey
          : "";
        if (!privateKeyPem) throw new Error("Muse phone bridge private key is not configured.");
        const publicKeyPem = createPublicKey(privateKeyPem).export({ type: "spki", format: "pem" }).toString();
        return { openclawPeerId: endpointId(publicKeyPem), openclawPublicKeyPem: publicKeyPem };
      },
    }),
    tool({
      name: "muse_phone_inbox",
      label: "Read Muse phone inbox",
      description:
        "Drain messages that the paired phone sent to Clowy through the encrypted Muse Bridge relay (reverse channel). " +
        "Incoming messages also wake the agent automatically; this tool returns and clears any queued messages.",
      parameters: Type.Object({}, { additionalProperties: false }),
      factory: ({ api, config }) => {
        registerPhoneInboxService(api, config);
        return {
          name: "muse_phone_inbox",
          label: "Read Muse phone inbox",
          description:
            "Drain messages that the paired phone sent to Clowy through the encrypted Muse Bridge relay (reverse channel).",
          parameters: Type.Object({}, { additionalProperties: false }),
          execute: async () => {
            const messages = phoneInbox.splice(0, phoneInbox.length);
            return {
              content: [{ type: "text", text: JSON.stringify({ messages }) }],
              details: { messages },
            };
          },
        };
      },
    }),
    tool({
      name: "muse_phone_ask",
      label: "Ask Muse on phone",
      description:
        "Send one bounded prompt to the Muse agent in the paired Meta AI phone app through the encrypted OC_CHAT relay and return its reply. " +
        "This is distinct from muse_spark_ask and does not call the Meta Model API. The phone must be paired and its Muse Bridge service available.",
      parameters: Type.Object({
        message: Type.String({ minLength: 1, maxLength: MAX_PHONE_PROMPT_CHARS }),
      }),
      outputSchema: Type.Object({ reply: Type.String() }, { additionalProperties: false }),
      execute: async ({ message }, config, { signal }) => {
        const normalizedMessage = message.trim();
        if (!normalizedMessage) throw new Error("message must not be empty.");
        return { reply: await resolvePhoneBridge(config.phoneBridge).ask(normalizedMessage, signal) };
      },
    }),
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
