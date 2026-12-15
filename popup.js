const $ = (id) => document.getElementById(id);
const api = globalThis.browser ?? globalThis.chrome;

// A linear 0.0625..100 slider puts 1x at 0.5% of the track, so the whole useful
// range is unreachable. Log scale gives 0.25..16 about 70% of it.
const toSlider = (r) => Math.round((Math.log(r / MIN) / Math.log(MAX / MIN)) * 1000);
const fromSlider = (v) => MIN * (MAX / MIN) ** (v / 1000);

const snap = (r) => LADDER.find((s) => Math.abs(r - s) < r * 0.05) ?? savedRate(r);
const slower = () => setSpeed(LADDER.findLast((s) => s < rate) ?? MIN);
const faster = () => setSpeed(LADDER.find((s) => s > rate) ?? MAX);

// ---------- speed ----------
const slider = $('speed');
const rateVal = $('rateval');
const rateOut = document.querySelector('.rate');
const rateError = $('rateError');
const presets = [...document.querySelectorAll('[data-rate]')];
let rate = 1, saved = 1, revision = 0, saving = false;

function showError(el, message) {
  el.textContent = message;
  el.hidden = false;
}

function sizeRate() {
  rateVal.style.width = `${rateVal.value.length}ch`;
  rateOut.classList.toggle('long', rateVal.value.length > 4);
}

function paintRate() {
  rateVal.value = String(rate);
  sizeRate();
  slider.value = toSlider(rate);
  slider.setAttribute('aria-valuetext', `${rate} times`);
  const p = toSlider(rate) / 10;
  slider.style.backgroundImage = `linear-gradient(to right, #ba8118 ${p}%, #636d79 ${p}%)`;
  presets.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.rate) === rate)));
  paintRemaining();
}

async function setSpeed(next) {
  rateError.hidden = true;
  if (next === rate) return paintRate();
  const edit = ++revision;
  saving = true;
  rate = next;
  paintRate();
  try {
    await api.storage.local.set({ [KEY]: next });
    saved = next;
  } catch (e) {
    if (edit !== revision) return;
    rate = saved;
    paintRate();
    showError(rateError, 'Could not save speed. Try again.');
  } finally {
    if (edit === revision) saving = false;
  }
}

rateVal.addEventListener('focus', () => rateVal.select());
rateVal.addEventListener('input', sizeRate);
rateVal.addEventListener('change', () => {
  const text = rateVal.value.trim().replace(',', '.');
  const n = Number(text);
  if (!/^\d*\.?\d+$/.test(text) || n < MIN || n > MAX) {
    paintRate();
    showError(rateError, `Enter a speed between ${MIN} and ${MAX}.`);
    return;
  }
  setSpeed(savedRate(n));
});
rateVal.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    paintRate();
    rateVal.blur();
  } else if (e.key === 'Enter') rateVal.blur();
});

slider.addEventListener('input', () => setSpeed(snap(fromSlider(Number(slider.value)))));
// Native single steps land back inside the same snap zone.
slider.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') faster();
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') slower();
  else return;
  e.preventDefault();
});
$('down').addEventListener('click', slower);
$('up').addEventListener('click', faster);
presets.forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.rate))));

// Tick marks at the speeds that matter, positioned with the same log map.
// The last one anchors right so its label cannot overflow the panel.
for (const r of [0.25, 1, 4, 16, 100]) {
  const el = document.createElement('span');
  el.textContent = r + '×';
  if (r === 100) {
    el.style.right = '0';
    el.style.transform = 'none';
  } else {
    el.style.left = toSlider(r) / 10 + '%';
  }
  $('ticks').appendChild(el);
}

api.storage.local.get(KEY).then((r) => {
  if (revision) return;
  rate = saved = savedRate(r[KEY]);
  paintRate();
}).catch(() => {
  if (revision) return;
  paintRate();
  showError(rateError, 'Could not load your saved speed.');
});
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[KEY] || saving) return;
  revision++;
  rate = saved = savedRate(changes[KEY].newValue);
  rateError.hidden = true;
  paintRate();
});

// ---------- seek deck ----------
let duration = 0;
let position = 0;
let scrubbing = false;

const track = $('track');
const fill = $('fill');
const knob = $('knob');
const hint = $('hint');
const nowEl = $('now');
const durEl = $('dur');
const playEl = $('play');
const statusEl = $('status');
const actionError = $('actionError');
const remaining = $('remaining');

function paintRemaining() {
  const seconds = Math.ceil(Math.max(0, duration - position) / rate);
  remaining.textContent = duration ? `${rate > MAX_RATE ? '≈' : ''}${fmt(seconds)} left` : '';
}

function paintTime(t) {
  position = Math.max(0, duration ? Math.min(t, duration) : t);
  const p = duration ? position / duration : 0;
  fill.style.width = p * 100 + '%';
  knob.style.left = p * 100 + '%';
  nowEl.textContent = fmt(position);
  paintRemaining();
  track.setAttribute('aria-valuemax', String(Math.round(duration)));
  track.setAttribute('aria-valuenow', String(Math.round(position)));
  track.setAttribute('aria-valuetext', `${fmt(position)} of ${fmt(duration)}`);
}

