import assert from "node:assert/strict";
import { test } from "node:test";
import {
  endpointId,
  generateEndpointKeyPair,
  openEnvelope,
  sealEnvelope,
} from "../dist/relay-crypto.js";

const openclaw = generateEndpointKeyPair();
const phone = generateEndpointKeyPair();

test("encrypts, signs, verifies, and decrypts one request/reply envelope", () => {
  const now = Date.now();
  const message = { v: 1, type: "muse_request", requestId: "12345678-1234-4234-8234-123456789abc", prompt: "test" };
  const envelope = sealEnvelope({
    senderId: openclaw.id,
    senderPrivateKeyPem: openclaw.privateKey,
    recipientId: phone.id,
    recipientPublicKeyPem: phone.publicKey,
    message,
    now,
  });
  assert.equal(envelope.sender, endpointId(openclaw.publicKey));
  assert.deepEqual(openEnvelope({
    envelope,
    expectedSenderId: openclaw.id,
    expectedRecipientId: phone.id,
    senderPublicKeyPem: openclaw.publicKey,
    recipientPrivateKeyPem: phone.privateKey,
    now,
  }), message);
});

test("opens the fixed cross-runtime Node-to-Android envelope vector", async () => {
  const { readFile } = await import("node:fs/promises");
  const vector = JSON.parse(await readFile(new URL("./fixtures/oc-chat-envelope-v1.json", import.meta.url), "utf8"));
  assert.deepEqual(openEnvelope({
    envelope: vector.envelope,
    expectedSenderId: vector.sender.id,
    expectedRecipientId: vector.recipient.id,
    senderPublicKeyPem: vector.sender.publicKey,
    recipientPrivateKeyPem: vector.recipient.privateKey,
    now: vector.envelope.createdAt + 5_000,
  }), vector.message);
});

test("rejects payload tampering and endpoint-key substitution", () => {
  const now = Date.now();
  const envelope = sealEnvelope({
    senderId: openclaw.id,
    senderPrivateKeyPem: openclaw.privateKey,
    recipientId: phone.id,
    recipientPublicKeyPem: phone.publicKey,
    message: { v: 1, type: "muse_request", requestId: "12345678-1234-4234-8234-123456789abc", prompt: "test" },
    now,
  });
  assert.throws(() => openEnvelope({
    envelope: { ...envelope, payload: `${envelope.payload.slice(0, -1)}A` },
    expectedSenderId: openclaw.id,
    expectedRecipientId: phone.id,
    senderPublicKeyPem: openclaw.publicKey,
    recipientPrivateKeyPem: phone.privateKey,
    now,
  }), /invalid_signature|non_canonical_base64url/);
  assert.throws(() => openEnvelope({
    envelope,
    expectedSenderId: phone.id,
    expectedRecipientId: phone.id,
    senderPublicKeyPem: openclaw.publicKey,
    recipientPrivateKeyPem: phone.privateKey,
    now,
  }), /sender_key_id_mismatch|unexpected_endpoint/);
});
