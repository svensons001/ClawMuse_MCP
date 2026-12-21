import { randomUUID } from "node:crypto";
import { endpointId, openEnvelope, RelayEnvelope, sealEnvelope } from "./relay-crypto.js";

export type MusePhoneRelayConfig = {
  relayUrl: string;
  relayToken: string;
  openclawPrivateKeyPem: string;
  phonePeerId: string;
  phonePublicKeyPem: string;
};

export type PhoneUserMessage = { messageId: string; text: string };
type UserMessageListener = (message: PhoneUserMessage) => void;

type Pending = {
  resolve: (reply: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
};

const REQUEST_TTL_MS = 150_000;
const LONG_POLL_MS = 20_000;
const MAX_PROMPT_CHARS = 8_000;
const MAX_REPLY_CHARS = 24_000;
const MAX_USER_MESSAGE_CHARS = 8_000;
const SEEN_USER_MESSAGE_CAP = 512;

export class MusePhoneRelay {
  private readonly baseUrl: string;
  private readonly openclawPeerId: string;
  private readonly pending = new Map<string, Pending>();
  private pollPromise?: Promise<void>;
  private userMessageListener?: UserMessageListener;
  private readonly seenUserMessages = new Set<string>();
  private pollErrorLogged = false;

  constructor(
    private readonly config: MusePhoneRelayConfig,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly requestTimeoutMs = REQUEST_TTL_MS,
  ) {
    const url = new URL(config.relayUrl);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname))) {
      throw new Error("phone relay requires HTTPS except for loopback development");
    }
    if (!config.relayToken.trim()) throw new Error("phone relay token is not configured");
    this.baseUrl = url.toString().replace(/\/$/, "");
    this.openclawPeerId = endpointId(config.openclawPrivateKeyPem);
    if (this.openclawPeerId === config.phonePeerId) throw new Error("phone and OpenClaw peer IDs must differ");
    if (endpointId(config.phonePublicKeyPem) !== config.phonePeerId) throw new Error("phone public key ID mismatch");
  }

  async ask(prompt: string, signal?: AbortSignal): Promise<string> {
    const normalized = prompt.trim();
    if (!normalized || normalized.length > MAX_PROMPT_CHARS) throw new Error("phone prompt is empty or too large");
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");

    const requestId = randomUUID().toLowerCase();
    const envelope = sealEnvelope({
      senderId: this.openclawPeerId,
      senderPrivateKeyPem: this.config.openclawPrivateKeyPem,
      recipientId: this.config.phonePeerId,
      recipientPublicKeyPem: this.config.phonePublicKeyPem,
      message: { v: 1, type: "muse_request", requestId, prompt: normalized },
      ttlMs: this.requestTimeoutMs,
    });

    const response = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.rejectPending(requestId, new Error("Muse phone request timed out.")), this.requestTimeoutMs);
      const pending: Pending = { resolve, reject, timer, signal };
      if (signal) {
        pending.onAbort = () => this.rejectPending(
          requestId,
          signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
        );
        signal.addEventListener("abort", pending.onAbort, { once: true });
      }
      this.pending.set(requestId, pending);
    });

    try {
      await this.request("/v1/envelopes", { method: "POST", body: JSON.stringify(envelope) });
      this.startPoller();
    } catch (error) {
      this.rejectPending(requestId, error instanceof Error ? error : new Error("relay request failed"));
    }
    return response;
  }

  /**
   * Listen for unsolicited user_message envelopes from the paired phone
   * (reverse channel: phone -> OpenClaw). Runs until stopListening().
   */
  listen(onUserMessage: UserMessageListener) {
    this.userMessageListener = onUserMessage;
    this.startPoller();
  }

  stopListening() {
    this.userMessageListener = undefined;
  }

  private startPoller() {
    if (this.pollPromise) return;
    this.pollPromise = this.pollLoop().finally(() => {
      this.pollPromise = undefined;
      if (this.pending.size || this.userMessageListener) this.startPoller();
    });
  }

  private async pollLoop() {
    let delayMs = 250;
    while (this.pending.size || this.userMessageListener) {
      try {
        const query = new URLSearchParams({ limit: "50", waitMs: String(LONG_POLL_MS) });
        const result = await this.request("/v1/inbox/" + encodeURIComponent(this.openclawPeerId) + "?" + query);
        const envelopes = Array.isArray(result.envelopes) ? result.envelopes as RelayEnvelope[] : [];
        for (const envelope of envelopes) await this.handleEnvelope(envelope);
        delayMs = 250;
        this.pollErrorLogged = false;
        if (!envelopes.length) {
          // Yield to the event loop on empty polls; real relays long-poll,
          // but instant empty responses must not busy-spin.
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (error) {
        if (!this.pending.size && !this.userMessageListener) break;
        if (!this.pollErrorLogged) {
          this.pollErrorLogged = true;
          console.warn("[clawmuse-phone-relay] inbox poll error:", error instanceof Error ? error.message : error);
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(delayMs * 2, 5_000);
      }
    }
  }

  private async handleEnvelope(envelope: RelayEnvelope) {
    try {
      const message = openEnvelope({
        envelope,
        expectedSenderId: this.config.phonePeerId,
        expectedRecipientId: this.openclawPeerId,
        senderPublicKeyPem: this.config.phonePublicKeyPem,
        recipientPrivateKeyPem: this.config.openclawPrivateKeyPem,
      }) as { v?: unknown; type?: unknown; requestId?: unknown; reply?: unknown; error?: unknown; messageId?: unknown; text?: unknown };
      if (message.v !== 1) throw new Error("invalid_phone_response");
      if (message.type === "user_message") {
        if (
          typeof message.messageId !== "string" || message.messageId.length < 1 || message.messageId.length > 128 ||
          typeof message.text !== "string" || message.text.length < 1 || message.text.length > MAX_USER_MESSAGE_CHARS
        ) throw new Error("invalid_phone_response");
        if (!this.seenUserMessages.has(message.messageId)) {
          this.seenUserMessages.add(message.messageId);
          if (this.seenUserMessages.size > SEEN_USER_MESSAGE_CAP) {
            const oldest = this.seenUserMessages.values().next().value;
            if (oldest !== undefined) this.seenUserMessages.delete(oldest);
          }
          this.userMessageListener?.({ messageId: message.messageId, text: message.text });
        }
      } else {
        if (typeof message.requestId !== "string") throw new Error("invalid_phone_response");
        const pending = this.pending.get(message.requestId);
        if (message.type === "muse_response" && typeof message.reply === "string" && message.reply.length <= MAX_REPLY_CHARS) {
          if (pending) this.resolvePending(message.requestId, message.reply);
        } else if (message.type === "muse_error" && typeof message.error === "string" && message.error.length > 0 && message.error.length <= 256) {
          if (pending) this.rejectPending(message.requestId, new Error(message.error));
        } else {
          throw new Error("invalid_phone_response");
        }
      }
    } catch {
      // Invalid or stale messages are never surfaced to OpenClaw.
    }
    if (envelope?.id) {
      await this.request("/v1/inbox/" + encodeURIComponent(this.openclawPeerId) + "/ack", {
        method: "POST",
        body: JSON.stringify({ ids: [envelope.id] }),
      }).catch(() => undefined);
    }
  }

  private resolvePending(id: string, reply: string) {
    const pending = this.takePending(id);
    pending?.resolve(reply);
  }

  private rejectPending(id: string, error: Error) {
    const pending = this.takePending(id);
    pending?.reject(error);
  }

  private takePending(id: string): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener("abort", pending.onAbort);
    return pending;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(this.baseUrl + path, {
      ...init,
      headers: {
        authorization: "Bearer " + this.config.relayToken,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new Error("relay_" + response.status + ":" + String(body.error ?? "request_failed"));
    return body;
  }
}
