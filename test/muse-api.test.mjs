import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { askMuseSpark } from "../dist/muse-api.js";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
});

function deferredFetch() {
  let requestSignal;
  globalThis.fetch = (_url, options) => {
    requestSignal = options.signal;
    return new Promise((_resolve, reject) => {
      if (requestSignal.aborted) {
        reject(requestSignal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      requestSignal.addEventListener("abort", () => {
        reject(requestSignal.reason ?? new DOMException("Aborted", "AbortError"));
      }, { once: true });
    });
  };
  return () => requestSignal;
}

function captureTimeout() {
  let callback;
  globalThis.setTimeout = (fn) => {
    callback = fn;
    return 1;
  };
  globalThis.clearTimeout = () => {};
  return () => callback();
}

const request = (signal) => askMuseSpark({
  apiKey: "test-key",
  message: "hello",
  model: "muse-spark-test",
  signal,
});

test("caller cancellation aborts the outgoing request", async () => {
  const caller = new AbortController();
  const getRequestSignal = deferredFetch();
  const pending = request(caller.signal);

  caller.abort(new DOMException("Cancelled by caller", "AbortError"));

  await assert.rejects(pending, /Cancelled by caller/);
  assert.equal(getRequestSignal().aborted, true);
});

test("request timeout is reported as timeout, not caller cancellation", async () => {
  const getRequestSignal = deferredFetch();
  const fireTimeout = captureTimeout();
  const pending = request(new AbortController().signal);

  fireTimeout();

  await assert.rejects(pending, /Muse Spark request timed out/);
  assert.equal(getRequestSignal().aborted, true);
});

test("the first abort source wins when caller cancellation races timeout", async () => {
  const caller = new AbortController();
  deferredFetch();
  const fireTimeout = captureTimeout();
  const pending = request(caller.signal);

  caller.abort(new DOMException("Cancelled by caller", "AbortError"));
  fireTimeout();

  await assert.rejects(pending, /Cancelled by caller/);
});

test("the first abort source wins when timeout races caller cancellation", async () => {
  const caller = new AbortController();
  deferredFetch();
  const fireTimeout = captureTimeout();
  const pending = request(caller.signal);

  fireTimeout();
  caller.abort(new DOMException("Cancelled by caller", "AbortError"));

  await assert.rejects(pending, /Muse Spark request timed out/);
});
