// Runs in the page's own world, so it can reach YouTube's player API.
// Content scripts live in an isolated world and cannot see page-added methods
// like #movie_player.setPlaybackRate, which is why setting video.playbackRate
// alone gets reset back to 1x on YouTube.
(() => {
  let rate;

  function apply() {
    if (rate === undefined) return;
    const p = document.querySelector('#movie_player, .html5-video-player');
    if (p && typeof p.setPlaybackRate === 'function') {
      try { p.setPlaybackRate(rate); } catch (e) { /* The isolated script also sets the video directly. */ }
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__vs !== 1) return;
    if (!Number.isFinite(e.data.rate) || e.data.rate < 0.0625 || e.data.rate > 16) return;
    rate = e.data.rate;
    apply();
  });

  // YouTube drops the rate on every SPA navigation / new source.
  window.addEventListener('yt-navigate-finish', apply, true);
  window.addEventListener('loadedmetadata', (e) => {
    if (e.target.tagName === 'VIDEO') apply();
  }, true);
})();
