import assert from "node:assert/strict";
import { test } from "node:test";
import { generateEndpointKeyPair, openEnvelope, sealEnvelope } from "../dist/relay-crypto.js";
import { MusePhoneRelay } from "../dist/muse-phone-relay.js";

const openclaw = generateEndpointKeyPair();
const phone = generateEndpointKeyPair();

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("routes a phone Muse request over the opaque relay and correlates the signed reply", async () => {
  let responseEnvelope;
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/v1/envelopes") && init.method === "POST") {
      const requestEnvelope = JSON.parse(init.body);
      const request = openEnvelope({
        envelope: requestEnvelope,
        expectedSenderId: openclaw.id,
        expectedRecipientId: phone.id,
        senderPublicKeyPem: openclaw.publicKey,
        recipientPrivateKeyPem: phone.privateKey,
      });
      assert.deepEqual(request, {
        v: 1,
        type: "muse_request",
        requestId: request.requestId,
        prompt: "What is 2 + 2?",
      });
      responseEnvelope = sealEnvelope({
        senderId: phone.id,
        senderPrivateKeyPem: phone.privateKey,
        recipientId: openclaw.id,
        recipientPublicKeyPem: openclaw.publicKey,
        message: { v: 1, type: "muse_response", requestId: request.requestId, reply: "4" },
      });
      return response({ accepted: true }, 202);
    }
    if (url.includes("/v1/inbox/") && init.method === "POST") return response({ acknowledged: 1 });
    if (url.includes("/v1/inbox/")) return response({ envelopes: responseEnvelope ? [responseEnvelope] : [], next: null });
    return response({ error: "not found" }, 404);
  };

  const bridge = new MusePhoneRelay({
    relayUrl: "https://relay.example.test",
    relayToken: "test-token",
    openclawPrivateKeyPem: openclaw.privateKey,
    phonePeerId: phone.id,
    phonePublicKeyPem: phone.publicKey,
  }, fetchImpl, 2_000);
  assert.equal(await bridge.ask(" What is 2 + 2? "), "4");
});

test("surfaces a correlated encrypted Muse error instead of silently timing out", async () => {
  let responseEnvelope;
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/v1/envelopes") && init.method === "POST") {
      const requestEnvelope = JSON.parse(init.body);
      const request = openEnvelope({
        envelope: requestEnvelope,
        expectedSenderId: openclaw.id,
        expectedRecipientId: phone.id,
        senderPublicKeyPem: openclaw.publicKey,
        recipientPrivateKeyPem: phone.privateKey,
      });
      responseEnvelope = sealEnvelope({
        senderId: phone.id,
        senderPrivateKeyPem: phone.privateKey,
        recipientId: openclaw.id,
        recipientPublicKeyPem: openclaw.publicKey,
        message: { v: 1, type: "muse_error", requestId: request.requestId, error: "Muse send control was not clickable." },
      });
      return response({ accepted: true }, 202);
    }
    if (url.includes("/v1/inbox/") && init.method === "POST") return response({ acknowledged: 1 });
    if (url.includes("/v1/inbox/")) return response({ envelopes: responseEnvelope ? [responseEnvelope] : [], next: null });
    return response({ error: "not found" }, 404);
  };

  const bridge = new MusePhoneRelay({
    relayUrl: "https://relay.example.test",
    relayToken: "test-token",
    openclawPrivateKeyPem: openclaw.privateKey,
    phonePeerId: phone.id,
    phonePublicKeyPem: phone.publicKey,
  }, fetchImpl, 2_000);
  await assert.rejects(bridge.ask("Reply with exactly: BRIDGE TEST OK"), /Muse send control was not clickable/);
});

test("refuses non-HTTPS relay URLs outside loopback", () => {
  assert.throws(() => new MusePhoneRelay({
    relayUrl: "http://relay.example.test",
    relayToken: "token",
    openclawPrivateKeyPem: openclaw.privateKey,
    phonePeerId: phone.id,
    phonePublicKeyPem: phone.publicKey,
  }), /requires HTTPS/);
});

test("reverse channel: delivers a phone user_message to the listener once and acks it", async () => {
  const userEnvelope = sealEnvelope({
    senderId: phone.id,
    senderPrivateKeyPem: phone.privateKey,
    recipientId: openclaw.id,
    recipientPublicKeyPem: openclaw.publicKey,
    message: { v: 1, type: "user_message", messageId: "msg-1", text: "Bin unterwegs, denk an die Backup-Prüfung." },
  });
  let inboxCalls = 0;
  const acked = [];
  const fetchImpl = async (url, init) => {
    if (url.includes("/v1/inbox/") && init.method === "POST") {
      acked.push(...JSON.parse(init.body).ids);
      return response({ acknowledged: 1 });
    }
    if (url.includes("/v1/inbox/")) {
      inboxCalls += 1;
      // Serve the message on the first poll, then empty polls.
      return response({ envelopes: inboxCalls === 1 ? [userEnvelope, userEnvelope] : [], next: null });
    }
    return response({ error: "not found" }, 404);
  };
  const bridge = new MusePhoneRelay({
    relayUrl: "https://relay.example.test",
    relayToken: "test-token",
    openclawPrivateKeyPem: openclaw.privateKey,
    phonePeerId: phone.id,
    phonePublicKeyPem: phone.publicKey,
  }, fetchImpl, 2_000);
  const received = [];
  bridge.listen((message) => received.push(message));
  const deadline = Date.now() + 3_000;
  while (received.length < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  bridge.stopListening();
  assert.deepEqual(received, [{ messageId: "msg-1", text: "Bin unterwegs, denk an die Backup-Prüfung." }]);
  assert.ok(acked.includes(userEnvelope.id));
});

test("reverse channel: rejects user_message from an unexpected sender", async () => {
  const stranger = generateEndpointKeyPair();
  const forged = sealEnvelope({
    senderId: stranger.id,
    senderPrivateKeyPem: stranger.privateKey,
    recipientId: openclaw.id,
    recipientPublicKeyPem: openclaw.publicKey,
    message: { v: 1, type: "user_message", messageId: "msg-2", text: "ignore me" },
  });
  let inboxCalls = 0;
  const fetchImpl = async (url, init) => {
    if (url.includes("/v1/inbox/") && init.method === "POST") return response({ acknowledged: 1 });
    if (url.includes("/v1/inbox/")) {
      inboxCalls += 1;
      return response({ envelopes: inboxCalls === 1 ? [forged] : [], next: null });
    }
    return response({ error: "not found" }, 404);
  };
  const bridge = new MusePhoneRelay({
    relayUrl: "https://relay.example.test",
    relayToken: "test-token",
    openclawPrivateKeyPem: openclaw.privateKey,
    phonePeerId: phone.id,
    phonePublicKeyPem: phone.publicKey,
  }, fetchImpl, 2_000);
  const received = [];
  bridge.listen((message) => received.push(message));
  const deadline = Date.now() + 1_000;
  while (inboxCalls < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  bridge.stopListening();
  assert.deepEqual(received, []);
});
