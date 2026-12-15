(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  let speed = 1;
  let nextVideoId = 0;
  let shiftHeld = false;
  let hoveredVideo = null;
  let activeUi = null;

  const timers = new WeakMap(); // video -> fast-seek interval
  const managed = new Map();
  const overlays = new WeakMap();
  const liveHosts = new Set();

  const rate = () => Math.min(speed, MAX_RATE);

  function stopBoost(video) {
    const t = timers.get(video);
    if (t) { clearInterval(t); timers.delete(video); }
  }

  // Beyond MAX_RATE we can't raise playbackRate, so we skip forward by
  // (speed - MAX_RATE) seconds of media per second of wall-clock time.
  function startBoost(video) {
    if (timers.has(video)) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      // A suspended tab must not skip the whole video on wake.
      const dt = Math.min(now - last, 500) / 1000;
      last = now;
      if (!video.isConnected || video.paused || video.ended || !seekable(video)) return stopBoost(video);
      if (video.seeking || video.readyState < 2) return;
      if (video.closest('.ad-showing')) return; // don't skip ads
      if (video.currentTime < video.duration - 0.05) skip(video, (speed - MAX_RATE) * dt);
    }, 100);
    timers.set(video, id);
  }

  // Hand the rate to main.js, which can call the site's own player API.
  // Without this, YouTube's player resets playbackRate to 1 on every load.
  function relay(r) {
    try { window.postMessage({ __vs: 1, rate: r }, '*'); } catch (e) {}
  }

  function applySettings(video) {
    if (video.playbackRate !== rate()) {
      try { video.playbackRate = rate(); } catch (e) {}
    }
    if (speed > MAX_RATE && !video.paused && !video.ended && seekable(video)) startBoost(video);
    else stopBoost(video);
  }

  const seekable = (video) => Number.isFinite(video.duration) && video.duration > 0;

  function seek(video, t) {
    if (!Number.isFinite(t) || !seekable(video)) return false;
    try {
      video.currentTime = Math.max(0, Math.min(t, video.duration - 0.05));
      return true;
    } catch (e) { return false; }
  }

  const skip = (video, d) => seek(video, video.currentTime + d);

  // ---------- on-video seek UI ----------
  // Lives in a shadow root so no site stylesheet can touch it, and is created
  // lazily when Shift is first held over a video, so pages with many videos
  // don't pay for it. Plain hover stays silent; only the modifier summons it.
  // Same tokens as the popup: ink ground, one amber signal, mono timecode.
  // Dark because the bar floats on top of video, where light chrome glares.
  // Tachometer direction: ENERGY 2 / RHYTHM 2 / MOTION 1.
  const MONO = 'ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace';
  const CSS = `
    :host { all: initial; }
    dialog { all: initial; position: fixed; container-type: inline-size; }
    dialog::backdrop { background: transparent; }
    .wrap {
      box-sizing: border-box; padding: 6px 9px 8px;
      border-radius: 8px;
      background: rgba(12,13,15,.93); color: #eef0f2;
      border: 1px solid rgba(255,255,255,.11);
      box-shadow: 0 6px 22px rgba(0,0,0,.45); /* Separate controls from the moving frame. */
      font: 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;
      user-select: none;
    }
    /* A full-width native range keeps pointer and keyboard seeking native. */
    .rail { position: relative; height: 28px; margin: 0 1px; }
    .rail .track, .rail .buf, .rail .played {
      position: absolute; top: 50%; left: 0; height: 3px; border-radius: 2px;
      transform: translateY(-50%); pointer-events: none;
    }
    .track  { right: 0; background: #69717b; }
    .buf    { right: 0; }
    .played { background: #dfe4ea; width: 0; }
    /* White is playback state; amber is the saved speed. */
    .head {
      position: absolute; top: 50%; left: 0; width: 3px; height: 13px;
      border-radius: 1.5px; background: #fff; pointer-events: none;
      transform: translate(-50%,-50%);
      box-shadow: 0 0 0 1px rgba(0,0,0,.6);
    }
    .rail:hover .head { box-shadow: 0 0 0 1px rgba(0,0,0,.6), 0 0 0 4px rgba(255,255,255,.16); }
    .ghost {
      position: absolute; top: 50%; left: 0; width: 1px; height: 9px;
      background: rgba(255,255,255,.8); transform: translate(-50%,-50%);
      pointer-events: none; opacity: 0;
    }
    .rail[data-preview=true] .ghost { opacity: 1; }
    .rail input {
      position: absolute; inset: 0 -9px; width: calc(100% + 18px); height: 28px; margin: 0;
      padding: 0; border: 0;
      -webkit-appearance: none; appearance: none; background: transparent;
      opacity: 0; cursor: ew-resize; touch-action: none;
    }
    .rail input::-webkit-slider-thumb { -webkit-appearance: none; width: 18px; height: 28px; }
    .rail:has(input:focus-visible) { outline: 2px solid #ffb020; outline-offset: 1px; border-radius: 3px; }
    .rail:has(input:disabled) { opacity: .45; }
    /* Equal sides keep the clock centred independently of the speed label. */
    .row {
      display: grid; grid-template-columns: minmax(0,1fr) auto minmax(0,1fr); align-items: center;
      gap: 8px; margin-top: 2px;
    }
    .row .left { justify-self: start; }
    .row .right { justify-self: end; display: flex; align-items: center; gap: 6px; }
    .grp { display: flex; overflow: hidden; border: 1px solid rgba(255,255,255,.13); border-radius: 5px; }
    .grp button {
      all: unset; box-sizing: border-box; min-height: 28px; cursor: pointer; padding: 6px;
      color: #c2c8d0; font: 11px/1 ${MONO}; font-variant-numeric: tabular-nums;
    }
    .grp button + button { border-left: 1px solid rgba(255,255,255,.13); }
    .grp button:hover { background: rgba(255,255,255,.1); color: #fff; }
    .grp button:focus-visible { outline: 2px solid #ffb020; outline-offset: -2px; }
    .grp button:disabled { opacity: .45; cursor: default; }
    .t {
      min-width: 0; text-align: center; white-space: nowrap;
      font: 11px/1 ${MONO}; font-variant-numeric: tabular-nums; color: #a2a8b0;
    }
    .t b { font-weight: 400; color: #eef0f2; }
    .preview-label { margin-right: 6px; }
    [hidden] { display: none; }
    .r {
      box-sizing: border-box; min-width: 76px; min-height: 30px;
      cursor: pointer; padding: 4px; border-radius: 5px;
      font: 11px/1 ${MONO}; font-variant-numeric: tabular-nums;
      color: #a2a8b0; background: #15171b; border: 1px solid #69717b;
      color-scheme: dark;
    }
    .r:hover { color: #c2c8d0; border-color: #a2a8b0; }
    .r:focus-visible { outline: 2px solid #ffb020; outline-offset: 1px; }
    .r.hot { color: #ffb020; border-color: rgba(255,176,32,.6); background: rgba(255,176,32,.1); }
    .r option { color: #eef0f2; background: #15171b; }
    .notice { margin: 8px 0 0; color: #ffb020; font: 11px/1.4 system-ui,sans-serif; }
    /* Query the actual overlay width, including inside wide pages and iframes. */
    @container (max-width: 440px) {
      .row { grid-template-columns: minmax(0,1fr) auto; }
      .t { grid-column: 1 / -1; grid-row: 1; }
      .row .left { grid-column: 1; grid-row: 2; }
      .row .right { grid-column: 2; grid-row: 2; }
    }
    @container (max-width: 280px) {
      .grp [data-d="-5"], .grp [data-d="5"] { display: none; }
    }
  `;

  const fmtTenths = (s) => `${fmt(s)}.${Math.floor(s * 10) % 10}`;

  const seekDescription = (time, duration) =>
    `${fmtTenths(time)} of ${fmt(duration)}`;

  function syncSpeed(ui) {
    const preset = LADDER.includes(speed);
    ui.customRate.textContent = `${speed}×`;
    ui.customRate.hidden = preset;
    ui.rateSelect.value = preset ? String(speed) : 'custom';
    ui.rateSelect.classList.toggle('hot', speed !== 1);
    ui.notice.hidden = true;
  }

  function buildOverlay(video) {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;container-type:inline-size;position:fixed;z-index:2147483647;display:none;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap" role="group" aria-label="Varispeed video controls">
        <div class="rail">
          <i class="track"></i><i class="buf"></i><i class="played"></i>
          <i class="head"></i><i class="ghost"></i>
          <input type="range" min="0" max="1" step="0.1" value="0" aria-label="Seek">
        </div>
        <div class="row">
          <div class="left grp">
            <button data-d="-10" aria-label="Back 10 seconds">&minus;10s</button>
            <button data-d="-5" aria-label="Back 5 seconds">&minus;5s</button>
          </div>
          <span class="t"><span class="preview-label" hidden>Seek</span><b class="elapsed">--:--</b> / <span class="duration">--:--</span></span>
          <div class="right">
            <div class="grp">
              <button data-d="5" aria-label="Forward 5 seconds">+5s</button>
              <button data-d="10" aria-label="Forward 10 seconds">+10s</button>
            </div>
            <select class="r" aria-label="Playback speed" title="Change playback speed">
              <option value="custom" hidden></option>
              ${LADDER.map((r) => `<option value="${r}">${r}×</option>`).join('')}
            </select>
          </div>
        </div>
        <p class="notice" role="status" hidden></p>
      </div>`;

    const ui = {
      host, root,
      wrap: root.querySelector('.wrap'),
      rail: root.querySelector('.rail'),
      bar: root.querySelector('input'),
      elapsed: root.querySelector('.elapsed'),
      duration: root.querySelector('.duration'),
      previewLabel: root.querySelector('.preview-label'),
      buf: root.querySelector('.buf'),
      played: root.querySelector('.played'),
      head: root.querySelector('.head'),
      ghost: root.querySelector('.ghost'),
      rateSelect: root.querySelector('.r'),
      customRate: root.querySelector('[value="custom"]'),
      notice: root.querySelector('.notice'),
      skips: [...root.querySelectorAll('[data-d]')],
      raf: 0,
      hideTimer: 0,
      dragging: false,
      preview: null, // seconds under the cursor, or null
      hostHovered: false,
      video,
    };

    ui.skips.forEach((b) => {
      b.addEventListener('click', () => skip(video, Number(b.dataset.d)));
    });

    syncSpeed(ui);
    ui.rateSelect.addEventListener('change', async () => {
      const next = Number(ui.rateSelect.value);
      if (!LADDER.includes(next)) return;
      ui.notice.hidden = true;
      try {
        await api.storage.local.set({ [KEY]: next });
      } catch (e) {
        syncSpeed(ui);
        ui.notice.textContent = 'Could not save speed. Reload Varispeed and this page.';
        ui.notice.hidden = false;
      }
      armIdle(video, ui);
    });

    // Hovering the rail previews where a click would land: a ghost marker on
    // the rail, and the preview time in the clock. No floating tooltip.
    const ratioAt = (e) => {
      const r = ui.rail.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    };
    ui.rail.addEventListener('pointermove', (e) => {
      const dur = video.duration;
      if (ui.dragging || !seekable(video)) return;
      const p = ratioAt(e);
      ui.preview = p * dur;
      ui.ghost.style.left = `${p * 100}%`;
      ui.rail.dataset.preview = 'true';
    });
    ui.rail.addEventListener('pointerleave', () => {
      if (ui.dragging) return;
      ui.preview = null;
      ui.rail.dataset.preview = 'false';
    });

    // Native range owns the thumb drag; only track whether auto-hide must wait.
    ui.bar.addEventListener('pointerdown', () => {
      ui.dragging = true;
      window.addEventListener('pointerup', endDrag, { capture: true, once: true });
      window.addEventListener('pointercancel', endDrag, { capture: true, once: true });
    });
    const endDrag = () => {
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      if (!ui.dragging) return;
      ui.dragging = false;
      ui.preview = null;
      ui.rail.dataset.preview = 'false';
      armIdle(video, ui);
    };
    ui.endDrag = endDrag;
    ui.bar.addEventListener('pointerup', endDrag);
    ui.bar.addEventListener('pointercancel', endDrag);
    ui.bar.addEventListener('lostpointercapture', endDrag);
    ui.bar.addEventListener('input', () => {
      const dur = video.duration;
      if (!seekable(video)) return;
      const t = Number(ui.bar.value);
      seek(video, t);
      ui.bar.setAttribute('aria-valuetext', seekDescription(t, dur));
      ui.preview = ui.dragging ? t : null;
      ui.rail.dataset.preview = String(ui.dragging);
      const p = (t / dur) * 100;
      ui.ghost.style.left = `${p}%`;
      ui.played.style.width = `${p}%`;
      ui.head.style.left = `${p}%`;
    });
    const hostPoint = (e) => {
      if (e.composedPath()[0] === ui.dialog) {
        ui.hostHovered = false;
        return;
      }
      ui.hostHovered = true;
      hoveredVideo = video;
      syncShift(e);
      if (e.shiftKey || shiftHeld) show(video, e);
      else armIdle(video, ui); // the bar was summoned earlier; keep it alive
    };
    host.addEventListener('pointerenter', hostPoint);
    host.addEventListener('pointermove', hostPoint);
    host.addEventListener('pointerleave', () => {
      ui.hostHovered = false;
      if (hoveredVideo === video) hoveredVideo = null;
      hide(video);
    });
    host.addEventListener('focusin', () => show(video));
    host.addEventListener('focusout', () => armIdle(video, ui));
    host.addEventListener('pointerdown', () => armIdle(video, ui));
    // Player shortcuts must not steal keys or clicks from these controls.
    for (const event of ['keyup', 'pointerdown', 'pointerup', 'click']) {
      host.addEventListener(event, (e) => e.stopPropagation());
    }
    host.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        root.activeElement?.blur();
        dismiss(ui);
      }
    });

    overlays.set(video, ui);
    liveHosts.add(host);
    mountOverlay(host);
    return ui;
  }

  function releaseVideo(video) {
    if (video.isConnected) return;
    managed.get(video)?.controller.abort();
    managed.delete(video);
    visibility.unobserve(video);
    if (hoveredVideo === video) hoveredVideo = null;
    stopBoost(video);
    const ui = overlays.get(video);
    if (!ui) return;
    dismiss(ui);
    ui.host.remove();
    liveHosts.delete(ui.host);
    overlays.delete(video);
  }

  function tick(video, ui) {
    if (!video.isConnected) return releaseVideo(video);
    const r = video.getBoundingClientRect();
    const visibleWidth = Math.min(r.right, window.innerWidth) - Math.max(0, r.left);
    if (visibleWidth < 216 || r.height < 90 || r.bottom <= 0 ||
        r.top >= window.innerHeight || video.closest('.ad-showing')) return dismiss(ui);

    // Keep the bar inside the visible video and away from native bottom controls.
    const layer = overlayLayer(ui);
    const w = Math.min(visibleWidth - 16, 620);
    layer.style.width = `${w}px`;
    layer.style.left = `${Math.max(8, Math.min(r.left + (r.width - w) / 2, window.innerWidth - w - 8))}px`;
    const top = Math.max(8, r.top + 8);
    layer.style.top = `${top}px`;
    if (top + layer.offsetHeight > Math.min(r.bottom, window.innerHeight - 8)) return dismiss(ui);

    const dur = video.duration;
    const known = seekable(video);
    if (!known) {
      ui.preview = null;
      ui.rail.dataset.preview = 'false';
    }

    const max = String(known ? dur : 1);
    if (ui.bar.max !== max) ui.bar.max = max;
    if (!ui.dragging) {
      const p = known ? Math.max(0, Math.min(100, (video.currentTime / dur) * 100)) : 0;
      ui.bar.value = known ? video.currentTime : 0;
      ui.played.style.width = `${p}%`;
      ui.head.style.left = `${p}%`;
    }
    const shown = ui.preview ?? video.currentTime;
    ui.elapsed.textContent = ui.preview === null ? fmt(shown) : fmtTenths(shown);
    ui.duration.textContent = known ? fmt(dur) : dur === Infinity ? 'LIVE' : '--:--';
    ui.previewLabel.hidden = ui.preview === null;
    ui.bar.setAttribute('aria-valuetext', known ? seekDescription(Number(ui.bar.value), dur) : 'Seek unavailable');

    // Paint real ranges, not a solid fill across unbuffered gaps after a seek.
    const stops = ['transparent 0%'];
    try {
      for (let i = 0; known && i < video.buffered.length; i++) {
        const start = Math.max(0, Math.min(100, video.buffered.start(i) / dur * 100));
        const end = Math.max(start, Math.min(100, video.buffered.end(i) / dur * 100));
        stops.push(`transparent ${start}%`, `#a3adb8 ${start}%`, `#a3adb8 ${end}%`, `transparent ${end}%`);
      }
    } catch (e) {}
    stops.push('transparent 100%');
    ui.buf.style.backgroundImage = `linear-gradient(to right, ${stops.join(',')})`;

    ui.bar.disabled = !known;
    ui.skips.forEach((b) => { b.disabled = !known; });
    ui.raf = requestAnimationFrame(() => tick(video, ui));
  }

  const IDLE_MS = 2000;
  let keyboardInput = false;
  const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

  // Pointer events carry the modifier state, so an iframe that never sees the
  // keydown (focus stays in the parent page) still knows Shift is held.
  const syncShift = (event) => {
    if (event && typeof event.shiftKey === 'boolean') shiftHeld = event.shiftKey;
  };

  document.addEventListener('keydown', (e) => {
    if (MODIFIERS.has(e.key)) {
      if (e.key === 'Shift' && !shiftHeld) {
        shiftHeld = true;
        if (hoveredVideo) show(hoveredVideo);
      }
      return;
    }
    keyboardInput = true;
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Shift' || !shiftHeld) return;
    shiftHeld = false;
    if (!activeUi) return;
    const overBar = activeUi.hostHovered || activeUi.wrap.matches(':hover');
    if (overBar || busy(activeUi)) armIdle(activeUi.video, activeUi);
    else dismiss(activeUi);
  }, true);
  window.addEventListener('blur', () => {
    shiftHeld = false;
    keyboardInput = false;
    if (activeUi) dismiss(activeUi);
  });
  document.addEventListener('pointerdown', () => { keyboardInput = false; }, true);

  // Range inputs can remain :focus-visible after a mouse click.
  const supportsOpen = globalThis.CSS?.supports('selector(:open)');
  const busy = (ui) => ui.dragging || (supportsOpen && ui.rateSelect.matches(':open')) ||
    (keyboardInput && ui.root.activeElement && ui.root.activeElement !== ui.dialog);

  function dismiss(ui) {
    ui.endDrag();
    ui.root.activeElement?.blur();
    clearTimeout(ui.hideTimer);
    cancelAnimationFrame(ui.raf);
    ui.raf = 0;
    ui.dragging = false;
    ui.preview = null;
    ui.hostHovered = false;
    ui.rail.dataset.preview = 'false';
    closeDialog(ui);
    ui.host.style.display = 'none';
    if (activeUi === ui) activeUi = null;
  }

  function show(video, event) {
    if (!video.isConnected) return releaseVideo(video);
    if (video.closest('.ad-showing')) return;
    if (event && !(event.shiftKey || shiftHeld)) return;
    const r = video.getBoundingClientRect();
    if (r.width < 216 || r.height < 90 || r.bottom <= 0 || r.top >= window.innerHeight) return;
    const ui = overlays.get(video) || buildOverlay(video);
    if (activeUi && activeUi !== ui) {
      if (busy(activeUi)) return;
      dismiss(activeUi);
    }
    activeUi = ui;
    if (event) {
      // Hiding the bar fires pointerenter underneath it without cursor movement.
      // ponytail: compare CSS pixels; use device-pixel deltas if subpixel motion matters.
      const x = Math.floor(event.clientX), y = Math.floor(event.clientY);
      if (ui.pointerX === x && ui.pointerY === y) {
        if (ui.raf) {
          if (event.type === 'pointerenter') armIdle(video, ui);
          return;
        }
      }
      ui.pointerX = x;
      ui.pointerY = y;
    }
    if (!ui.raf) {
      ui.host.style.display = 'block';
      ui.raf = requestAnimationFrame(() => tick(video, ui));
    }
    armIdle(video, ui);
  }

  function dismissShown(video) {
    const ui = overlays.get(video);
    if (!ui || !ui.raf || busy(ui)) return;
    dismiss(ui);
  }

  function armIdle(video, ui) {
    clearTimeout(ui.hideTimer);
    if (shiftHeld) return; // holding the modifier pins the bar open
    ui.hideTimer = setTimeout(() => {
      if (busy(ui)) return armIdle(video, ui);
      dismiss(ui);
    }, IDLE_MS);
  }

  function hide(video) {
    const ui = overlays.get(video);
    if (!ui || (ui.dialog && shiftHeld)) return;
    clearTimeout(ui.hideTimer);
    ui.hideTimer = setTimeout(() => {
      if (busy(ui)) return armIdle(video, ui);
      dismiss(ui);
    }, 350);
  }

  // Fullscreen videos don't render children and make ordinary page controls
  // inert. Only use a modal while the user has summoned this video's bar.
  function overlayLayer(ui) {
    if (document.fullscreenElement !== ui.video) {
      closeDialog(ui);
      return ui.host;
    }
    if (!ui.dialog) {
      const dialog = ui.dialog = document.createElement('dialog');
      dialog.setAttribute('aria-label', 'Varispeed video controls');
      dialog.autofocus = true;
      dialog.addEventListener('cancel', () => dismiss(ui));
      dialog.addEventListener('pointerdown', (event) => {
        if (event.target === dialog) dismiss(ui);
      });
      ui.root.appendChild(dialog);
      dialog.appendChild(ui.wrap);
      dialog.showModal();
    }
    return ui.dialog;
  }

  function closeDialog(ui) {
    if (!ui.dialog) return;
    ui.dialog.close();
    ui.root.appendChild(ui.wrap);
    ui.dialog.remove();
    ui.dialog = null;
  }

  function mountOverlay(host) {
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen && fullscreen.tagName !== 'VIDEO' ? fullscreen : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
  }

  document.addEventListener('fullscreenchange', () => {
    for (const host of liveHosts) mountOverlay(host);
  });

  // ---------- discovery ----------
  // A video can fill its iframe while the iframe is entirely below the fold.
  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const info = managed.get(entry.target);
      if (info) info.ratio = entry.intersectionRatio;
    }
  }, { threshold: Array.from({ length: 21 }, (_, i) => i / 20) });

  function setup(video) {
    if (!video.isConnected || managed.has(video)) return;
    const controller = new AbortController();
    managed.set(video, { controller, id: ++nextVideoId, ratio: 1 });
    visibility.observe(video);
    const options = { signal: controller.signal };
    // Players (YouTube, SPA frameworks) reset playbackRate when a new source loads.
    const update = () => applySettings(video);
    for (const event of ['ratechange', 'loadedmetadata', 'durationchange', 'playing', 'pause', 'ended', 'emptied']) {
      video.addEventListener(event, update, options);
    }
    // YouTube's chrome can cover the <video> and intercept its pointer events.
    const surface = video.closest('.html5-video-player') || video;
    const surfacePoint = (e) => {
      hoveredVideo = video;
      syncShift(e);
      if (e.shiftKey || shiftHeld) show(video, e);
      else dismissShown(video);
    };
    surface.addEventListener('pointerenter', surfacePoint, options);
    surface.addEventListener('pointermove', surfacePoint, options);
    surface.addEventListener('pointerleave', () => {
      if (hoveredVideo === video) hoveredVideo = null;
      hide(video);
    }, options);
    surface.addEventListener('focusin', () => { if (keyboardInput) show(video); }, options);
    applySettings(video);
  }

  function walk(root, fn) {
    root.querySelectorAll('video').forEach(fn);
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.shadowRoot && !liveHosts.has(el)) {
        if (el.isConnected) obs.observe(el.shadowRoot, { childList: true, subtree: true });
        walk(el.shadowRoot, fn);
      }
    }
  }

  const obs = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'VIDEO') setup(n);
        else walk(n, setup);
      }
      for (const n of m.removedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'VIDEO') releaseVideo(n);
        else walk(n, releaseVideo);
      }
    }
  });

  // Playing and sound break ties without letting a thumbnail beat the main video.
  function pickVideo() {
    let best = null;
    for (const [v, info] of managed) {
      if (!v.isConnected || !info.ratio || v.closest('.ad-showing')) continue;
      if (v.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
      const r = v.getBoundingClientRect();
      const w = Math.min(r.right, window.innerWidth) - Math.max(0, r.left);
      const h = Math.min(r.bottom, window.innerHeight) - Math.max(0, r.top);
      if (w < 80 || h < 45) continue;
      const area = Math.min(w * h, r.width * r.height * info.ratio);
      const score = Math.round(area) * 4 + (v.paused || v.ended ? 0 : 2) + (v.muted || !v.volume ? 0 : 1);
      if (!best || score > best.score) best = { video: v, videoId: info.id, score };
    }
    return best;
  }

  let settingsChanged = false;
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    settingsChanged = true;
    speed = savedRate(changes[KEY].newValue);
    relay(rate());
    for (const video of managed.keys()) {
      applySettings(video);
      const ui = overlays.get(video);
      if (ui) syncSpeed(ui);
    }
  });

  // A broadcast can return only one reply. Report candidates separately so the
  // popup can compare all frames before sending commands to one frame and video.
  api.runtime.onMessage.addListener((msg, _sender, reply) => {
    const candidate = pickVideo();
    if (!candidate || !msg) return false;
    const { video: v, videoId, score } = candidate;
    if (msg.videoId != null && videoId !== msg.videoId) return false;
    const state = () => ({
      videoId, score,
      time: v.currentTime || 0,
      duration: seekable(v) ? v.duration : 0,
      live: v.duration === Infinity,
      paused: !!v.paused,
      rate: speed,
    });
    if (msg.type === 'state') {
      api.runtime.sendMessage({ type: 'state', round: msg.round, ...state() }).catch(() => {}); // Popup closed.
      return false;
    }
    if (msg.type === 'toggle') {
      if (v.paused) {
        v.play().then(() => reply(state()), () => reply({ ...state(), error: 'Press play on the video first.' }));
        return true;
      }
      v.pause();
    } else if (msg.type === 'seek' || msg.type === 'seekRel') {
      const ok = msg.type === 'seek' ? seek(v, msg.time) : skip(v, msg.seconds);
      if (!ok) return reply({ ...state(), error: 'Seeking is unavailable for this video.' });
    } else return false;
    reply(state());
  });

  (async () => {
    try {
      const r = await api.storage.local.get(KEY);
      if (!settingsChanged) speed = savedRate(r[KEY]);
    } catch (e) { /* Keep the last known rate. */ }
    if (!settingsChanged) relay(rate());
    walk(document, setup);
    if (document.documentElement) {
      obs.observe(document.documentElement, { childList: true, subtree: true });
    }
  })();
})();
