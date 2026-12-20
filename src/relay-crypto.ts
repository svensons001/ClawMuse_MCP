import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  randomUUID,
  sign,
  verify,
} from "node:crypto";

export type RelayEnvelope = {
  version: 1;
  id: string;
  sender: string;
  recipient: string;
  createdAt: number;
  expiresAt: number;
  payload: string;
  signature: string;
};

const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PLAINTEXT_BYTES = 32 * 1024;
const B64URL = /^[A-Za-z0-9_-]+$/;
const PEER_ID = /^[a-f0-9]{24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function b64url(value: Buffer): string {
  return value.toString("base64url");
}

function decodeB64url(value: string): Buffer {
  if (!B64URL.test(value)) throw new Error("invalid_base64url");
  const decoded = Buffer.from(value, "base64url");
  if (b64url(decoded) !== value) throw new Error("non_canonical_base64url");
  return decoded;
}

export function endpointId(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails?.modulusLength !== 3072) {
    throw new Error("endpoint_key_must_be_rsa_3072");
  }
  const der = key.export({ format: "der", type: "spki" });
  return createHash("sha256").update(der).digest("hex").slice(0, 24);
}

export function generateEndpointKeyPair(): { publicKey: string; privateKey: string; id: string } {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { ...pair, id: endpointId(pair.publicKey) };
}

export function canonicalEnvelope(envelope: Omit<RelayEnvelope, "signature">, now = Date.now()): Buffer {
  if (envelope.version !== 1) throw new Error("unsupported_envelope_version");
  if (!UUID.test(envelope.id)) throw new Error("invalid_message_id");
  if (!PEER_ID.test(envelope.sender) || !PEER_ID.test(envelope.recipient)) {
    throw new Error("invalid_endpoint_id");
  }
  if (![envelope.createdAt, envelope.expiresAt].every(Number.isSafeInteger)) {
    throw new Error("invalid_timestamp");
  }
  if (envelope.createdAt > now + 5 * 60 * 1000 ||
      envelope.expiresAt <= envelope.createdAt ||
      envelope.expiresAt - envelope.createdAt > MAX_TTL_MS ||
      envelope.expiresAt <= now) {
    throw new Error("invalid_expiry");
  }
  decodeB64url(envelope.payload);
  const text = [
    "OC-CHAT-ENVELOPE/1",
    `version=${envelope.version}`,
    `id=${envelope.id}`,
    `sender=${envelope.sender}`,
    `recipient=${envelope.recipient}`,
    `createdAt=${envelope.createdAt}`,
    `expiresAt=${envelope.expiresAt}`,
    `payload=${envelope.payload}`,
  ].join("\n");
  return Buffer.from(text, "utf8");
}

export function sealEnvelope(input: {
  senderId: string;
  senderPrivateKeyPem: string;
  recipientId: string;
  recipientPublicKeyPem: string;
  message: unknown;
  ttlMs?: number;
  now?: number;
}): RelayEnvelope {
  const now = input.now ?? Date.now();
  if (endpointId(input.senderPrivateKeyPem) !== input.senderId) throw new Error("sender_key_id_mismatch");
  if (endpointId(input.recipientPublicKeyPem) !== input.recipientId) throw new Error("recipient_key_id_mismatch");
  const expiresAt = now + (input.ttlMs ?? 2 * 60 * 1000);
  const plaintext = Buffer.from(JSON.stringify(input.message), "utf8");
  if (plaintext.length === 0 || plaintext.length > MAX_PLAINTEXT_BYTES) throw new Error("plaintext_too_large");
  const aesKey = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const wrappedKey = publicEncrypt({
    key: createPublicKey(input.recipientPublicKeyPem),
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256",
  }, aesKey);
  const payloadObject = {
    v: 1,
    alg: "RSA-OAEP-256+A256GCM",
    ek: b64url(wrappedKey),
    iv: b64url(nonce),
    ct: b64url(ciphertext),
  };
  const payload = b64url(Buffer.from(JSON.stringify(payloadObject), "utf8"));
  const unsigned = {
    version: 1 as const,
    id: randomUUID().toLowerCase(),
    sender: input.senderId,
    recipient: input.recipientId,
    createdAt: now,
    expiresAt,
    payload,
  };
  const signature = sign("sha256", canonicalEnvelope(unsigned, now), createPrivateKey(input.senderPrivateKeyPem));
  return { ...unsigned, signature: b64url(signature) };
}

export function openEnvelope(input: {
  envelope: RelayEnvelope;
  expectedSenderId: string;
  expectedRecipientId: string;
  senderPublicKeyPem: string;
  recipientPrivateKeyPem: string;
  now?: number;
}): unknown {
  const { envelope } = input;
  if (endpointId(input.senderPublicKeyPem) !== input.expectedSenderId) throw new Error("sender_key_id_mismatch");
  if (endpointId(createPublicKey(createPrivateKey(input.recipientPrivateKeyPem)).export({ type: "spki", format: "pem" }).toString()) !== input.expectedRecipientId) {
    throw new Error("recipient_key_id_mismatch");
  }
  const unsigned = {
    version: envelope.version,
    id: envelope.id,
    sender: envelope.sender,
    recipient: envelope.recipient,
    createdAt: envelope.createdAt,
    expiresAt: envelope.expiresAt,
    payload: envelope.payload,
  };
  if (envelope.sender !== input.expectedSenderId || envelope.recipient !== input.expectedRecipientId) {
    throw new Error("unexpected_endpoint");
  }
  const now = input.now ?? Date.now();
  if (envelope.expiresAt <= now || envelope.createdAt > now + 5 * 60 * 1000) throw new Error("expired_envelope");
  const signature = decodeB64url(envelope.signature);
  if (!verify("sha256", canonicalEnvelope(unsigned, now), createPublicKey(input.senderPublicKeyPem), signature)) {
    throw new Error("invalid_signature");
  }
  const outer = JSON.parse(decodeB64url(envelope.payload).toString("utf8")) as {
    v?: unknown; alg?: unknown; ek?: unknown; iv?: unknown; ct?: unknown;
  };
  if (outer.v !== 1 || outer.alg !== "RSA-OAEP-256+A256GCM" ||
      typeof outer.ek !== "string" || typeof outer.iv !== "string" || typeof outer.ct !== "string") {
    throw new Error("invalid_ciphertext_envelope");
  }
  const key = privateDecrypt({
    key: createPrivateKey(input.recipientPrivateKeyPem),
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256",
  }, decodeB64url(outer.ek));
  const nonce = decodeB64url(outer.iv);
  const combined = decodeB64url(outer.ct);
  if (key.length !== 32 || nonce.length !== 12 || combined.length < 16 || combined.length > MAX_PLAINTEXT_BYTES + 16) {
    throw new Error("invalid_ciphertext_size");
  }
  const ciphertext = combined.subarray(0, -16);
  const tag = combined.subarray(-16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new Error("plaintext_too_large");
  return JSON.parse(plaintext.toString("utf8")) as unknown;
}
