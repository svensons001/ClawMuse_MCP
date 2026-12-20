import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openEnvelope } from '../dist/relay-crypto.js';

const inputPath = process.argv[2];
if (!inputPath) throw new Error('usage: node scripts/check-android-envelope.mjs <android-build/relay-envelope-from-android.json>');
const artifact = JSON.parse(await readFile(inputPath, 'utf8'));
const vector = JSON.parse(await readFile(new URL('../test/fixtures/oc-chat-envelope-v1.json', import.meta.url), 'utf8'));
const message = openEnvelope({
  envelope: artifact.envelope,
  expectedSenderId: vector.sender.id,
  expectedRecipientId: vector.recipient.id,
  senderPublicKeyPem: artifact.senderPublicKey,
  recipientPrivateKeyPem: artifact.recipientPrivateKey,
});
assert.equal(JSON.stringify(message), JSON.stringify(JSON.parse(artifact.expectedBody)));
console.log('Android → Node envelope verified: signature, recipient, OAEP-SHA256, AES-256-GCM and body.');
