import { writeFile } from 'node:fs/promises';
import { generateEndpointKeyPair, sealEnvelope } from '../dist/relay-crypto.js';
const sender = generateEndpointKeyPair();
const recipient = generateEndpointKeyPair();
const message = { v: 1, type: 'muse_request', requestId: 'interop-vector-1', prompt: 'Return exactly: cross-runtime works' };
const envelope = sealEnvelope({ senderId: sender.id, senderPrivateKeyPem: sender.privateKey, recipientId: recipient.id, recipientPublicKeyPem: recipient.publicKey, message, now: 1800000000000, ttlMs: 120000 });
await writeFile('test/fixtures/oc-chat-envelope-v1.json', JSON.stringify({ note: 'TEST KEYS ONLY; never use these keys outside protocol tests.', sender, recipient, message, envelope }, null, 2) + '\n');
