// YouTube Mixer - MAIN-world bridge.
//
// WHY THIS EXISTS (measured, not assumed):
//
// YouTube's player keeps its own user-volume value (0-100) and writes the
// <video> element's volume itself, applying per-video loudness normalisation
// on the way:  video.volume = userVolume/100 * normFactor.  Measured factors
// ranged from 1.0 on quiet tracks to 0.60 on a loud orchestral one.
//
// Two consequences, both confirmed in the browser:
//   1. Writing video.volume directly only holds until the player next
//      rebuilds its state (a quality or format switch mid-playback). It then
//      re-applies its own value and wipes the user's setting - the
//      "snaps back at a random moment" bug.
//   2. video.volume is NOT the user's volume. Reading it back and re-applying
//      it as if it were multiplies by normFactor every cycle, decaying the
//      volume geometrically until integer rounding pins it near 2 - the
//      "slowly drags itself down" bug.
//
// So: the player API is the single source of truth for volume and mute, and
// nothing writes video.volume directly. Content scripts run in an isolated
// world and cannot reach the player object, so this script runs in the MAIN
// world and relays commands and state across the boundary using DOM events
// with JSON string payloads (only primitives cross reliably).
//
// Protocol
//   in :  'ytm-cmd'   detail = {"type":"setVolume","value":0..1}
//                            | {"type":"setMuted","muted":bool}
//                            | {"type":"play"} | {"type":"pause"}
//                            | {"type":"wakeControls"}
//         ({"type":"approvePlay"} travels on the same event and is for
//          content/guard.js; this file ignores it.)
//   out:  'ytm-state' detail = {"volume":0..1,"muted":bool,"paused":bool,
//                               "api":bool}
//         where volume is USER volume, not the normalised element value.

(() => {
  'use strict';

  let wakeJitter = 1; // see 'wakeControls' below

  const player = () => document.getElementById('movie_player');
  const media = () => document.querySelector('#movie_player video');
  const hasApi = (p) =>
    !!p && typeof p.getVolume === 'function' && typeof p.setVolume === 'function';

  function readState() {
    const p = player();
    const v = media();
    if (!v) return null;
    if (hasApi(p)) {
      return {
        volume: Math.min(1, Math.max(0, p.getVolume() / 100)),
        muted: typeof p.isMuted === 'function' ? p.isMuted() : v.muted,
        paused: v.paused,
        api: true,
      };
    }
    // No player API (YouTube markup change): degrade to the raw element
    // rather than breaking outright. The snap-back returns, but controls work.
    return { volume: v.volume, muted: v.muted, paused: v.paused, api: false };
  }

  // How every watch-page track starts, apart from silent (content/guard.js):
  // looping, and at the lowest video quality.
  //
  // Loop is re-asserted on every tick because YouTube clears .loop when it
  // rebuilds player state.
  //
  // Quality is set ONCE per video, so a quality picked by hand afterwards
  // stands until the next video. These tabs are a mixing desk, not a screen:
  // the picture is spare work for a slow machine, and the default stream
  // measured here was 1080p AV1. The audio does not get worse for it -
  // measured at every level from 1080p down to 144p, the audio stream stayed
  // the same one (opus, itag 251).
  //
  // The player writes this choice into YouTube's own stored quality
  // preference, so it applies from the first byte of the next load - and it
  // outlives the extension: with the extension removed, YouTube stays at this
  // quality until a quality is picked by hand.
  const START_QUALITY = 'tiny'; // YouTube's name for 144p
  let qualitySetFor = null;

  function startState() {
    if (location.pathname !== '/watch') return;
    const v = media();
    if (v && !v.loop) v.loop = true;
    const p = player();
    const id = new URLSearchParams(location.search).get('v');
    if (id !== qualitySetFor && p && typeof p.setPlaybackQualityRange === 'function') {
      p.setPlaybackQualityRange(START_QUALITY, START_QUALITY);
      qualitySetFor = id;
    }
  }

  let lastJson = '';
  function report(force) {
    const state = readState();
    if (!state) return;
    const json = JSON.stringify(state);
    if (!force && json === lastJson) return;
    lastJson = json;
    document.dispatchEvent(new CustomEvent('ytm-state', { detail: json }));
  }

  document.addEventListener('ytm-cmd', (e) => {
    let cmd;
    try {
      cmd = JSON.parse(e.detail);
    } catch {
      return;
    }
    const p = player();
    const v = media();
    if (!v) return;

    switch (cmd.type) {
      case 'setVolume': {
        const pct = Math.round(Math.min(1, Math.max(0, cmd.value)) * 100);
        if (hasApi(p)) {
          p.setVolume(pct);
        } else {
          v.volume = pct / 100;
        }
        break;
      }
      case 'setMuted':
        if (hasApi(p) && typeof p.mute === 'function' && typeof p.unMute === 'function') {
          cmd.muted ? p.mute() : p.unMute();
        } else {
          v.muted = !!cmd.muted;
        }
        break;
      case 'play':
        if (p && typeof p.playVideo === 'function') p.playVideo();
        else v.play().catch(() => {});
        break;
      case 'pause':
        if (p && typeof p.pauseVideo === 'function') p.pauseVideo();
        else v.pause();
        break;
      // Reset the control bar's idle countdown. Needed because the mixer
      // slider takes pointer capture and preventDefault()s pointerdown, which
      // suppresses the compatibility mouse events YouTube's timer feeds on -
      // so a slow, deliberate drag looks like an idle player and the bar
      // fades out under the hand using it.
      //
      // The player's own method is used where it exists, because a synthetic
      // mousemove only counts if the coordinates CHANGED: during a drag the
      // pointer sits on the same control, so repeated identical events are
      // read as no movement and ignored. Measured, not assumed. The fallback
      // therefore jitters by a pixel, which is enough to register.
      case 'wakeControls': {
        if (p && typeof p.wakeUpControls === 'function') {
          p.wakeUpControls();
        } else if (p) {
          const r = p.getBoundingClientRect();
          // A plain alternating toggle, NOT anything derived from the clock:
          // the caller ticks every 500 ms, so Date.now() parity is identical
          // on every tick and a sign picked from it never actually flips.
          wakeJitter = -wakeJitter;
          p.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true, cancelable: true, view: window,
            clientX: Math.round(r.left + r.width / 2) + wakeJitter,
            clientY: Math.round(r.top + r.height / 2),
          }));
        }
        return; // nothing about the media changed; no report needed
      }
      default:
        return;
    }
    report(true);
  });

  // Poll rather than bind listeners to a <video> that YouTube swaps out: two
  // property reads on a 250 ms tick, deduplicated so only real changes cross
  // the boundary. This is what keeps the UI honest when YouTube changes
  // volume itself (its own slider, keyboard shortcuts, a state rebuild).
  //
  setInterval(() => {
    startState();
    report(false);
  }, 250);
  report(true);
})();
