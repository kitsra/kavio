import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KavioPlayer, createKavioPlayerLifecycle, createKavioPlayerPreparationKey } from "../dist/player.js";

const composition = {
  version: "0.1",
  composition: { width: 320, height: 180, fps: 30, durationFrames: 30 },
  assets: {},
  layers: [],
  exports: []
};

function controllerFixture() {
  const calls = [];
  let listener = null;
  let resolveLoad;
  const controller = {
    state: {
      loop: true, playbackRate: 1, muted: false, frame: 0, playing: false,
      safeZonesVisible: false, exportIndex: null, exportName: null,
      width: 0, height: 0, fps: 30, durationFrames: 0
    },
    loadComposition(document, options) {
      calls.push(["load", document, options]);
      return new Promise((resolve) => { resolveLoad = resolve; });
    },
    updateProps(props) {
      calls.push(["props", props]);
      return Promise.resolve();
    },
    setLoop(loop) { calls.push(["loop", loop]); },
    setMuted(muted) { calls.push(["muted", muted]); },
    setPlaybackRate(rate) { calls.push(["rate", rate]); },
    setVideoProxies(proxies) { calls.push(["proxies", proxies]); return Promise.resolve(); },
    seekAndWait(frame, timeoutMs) {
      calls.push(["seek", frame, timeoutMs]);
      return Promise.resolve({ frame, width: 320, height: 180, layers: [] });
    },
    play() { calls.push(["play"]); },
    pause() { calls.push(["pause"]); },
    subscribe(next) {
      listener = next;
      return () => { calls.push(["unsubscribe"]); listener = null; };
    },
    destroy() { calls.push(["destroy"]); }
  };
  return {
    calls,
    controller,
    resolveLoad: () => resolveLoad(),
    emit: () => listener?.({ ...controller.state, frame: 4 })
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((next) => { resolve = next; });
  return { promise, resolve };
}

test("player lifecycle loads selection, relays state, updates props, and cancels late work", async () => {
  const fixture = controllerFixture();
  const states = [];
  const lifecycle = createKavioPlayerLifecycle({
    createController: (options) => {
      assert.equal(options.root.id, "stage");
      assert.equal(options.controlsRoot?.id, "controls");
      return fixture.controller;
    },
    controllerOptions: { root: { id: "stage" }, controlsRoot: { id: "controls" }, loop: false },
    onStateChange: (state) => states.push(state.frame)
  });
  fixture.emit();
  assert.deepEqual(states, [4]);
  const loading = lifecycle.load(composition, "square");
  assert.deepEqual(fixture.calls.at(-1), ["load", composition, { export: "square" }]);
  lifecycle.destroy();
  fixture.resolveLoad();
  assert.equal(await loading, false, "late controller completion is ignored after destroy");
  fixture.emit();
  assert.deepEqual(states, [4], "unsubscribe prevents post-destroy updates");
  assert.deepEqual(fixture.calls.slice(-2), [["unsubscribe"], ["destroy"]]);
});

test("player lifecycle updates props after load and React wrapper stays browser-only during SSR", async () => {
  const fixture = controllerFixture();
  const lifecycle = createKavioPlayerLifecycle({
    createController: () => fixture.controller,
    controllerOptions: { root: {} }
  });
  const loading = lifecycle.load(composition, undefined);
  fixture.resolveLoad();
  assert.equal(await loading, true);
  assert.equal(await lifecycle.updateProps({ title: "Updated" }), true);
  assert.deepEqual(fixture.calls.at(-1), ["props", { title: "Updated" }]);
  lifecycle.destroy();

  let factoryCalls = 0;
  const markup = renderToStaticMarkup(createElement(KavioPlayer, {
    composition,
    createController: () => { factoryCalls += 1; return fixture.controller; },
    controls: false
  }));
  assert.match(markup, /data-kavio-player="true"/);
  assert.match(markup, /data-kavio-player-stage="true"/);
  assert.doesNotMatch(markup, /data-kavio-player-controls/);
  assert.equal(factoryCalls, 0, "controller creation happens only in a browser effect");
});

test("player lifecycle forwards video proxy updates and exposes typed seek-and-wait", async () => {
  const fixture = controllerFixture();
  const lifecycle = createKavioPlayerLifecycle({
    createController: () => fixture.controller,
    controllerOptions: { root: {} }
  });
  assert.equal(await lifecycle.setVideoProxies({ hero: "/proxy.webm" }), true);
  assert.deepEqual(fixture.calls.at(-1), ["proxies", { hero: "/proxy.webm" }]);
  assert.deepEqual(await lifecycle.seekAndWait(12, 250), {
    frame: 12, width: 320, height: 180, layers: []
  });
  assert.deepEqual(fixture.calls.at(-1), ["seek", 12, 250]);
  lifecycle.destroy();
});

test("player lifecycle accepts old injected controller factories without newer preview methods", async () => {
  const fixture = controllerFixture();
  delete fixture.controller.seekAndWait;
  delete fixture.controller.setVideoProxies;
  delete fixture.controller.setMuted;
  delete fixture.controller.setPlaybackRate;
  const lifecycle = createKavioPlayerLifecycle({
    createController: () => fixture.controller,
    controllerOptions: { root: {} }
  });
  assert.equal(await lifecycle.setVideoProxies({ hero: "/proxy.webm" }), true);
  assert.equal(await lifecycle.seekAndWait(12), null);
  lifecycle.destroy();
});

test("player lifecycle keeps latest content, props, and seek work on independent lanes", async () => {
  const fixture = controllerFixture();
  const props = deferred(), seek = deferred(), firstLoad = deferred(), proxies = deferred();
  fixture.controller.loadComposition = () => firstLoad.promise;
  fixture.controller.updateProps = values => { fixture.calls.push(["props", values]); return props.promise; };
  fixture.controller.setVideoProxies = values => { fixture.calls.push(["proxies", values]); return proxies.promise; };
  fixture.controller.seekAndWait = frame => { fixture.calls.push(["seek", frame]); return seek.promise; };
  const lifecycle = createKavioPlayerLifecycle({ createController: () => fixture.controller, controllerOptions: { root: {} } });

  const loading = lifecycle.load(composition, undefined);
  const proxyUpdate = lifecycle.setVideoProxies({ hero: "/proxy.webm" });
  firstLoad.resolve();
  assert.equal(await loading, false, "a newer content reload supersedes an older load");
  proxies.resolve();
  assert.equal(await proxyUpdate, true);

  const propUpdate = lifecycle.updateProps({ title: "latest" });
  const seeking = lifecycle.seekAndWait(12);
  props.resolve();
  seek.resolve({ frame: 12, width: 320, height: 180, layers: [] });
  assert.equal(await propUpdate, true, "seek does not invalidate latest props");
  assert.deepEqual(await seeking, { frame: 12, width: 320, height: 180, layers: [] }, "props do not invalidate seek");
  lifecycle.destroy();
});

test("player lifecycle serializes changing props so a stale controller update cannot win", async () => {
  const fixture = controllerFixture();
  const first = deferred(), latest = deferred();
  const pending = [first, latest];
  fixture.controller.updateProps = values => {
    fixture.calls.push(["props", values]);
    return pending.shift().promise;
  };
  const lifecycle = createKavioPlayerLifecycle({ createController: () => fixture.controller, controllerOptions: { root: {} } });
  const stale = lifecycle.updateProps({ title: "stale" });
  await Promise.resolve();
  assert.deepEqual(fixture.calls, [["props", { title: "stale" }]]);
  const current = lifecycle.updateProps({ title: "current" });
  first.resolve();
  assert.equal(await stale, false);
  await new Promise(setImmediate);
  assert.deepEqual(fixture.calls, [["props", { title: "stale" }], ["props", { title: "current" }]]);
  latest.resolve();
  assert.equal(await current, true);
  lifecycle.destroy();
});

test("player lifecycle converges rapid proxy changes, including a reversion, on the latest map", async () => {
  const fixture = controllerFixture();
  const beta = deferred(), restored = deferred();
  const updates = [];
  fixture.controller.setVideoProxies = values => {
    updates.push(values);
    return updates.length === 1 ? beta.promise : restored.promise;
  };
  const lifecycle = createKavioPlayerLifecycle({ createController: () => fixture.controller, controllerOptions: { root: {} } });
  const b = lifecycle.setVideoProxies({ hero: "/b.webm" });
  const c = lifecycle.setVideoProxies({ hero: "/c.webm" });
  const a = lifecycle.setVideoProxies({ hero: "/a.webm" });
  assert.deepEqual(updates, [{ hero: "/b.webm" }]);
  beta.resolve();
  assert.equal(await b, false);
  await new Promise(setImmediate);
  assert.deepEqual(updates, [{ hero: "/b.webm" }, { hero: "/a.webm" }], "superseded C is skipped and A is applied");
  restored.resolve();
  assert.equal(await c, false);
  assert.equal(await a, true);
  lifecycle.destroy();
});

test("preparation keys invalidate a controlled seek for changed or removed props", () => {
  const proxy = JSON.stringify([["hero", "/a.webm"]]);
  const initial = createKavioPlayerPreparationKey(4, proxy, { title: "First" });
  assert.notEqual(createKavioPlayerPreparationKey(4, proxy, { title: "Second" }), initial);
  assert.notEqual(createKavioPlayerPreparationKey(4, proxy, undefined), initial, "removing props is a new prepared state");
  assert.equal(createKavioPlayerPreparationKey(4, proxy, undefined), createKavioPlayerPreparationKey(4, proxy, undefined));
});
