// YouTube Mixer - content script.
//
// Responsibilities:
//   1. Replace the native volume UI (speaker icon + hover slider) with a wide,
//      always-visible cluster: numeric 0-100 readout, a speaker icon that
//      toggles mute and shows the level, eased slider, FADE.
//   2. Run the fade.
//   3. Answer messages from the popup, and keep the UI in sync with the real
//      player state.
//
// This script never touches the <video> element. Everything about the media
// crosses into the page through the MAIN-world bridge (content/bridge.js):
// volume and mute via YouTube's own player API, for the measured reasons at
// the top of that file, plus play, pause and loop. Whether a play is ALLOWED
// is not decided here either - that is content/guard.js, which makes a new
// tab start silent.
//
// Depends on shared/slider.js (loaded first via manifest.json).

(() => {
  'use strict';

  const FADE_SECONDS = 7.5;

  let ui = null;    // { root, readout, slider, muteBtn, fadeBtn }
  let fadeTimer = null;
  let lastVideoId = null; // to notice the video changing under a running fade

  // Last state reported by the bridge. This - not video.volume - is what the
  // UI and the popup read. It is null until the bridge has found a player and
  // reported once. Until then the cluster is not mounted and the popup is told
  // the tab is not ready, because a guessed state would put a made-up volume
  // in the popup and make the first press of the speaker a no-op on a player
  // that opened muted.
  let state = null;

  const isWatchPage = () => location.pathname === '/watch';

  // ------------------------------------------------------------------ bridge
  function sendCmd(cmd) {
    document.dispatchEvent(new CustomEvent('ytm-cmd', {
      detail: JSON.stringify(cmd),
    }));
  }

  document.addEventListener('ytm-state', (e) => {
    const first = state === null;
    try {
      state = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (first) scan(); // the cluster was waiting for this
    syncUi();
  });

  function setVolume(v01) {
    sendCmd({ type: 'setVolume', value: v01 });
    // Optimistic local update so the readout tracks the hand with no
    // round-trip lag; the bridge's report confirms it a moment later.
    state.volume = Math.min(1, Math.max(0, v01));
    renderVolume();
  }

  // Everything that shows the volume, in one place, so a drag updates the
  // waves as promptly as it updates the number rather than waiting for the
  // bridge's next report.
  function renderVolume() {
    if (!ui) return;
    ui.readout.textContent = String(Math.round(state.volume * 100));
    // Only on a real change. A drag calls this every animation frame, and an
    // attribute write inside the player's subtree invalidates style each
    // time; the count only moves three times across the whole range.
    const waves = String(waveCount(state.volume));
    if (ui.muteBtn.dataset.waves !== waves) ui.muteBtn.dataset.waves = waves;
  }

  // A video is identified by the watch URL's id, deliberately NOT by the
  // element or its src: YouTube reuses one <video> across navigations and
  // swaps its source on every quality or format change.
  const currentVideoId = () => new URLSearchParams(location.search).get('v');

  // ----------------------------------------------------------------- fading
  // Driven by wall-clock elapsed time on a timer, NOT requestAnimationFrame.
  // Chrome pauses rAF entirely in hidden tabs, which froze the fade the
  // moment you switched away. A timer keeps running in a background tab, and
  // because each tick recomputes from elapsed time rather than accumulating,
  // the ramp still finishes at exactly FADE_SECONDS even if the browser
  // throttles the tick rate while the tab is in the background.
  function startFade() {
    // FADE is a toggle: a second press mid-fade stops the ramp, leaving the
    // volume wherever it is at that moment.
    if (fadeTimer !== null) {
      cancelFade();
      syncUi();
      return;
    }
    const from = state.volume;
    if (from <= 0) return;
    const t0 = Date.now();
    fadeTimer = setInterval(() => {
      const p = Math.min(1, (Date.now() - t0) / (FADE_SECONDS * 1000));
      setVolume(from * (1 - p));
      if (p >= 1) {
        cancelFade();
        setVolume(0);
        syncUi();
      }
    }, 50);
  }

  function cancelFade() {
    if (fadeTimer !== null) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
  }

  // ------------------------------------------------- keeping the bar awake
  // The control bar hides on idle, and YouTube's idle timer is fed by
  // mousemove. The mixer slider takes pointer capture and calls
  // preventDefault() on pointerdown, which by spec suppresses the
  // compatibility mouse events for that pointer - so during a slow, careful
  // drag YouTube sees no activity at all and fades the bar out from under the
  // hand that is using it.
  //
  // Rather than fight the fade in CSS (which would leave YouTube's own state
  // machine believing it had hidden the bar, and the cursor hidden with it),
  // keep resetting the timer for as long as the hand is down. The player's
  // own wakeUpControls() does it, through the bridge, since only the MAIN
  // world can reach the player object.
  //
  // On release the timer is left to run out normally, so the bar goes back to
  // behaving exactly as YouTube's does. Nothing is pinned open.
  let awakeTimer = null;

  function holdBarOpen(held) {
    if (held) {
      if (awakeTimer !== null) return;
      sendCmd({ type: 'wakeControls' });
      // The slider answers every hold with a release, including when it is
      // torn out of the document mid-drag. This tick checks a DIFFERENT
      // thing: that the cluster is still on the page at all. A timer that
      // pins the control bar open for the life of the tab is the one failure
      // here with no way back for the user, so it is bounded by something
      // this side of the callback rather than only by the callback arriving.
      awakeTimer = setInterval(() => {
        if (!ui || !ui.root.isConnected) {
          holdBarOpen(false);
          return;
        }
        sendCmd({ type: 'wakeControls' });
      }, 500);
    } else if (awakeTimer !== null) {
      clearInterval(awakeTimer);
      awakeTimer = null;
      // One last wake on release, so the countdown restarts from the moment
      // the hand came off rather than from the last interval tick.
      sendCmd({ type: 'wakeControls' });
    }
  }

  // --------------------------------------------------------------------- UI
  function makeButton(cls, label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ytm-btn ' + cls;
    b.textContent = label;
    // Keep the player from reacting to our button presses.
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  // The speaker: a mute toggle whose three waves also read out roughly how
  // loud the track is. Volume and mute stay independent - the waves show the
  // volume the track will return to, so muting does not pretend the volume
  // moved.
  const SPEAKER_SVG =
    '<svg class="ytm-speaker-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path class="ytm-speaker-cone" d="M3.5 9h3.6L12 4.8v14.4L7.1 15H3.5z"/>' +
    '<path class="ytm-wave ytm-wave-1" d="M14.4 9.6a3.4 3.4 0 0 1 0 4.8"/>' +
    '<path class="ytm-wave ytm-wave-2" d="M16.8 7.2a6.8 6.8 0 0 1 0 9.6"/>' +
    '<path class="ytm-wave ytm-wave-3" d="M19.2 4.8a10.2 10.2 0 0 1 0 14.4"/>' +
    // The cut is drawn first, in the pill's own colour and wider than the
    // slash, so the white slash reads across the white cone instead of
    // vanishing into it for its middle third.
    '<path class="ytm-speaker-slash-cut" d="M4.5 19.5 19.5 4.5"/>' +
    '<path class="ytm-speaker-slash" d="M4.5 19.5 19.5 4.5"/>' +
    '</svg>';

  function makeSpeakerButton(onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ytm-btn ytm-speaker';
    b.setAttribute('aria-label', 'Mute');
    // Static markup we author here, with no interpolation of anything from
    // the page - so there is nothing for a page value to inject into.
    b.innerHTML = SPEAKER_SVG;
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  // How many waves are lit. Thirds of the range, so the icon reads at a
  // glance rather than needing the number next to it.
  function waveCount(volume01) {
    if (volume01 <= 0) return 0;
    if (volume01 < 1 / 3) return 1;
    if (volume01 < 2 / 3) return 2;
    return 3;
  }

  function buildUi() {
    const root = document.createElement('div');
    root.className = 'ytm-controls';

    // Numeric 0-100 readout - the exact level the icon only approximates.
    const readout = document.createElement('span');
    readout.className = 'ytm-readout';
    readout.textContent = '0';

    // Wide, always-visible eased slider - replaces the native volume slider.
    const slider = createMixerSlider({
      onInput(v) {
        cancelFade(); // hand on the fader overrides an in-flight fade
        setVolume(v);
      },
      onHold: holdBarOpen,
    });
    slider.el.classList.add('ytm-slider');

    // The speaker is the mute toggle. It sits immediately left of the fader,
    // where a speaker belongs, and its waves track the volume.
    const muteBtn = makeSpeakerButton(() => {
      sendCmd({ type: 'setMuted', muted: !state.muted });
    });
    const fadeBtn = makeButton('ytm-fade', 'FADE', startFade);

    root.append(readout, muteBtn, slider.el, fadeBtn);
    ui = { root, readout, slider, muteBtn, fadeBtn };
  }

  function mountUi() {
    const left = document.querySelector('#movie_player .ytp-left-controls');
    if (!left) return;
    if (ui && left.contains(ui.root)) return;
    if (!ui) buildUi();
    // Sit exactly where the native volume UI (hidden via CSS) used to be.
    const volumeArea = left.querySelector('.ytp-volume-area');
    if (volumeArea) {
      volumeArea.insertAdjacentElement('afterend', ui.root);
    } else {
      left.appendChild(ui.root);
    }
    syncUi();
  }

  // Reflect the real player state, whoever changed it: us, the popup,
  // YouTube itself, or a keyboard shortcut.
  function syncUi() {
    if (!ui) return;
    renderVolume();
    ui.slider.setValue(state.volume);
    // The waves carry the volume and .ytm-muted does the hiding, in CSS.
    // Mute therefore never overwrites the volume the icon is showing, so
    // unmuting cannot forget to put the right number of waves back.
    ui.root.classList.toggle('ytm-muted', state.muted);
    // aria-pressed carries the state, so the label stays fixed: a label that
    // changed as well would have a screen reader announce the state twice,
    // and in words that contradict the pressed flag. title is for the mouse,
    // which lost the affordance the literal word MUTE used to give it.
    ui.muteBtn.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
    ui.muteBtn.title = state.muted ? 'Unmute' : 'Mute';
  }

  // ---------------------------------------------------------- page watching
  // YouTube is a SPA: the player and video element appear late and get
  // rebuilt on navigation. Watch the DOM (rAF-debounced) and re-scan.
  let scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scan();
    });
  }

  function scan() {
    if (!isWatchPage() || !state) return;
    mountUi();
  }

  new MutationObserver(scheduleScan)
    .observe(document.documentElement, { childList: true, subtree: true });

  window.addEventListener('yt-navigate-finish', () => {
    // A fade belongs to the video it was started on. Left running across a
    // navigation it would ramp the next track to zero, and YouTube remembers
    // the volume.
    const id = currentVideoId();
    if (id !== lastVideoId) {
      lastVideoId = id;
      cancelFade();
    }
    scan();
    // Part of the layout stabilisation: every watch tab starts from the same
    // scroll position, so the player sits at the same viewport height.
    if (isWatchPage()) window.scrollTo(0, 0);
  });

  scan();

  // -------------------------------------------------------- popup messaging
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!isWatchPage() || !state) {
      sendResponse({ ok: false });
      return;
    }
    switch (msg.type) {
      case 'getState':
        sendResponse({
          ok: true,
          title: document.title.replace(/ - YouTube$/, ''),
          videoId: currentVideoId(),
          volume: state.volume,
          muted: state.muted,
          paused: state.paused,
          fading: fadeTimer !== null,
        });
        break;
      case 'setVolume':
        cancelFade();
        setVolume(msg.value);
        sendResponse({ ok: true });
        break;
      case 'toggleMute':
        sendCmd({ type: 'setMuted', muted: !state.muted });
        sendResponse({ ok: true });
        break;
      case 'togglePlay':
        if (state.paused) {
          // Two commands, in this order: the guard (content/guard.js) has to
          // hear that a human asked before the bridge asks the player.
          sendCmd({ type: 'approvePlay' });
          sendCmd({ type: 'play' });
        } else {
          sendCmd({ type: 'pause' });
        }
        sendResponse({ ok: true });
        break;
      case 'fadeOut':
        startFade();
        sendResponse({ ok: true });
        break;
      default:
        sendResponse({ ok: false });
    }
  });
})();
