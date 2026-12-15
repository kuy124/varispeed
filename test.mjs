// Run: node test.mjs [--firefox]
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { runInNewContext } from 'node:vm';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const isolated = JSON.parse(read('manifest.json')).content_scripts.find((s) => !s.world).js;
const namespace = process.argv.includes('--firefox') ? 'browser' : 'chrome';

// Exercise Linux browser discovery even when this test runs on Windows/macOS.
const browserSelection = read('test-overlay.mjs').split('const chrome = ')[1].split('\nconst browser = ')[0];
const linuxChrome = (paths, env = {}) => runInNewContext(browserSelection, {
  process: { platform: 'linux', env },
  delimiter: ':', join: posix.join, existsSync: (path) => paths.includes(path),
});
assert.equal(linuxChrome([], { CHROME_PATH: '/custom/browser' }), '/custom/browser');
for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
  assert.equal(linuxChrome([`/opt/bin/${name}`], { PATH: '/opt/bin:/usr/bin' }), `/opt/bin/${name}`);
}
assert.equal(linuxChrome(['/usr/bin/chromium']), '/usr/bin/chromium');
assert.equal(linuxChrome(['/snap/bin/chromium']), '/snap/bin/chromium');
assert.equal(linuxChrome([]), 'google-chrome');
console.log('PASS: Linux Chrome/Chromium discovery and explicit override');

// ---------- fake page ----------
const mk = (w, h, extra = {}) => ({
  nodeType: 1, tagName: 'VIDEO', isConnected: true, playbackRate: 1,
  currentTime: 0, duration: 1000, paused: false, ended: false, seeking: false,
  readyState: 4, muted: false, volume: 1,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h, right: w, bottom: h }),
  _l: {},
  addEventListener(t, fn) { (this._l[t] ||= []).push(fn); },
  fire(t) { (this._l[t] || []).forEach((fn) => fn()); },
  closest: () => null,
  ...extra,
});

const video = mk(800, 450);
const preview = mk(320, 180, { muted: true }); // YouTube-style hover preview
const tiny = mk(1, 1, { paused: true });
const offscreen = mk(1920, 1080, {
  getBoundingClientRect: () => ({ left: 0, top: 1000, width: 1920, height: 1080, right: 1920, bottom: 2080 }),
});

const posted = [];
let onChanged, onMessage;
globalThis.window = { innerWidth: 1200, innerHeight: 900, postMessage: (m) => posted.push(m), addEventListener() {} };
globalThis[namespace] = {
  storage: {
    local: { get: async () => ({ videoSpeed: 100 }), set() {} },
    onChanged: { addListener(fn) { onChanged = fn; } },
  },
  runtime: { onMessage: { addListener(fn) { onMessage = fn; } } },
};
globalThis.MutationObserver = class { observe() {} };
globalThis.IntersectionObserver = class { observe() {} };
globalThis.document = {
  documentElement: {},
  addEventListener() {},
  querySelectorAll: (s) => (s === 'video' ? [video, preview, tiny, offscreen] : []),
};

// ---------- content script ----------
new Function(isolated.map(read).join('\n'))();
await sleep(20);

assert.equal(video.playbackRate, 16, 'playbackRate clamps at 16');
assert.equal(posted.at(-1).rate, 16, 'rate is relayed to the MAIN-world bridge');

video.playbackRate = 1;
video.fire('ratechange');
assert.equal(video.playbackRate, 16, 'speed restored after site resets it');

await sleep(300);
assert.ok(video.currentTime > 10, `boost fast-forwards (got ${video.currentTime.toFixed(1)})`);

video.paused = true;
const t0 = video.currentTime;
const p0 = preview.currentTime;
const o0 = offscreen.currentTime;
let state;
onMessage({ type: 'seekRel', seconds: 10 }, {}, (s) => { state = s; });
assert.ok(Math.abs(video.currentTime - (t0 + 10)) < 0.01, 'a large paused video wins over a playing preview and offscreen player');
assert.equal(offscreen.currentTime, o0, 'offscreen players are ignored');
assert.equal(preview.currentTime, p0, 'muted hover previews are not seeked');
assert.equal(tiny.currentTime, 0, 'tiny videos are ignored');
assert.equal(state.duration, 1000, 'the reply carries real state for the popup');

onMessage({ type: 'seek', time: 42 }, {}, () => {});
assert.equal(video.currentTime, 42, 'absolute seek from the popup timeline');
video.duration = Infinity;
onMessage({ type: 'seekRel', seconds: 10 }, {}, (s) => { state = s; });
assert.equal(video.currentTime, 42, 'live streams do not accept time jumps');
assert.equal(state.live, true);
video.duration = 1000;
video.play = async () => { throw new Error('Playback blocked'); };
const blocked = await new Promise((resolve) => onMessage({ type: 'toggle' }, {}, resolve));
assert.ok(blocked.error, 'blocked playback is reported to the popup');

onChanged({ videoSpeed: { newValue: 2 } }, 'local');
assert.equal(video.playbackRate, 2, 'speed change applies live');
assert.equal(posted.at(-1).rate, 2, 'live change is relayed too');
assert.equal(posted.length, 2, 'each rate is relayed once per document, regardless of video count');
onChanged({ videoSpeed: { newValue: -2 } }, 'local');
assert.equal(video.playbackRate, 1, 'invalid storage falls back to normal playback');