function render(state) {
  if (target?.frameId !== state?.frameId || target?.videoId !== state?.videoId) {
    actionError.hidden = true;
    hint.textContent = '';
  }
  target = state;
  $('deck').inert = !state;
  duration = state?.duration || 0;
  $('seeking').inert = !duration;
  statusEl.hidden = !!duration;
  if (!state) {
    document.body.dataset.state = 'idle';
    statusEl.textContent = 'No visible video. Speed applies to your next video.';
    return;
  }
  document.body.dataset.state = 'ready';
  durEl.textContent = duration ? fmt(duration) : state.live ? 'LIVE' : '--:--';
  if (!duration) statusEl.textContent = state.live ? 'Seeking is unavailable on this live stream.' : 'Waiting for video duration.';
  playEl.dataset.playing = String(!state.paused);
  playEl.setAttribute('aria-label', state.paused ? 'Play' : 'Pause');
  paintTime(state.time || 0);
}

// Only discovery goes to every frame. Pin a drag to the displayed player.
let tabId, target, best, round = 0;
api.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'state' || sender.tab?.id !== tabId || msg.round !== round || scrubbing) return;
  if (!best || msg.score > best.score || (msg.score === best.score && sender.frameId < best.frameId)) {
    best = { ...msg, frameId: sender.frameId };
  }
  // Keep the current frame until it replies or misses a full round.
  if (!target || target.frameId === sender.frameId || best.score > target.score) render(best);
});

function poll() {
  if (scrubbing) return;
  if (round && target?.round !== round) render(best);
  best = null;
  api.tabs.sendMessage(tabId, { type: 'state', round: ++round }).catch(() => {}); // Restricted pages have no receiver.
}

async function send(msg) {
  if (!target || (!duration && msg.type !== 'toggle')) return;
  const { frameId, videoId } = target;
  actionError.hidden = true;
  try {
    const state = await api.tabs.sendMessage(tabId, { ...msg, videoId }, { frameId });
    if (target?.frameId !== frameId || target.videoId !== videoId) return;
    if (!state) return showError(actionError, 'The video changed. Try again.');
    if (state.error) showError(actionError, state.error);
    if (!scrubbing) render({ ...target, ...state });
  } catch (e) {
    showError(actionError, 'Could not reach the video. Refresh the page and try again.');
  }
}

// ---------- timeline drag ----------
// One seek per frame while dragging. A raw pointermove burst sends 60
// messages a second at the page, and a <video> can only honour one per frame.
let queued = null, scheduled = false;
function scrubTo(e) {
  const r = track.getBoundingClientRect();
  const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * duration;
  paintTime(t); // instant feedback; the page catches up on the next frame
  queued = t;   // latest position wins, so a fast drag never lags behind
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    send({ type: 'seek', time: queued });
  });
}

track.addEventListener('pointerdown', (e) => {
  if (!duration || e.button !== 0 || !e.isPrimary) return;
  scrubbing = true;
  hint.textContent = '';
  try { track.setPointerCapture(e.pointerId); } catch (err) {}
  scrubTo(e);
});
// While scrubbing the clock already shows the target, so the floating preview
// would just sit on top of the knob.
track.addEventListener('pointermove', (e) => {
  const r = track.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  if (duration && !scrubbing) {
    hint.textContent = fmt(ratio * duration);
    const half = hint.offsetWidth / 2;
    hint.style.left = `${Math.max(half, Math.min(r.width - half, ratio * r.width))}px`;
  }
  if (scrubbing) scrubTo(e);
});
const endScrub = (e) => {
  if (!scrubbing) return;
  scrubbing = false;
  try { track.releasePointerCapture(e.pointerId); } catch (err) {}
};
track.addEventListener('pointerup', endScrub);
track.addEventListener('pointercancel', endScrub);
track.addEventListener('lostpointercapture', endScrub);
track.addEventListener('keydown', (e) => {
  if (!duration) return;
  if (e.key === 'Home' || e.key === 'End') send({ type: 'seek', time: e.key === 'Home' ? 0 : duration });
  else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') send({ type: 'seekRel', seconds: 5 });
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') send({ type: 'seekRel', seconds: -5 });
  else return;
  e.preventDefault();
});

document.querySelectorAll('[data-d]').forEach((b) => {
  b.addEventListener('click', () => send({ type: 'seekRel', seconds: Number(b.dataset.d) }));
});
playEl.addEventListener('click', () => send({ type: 'toggle' }));

// ---------- hh:mm:ss jump ----------
// Minutes and seconds over 59 are fine (90mm means 1h30m), so the fields carry
// no max: people type what they mean instead of converting in their head.
const fields = ['h', 'm', 's'].map($);
const MULT = [3600, 60, 1];

function goTo() {
  const parts = fields.map((el) => el.value.trim());
  if (!duration || !parts.some(Boolean)) return;
  const t = parts.reduce((acc, n, i) => acc + Number(n) * MULT[i], 0);
  if (!parts.every((s) => /^\d*$/.test(s)) || !Number.isSafeInteger(t)) {
    return showError(actionError, 'Enter whole numbers for hours, minutes and seconds.');
  }
  paintTime(t);
  send({ type: 'seek', time: position });
}

$('go').addEventListener('click', goTo);
fields.forEach((el, i) => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') goTo();
    else if (e.key === 'ArrowRight' && i < fields.length - 1 && el.selectionStart === el.value.length) {
      e.preventDefault();
      fields[i + 1].focus();
    } else if (e.key === 'ArrowLeft' && i > 0 && el.selectionEnd === 0) {
      e.preventDefault();
      fields[i - 1].focus();
    }
  });
});

api.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (tab?.id == null) return render(null);
  tabId = tab.id;
  poll();
  setInterval(poll, 250);
}).catch(() => render(null));
