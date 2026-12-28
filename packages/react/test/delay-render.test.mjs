import test from "node:test";
import assert from "node:assert/strict";
import { prepareReactComposition } from "../dist/index.js";

const component = () => null;

function composition(prepare) {
  return {
    id: `delay.test.${Math.random().toString(16).slice(2)}`,
    component,
    defaultProps: { title: "Local" },
    metadata: { width: 320, height: 180, fps: 30, durationFrames: 30 },
    prepare
  };
}

const later = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  return {
    promise: new Promise((next) => { resolve = next; }),
    resolve
  };
}

test("preparation waits for independently released callback delay handles", async () => {
  let context;
  let first;
  let second;
  const pending = prepareReactComposition(composition((next) => {
    context = next;
    first = next.delayRender("poster");
    second = next.delayRender("font-cache");
  }));
  await later();
  let settled = false;
  void pending.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);

  context.continueRender(first);
  assert.throws(() => context.continueRender(first), /already released/);
  await later();
  assert.equal(settled, false, "one callback must not release another hold");
  context.continueRender(second);
  assert.equal((await pending).metadata.fps, 30);
  assert.throws(() => context.continueRender(second), /stale/);
});

test("delay handles cannot cross concurrent preparations", async () => {
  let leftContext;
  let leftHandle;
  let rightContext;
  let rightHandle;
  const left = prepareReactComposition(composition((context) => {
    leftContext = context;
    leftHandle = context.delayRender("left asset");
  }));
  const right = prepareReactComposition(composition((context) => {
    rightContext = context;
    rightHandle = context.delayRender("right asset");
  }));
  await later();
  assert.throws(() => rightContext.continueRender(leftHandle), /different preparation/);
  assert.throws(() => leftContext.continueRender({ label: "forged" }), /different preparation/);
  leftContext.continueRender(leftHandle);
  rightContext.continueRender(rightHandle);
  await Promise.all([left, right]);
});

test("timed-out and aborted holds include labels and become stale", async () => {
  let timedOutContext;
  let timedOutHandle;
  const timedOut = prepareReactComposition(composition((context) => {
    timedOutContext = context;
    timedOutHandle = context.delayRender("thumbnail decode");
  }), {}, { timeoutMs: 15 });
  await assert.rejects(timedOut, /Pending delayRender handles: thumbnail decode/);
  assert.throws(() => timedOutContext.continueRender(timedOutHandle), /stale/);

  const aborter = new AbortController();
  let abortedContext;
  let abortedHandle;
  const aborted = prepareReactComposition(composition((context) => {
    abortedContext = context;
    abortedHandle = context.delayRender("local video");
  }), {}, { signal: aborter.signal, timeoutMs: 1_000 });
  await later();
  aborter.abort(new Error("caller cancelled"));
  await assert.rejects(aborted, /caller cancelled/);
  assert.throws(() => abortedContext.continueRender(abortedHandle), /stale/);
});

test("callback cancellation rejects immediately, aborts its signal, and closes holds", async () => {
  let context;
  let handle;
  let preparationSignal;
  const pending = prepareReactComposition(composition((next) => {
    context = next;
    preparationSignal = next.signal;
    handle = next.delayRender("decode callback");
  }), {}, { timeoutMs: 1_000 });
  await later();
  const cause = new Error("local decode failed");
  context.cancelRender(cause);
  await assert.rejects(pending, (error) => error === cause);
  assert.equal(preparationSignal.aborted, true);
  assert.equal(preparationSignal.reason, cause);
  assert.throws(() => context.continueRender(handle), /stale/);
  assert.throws(() => context.cancelRender(new Error("again")), /no longer active/);
});

test("callback cancellation rejects while prepare is still awaiting", async () => {
  const gate = deferred();
  let context;
  let handle;
  let preparationSignal;
  const pending = prepareReactComposition(composition(async (next) => {
    context = next;
    preparationSignal = next.signal;
    handle = next.delayRender("awaiting prepare");
    await gate.promise;
  }), {}, { timeoutMs: 1_000 });
  await later();
  const cause = new Error("callback failed before prepare returned");
  context.cancelRender(cause);
  await assert.rejects(pending, (error) => error === cause);
  assert.equal(preparationSignal.aborted, true);
  assert.throws(() => context.continueRender(handle), /stale/);
  gate.resolve();
});

test("failed preparation closes callback handles without hiding the original error", async () => {
  let context;
  let handle;
  const pending = prepareReactComposition(composition((next) => {
    context = next;
    handle = next.delayRender("will fail");
    throw new Error("asset manifest is invalid");
  }));
  await assert.rejects(pending, /asset manifest is invalid/);
  assert.equal(context.signal.aborted, true);
  assert.match(context.signal.reason.message, /asset manifest is invalid/);
  assert.throws(() => context.continueRender(handle), /stale/);
});


test("preparation rejects timers that would wrap to a nearly immediate timeout", async () => {
  await assert.rejects(prepareReactComposition(composition(() => {}), {}, {
    timeoutMs: 2147483648
  }), /2147483647/);
});
