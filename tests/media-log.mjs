// Records what the page's media actually did during a load, from before any
// of the page's own scripts ran.
//
// Inject MEDIA_LOG_SOURCE with Page.addScriptToEvaluateOnNewDocument BEFORE
// navigating, then read the result back with READ_MEDIA_LOG.
//
// It only watches. Whether a tab made a sound is then: was there a 'play' or
// 'playing' event, and is video.played non-empty. "Paused when we looked" is
// not the same question, and is the one the audio-blip bug could answer yes
// to while still being audible.

export const MEDIA_LOG_SOURCE = `(() => {
  if (window.__mediaLog) return;
  const events = window.__mediaLog = [];
  for (const type of ['loadstart', 'play', 'playing', 'pause', 'waiting']) {
    document.addEventListener(type, (e) => {
      if (!(e.target instanceof HTMLMediaElement)) return;
      events.push({ t: Math.round(performance.now()), type,
                    ct: +e.target.currentTime.toFixed(2) });
    }, true);
  }
})();`;

// Evaluate in the page. Returns a plain object.
export const READ_MEDIA_LOG = `(() => {
  const p = document.getElementById('movie_player');
  const v = document.querySelector('#movie_player video');
  let playedSeconds = 0;
  if (v) for (let i = 0; i < v.played.length; i++) playedSeconds += v.played.end(i) - v.played.start(i);
  return {
    mixerUi: !!document.querySelector('.ytm-controls'),
    adShowing: !!(p && p.classList.contains('ad-showing')),
    paused: v ? v.paused : null,
    playedSeconds: +playedSeconds.toFixed(2),
    events: window.__mediaLog || [],
  };
})()`;