// ---------- popup ----------
// Enough of a DOM for popup.js: elements record text, style and attributes.
const el = (id) => ({
  id, value: '', textContent: '', style: {}, dataset: {}, _l: {}, _a: {},
  classList: {
    _s: new Set(),
    toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
  },
  addEventListener(t, fn) { (this._l[t] ||= []).push(fn); },
  setAttribute(k, v) { this._a[k] = v; },
  getAttribute(k) { return this._a[k]; },
  appendChild() {}, focus() {}, select() {}, blur() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 22 }),
  setPointerCapture() {}, releasePointerCapture() {},
});

const nodes = {};
const getById = (id) => (nodes[id] ||= el(id));
const presets = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 8]
  .map((r) => Object.assign(el('p' + r), { dataset: { rate: String(r) } }));
const rateOut = el('rate');

globalThis.document = {
  body: el('body'),
  getElementById: getById,
  querySelector: (s) => (s === '.rate' ? rateOut : null),
  querySelectorAll: (s) => (s === '[data-rate]' ? presets : s === '[data-d]' ? [] : []),
  createElement: () => el('span'),
};

let saved, msgs = [], popupMessage;
globalThis[namespace].storage.local.set = async (o) => { saved = o; };
globalThis[namespace].storage.local.get = async () => ({ videoSpeed: 1 });
globalThis[namespace].runtime.onMessage.addListener = (fn) => { popupMessage = fn; };
const mainState = { time: 120, duration: 7200, paused: true, score: 900000, videoId: 7 };
globalThis[namespace].tabs = {
  query: async () => [{ id: 1 }],
  sendMessage: async (id, m, options) => {
    if (m.type === 'state') {
      const report = (frameId, score) => popupMessage?.({ ...m, ...mainState, score }, { tab: { id }, frameId });
      report(0, 50000);
      report(4, mainState.score);
      report(9, 1000);
      return mainState;
    }
    msgs.push({ ...m, frameId: options?.frameId });
    return mainState;
  },
};

new Function([...read('popup.html').matchAll(/<script src="([^"]+)"/g)].map((m) => read(m[1])).join('\n'))();
await sleep(10);

// Log slider: value 470 must land back on exactly 2x, not 1.97x.
nodes.speed.value = '470';
nodes.speed._l.input[0]();
assert.equal(saved.videoSpeed, 2, 'log slider snaps to 2x');

// Stepper walks the ladder rather than adding a blind delta.
getById('up')._l.click[0]();
assert.equal(saved.videoSpeed, 2.5, 'plus steps to the next rung, not a blind +0.25');
nodes.speed.value = '392'; // about 1.13x
nodes.speed._l.input[0]();
getById('up')._l.click[0]();
assert.equal(saved.videoSpeed, 1.25, 'plus from a custom rate does not skip the next preset');
nodes.speed._l.keydown[0]({ key: 'ArrowRight', preventDefault() {} });
assert.equal(saved.videoSpeed, 1.5, 'arrow keys escape the slider snap zone');
nodes.rateval.value = '1.875';
nodes.rateval._l.change[0]();
assert.equal(saved.videoSpeed, 1.875, 'the speed readout accepts exact rates');

// Slow end: 1/16 is Chrome's real floor, so it must be reachable and clamped.
const press = (r) => presets.find((p) => p.dataset.rate === String(r))._l.click[0]();
press(0.25);
assert.equal(saved.videoSpeed, 0.25, '0.25x preset is wired up');
press(0.75);
assert.equal(saved.videoSpeed, 0.75, '0.75x preset is wired up');
nodes.speed.value = '0'; // slider pinned left = the slowest allowed
nodes.speed._l.input[0]();
assert.equal(saved.videoSpeed, 0.0625, 'slider floor is 1/16, not 0.25');

// From the floor, minus stays put instead of going out of range.
getById('down')._l.click[0]();
assert.equal(saved.videoSpeed, 0.0625, 'cannot step below the floor');

// Timecode: hh:mm:ss reaches the page as seconds.
const jump = () => { getById('go')._l.click[0](); return sleep(10); };
nodes.m.value = '3';
nodes.s.value = '27';
await jump();
assert.equal(msgs.at(-1).type, 'seek');
assert.equal(msgs.at(-1).time, 207, '3m27s -> 207s');
assert.equal(msgs.at(-1).frameId, 4, 'seek targets only the frame with the largest player');
assert.equal(msgs.at(-1).videoId, 7, 'commands follow the displayed video');

nodes.h.value = '1';
nodes.m.value = '2';
nodes.s.value = '3';
await jump();
assert.equal(msgs.at(-1).time, 3723, '1h2m3s -> 3723s');

nodes.h.value = '';
nodes.m.value = '90'; // over 59 is allowed: 90 minutes means 1h30m
nodes.s.value = '';
await jump();
assert.equal(msgs.at(-1).time, 5400, '90m -> 5400s');
nodes.m.value = '0';
await jump();
assert.equal(msgs.at(-1).time, 0, 'an explicit zero returns to the start');
const seeks = msgs.length;
nodes.m.value = '';
await jump();
assert.equal(msgs.length, seeks, 'empty timecode leaves playback alone');

press(2);
await sleep(10);
globalThis[namespace].storage.local.set = async () => { throw new Error('Storage full'); };
press(3);
await sleep(10);
assert.equal(nodes.rateval.value, '2', 'a failed speed save restores the last saved rate');
assert.equal(nodes.rateError.hidden, false, 'failed saves are visible');

console.log('ok');
process.exit(0);
