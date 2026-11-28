// YouTube Mixer - play guard. MAIN world, injected at document_start.
//
// One job: decide whether a play is allowed, and refuse it if not. This is
// what makes a new tab silent.
//
// WHY IT REFUSES RATHER THAN PAUSES (measured, not assumed):
//
// The extension used to wait for the 'play' event and then call pause(). Audio
// is rendered off the main thread, and the pause had to queue behind YouTube's
// own startup work on it, so sound came out first - seconds of it on a slow
// machine. The numbers are in README.md, "Silent start".
//
// A refusal has no queue to wait in. This script runs before any of the page's
// own, replaces HTMLMediaElement.prototype.play, and answers a play nobody
// asked for the way Chrome's own autoplay policy does: a promise rejected with
// NotAllowedError. YouTube already has to cope with Chrome saying that, and
// responds by showing its thumbnail and large play button. Playback never
// begins, so there is nothing to hear and nothing to stop.
//
// Scope is /watch only. Anywhere else on youtube.com a play passes through.
//
// Protocol (shared with bridge.js, which ignores this one):
//   in :  'ytm-cmd'  detail = {"type":"approvePlay"}   the popup asked to play

(() => {
  'use strict';

  // How long after a press is RELEASED a play still counts as that press.
  // The clock starts at release, not at press, because YouTube plays from its
  // click handler: a hand that holds the button for a second and a half is
  // still asking. It is bounded at all because a signed-out session retries
  // play() by itself for adverts, and an open-ended approval would let a press
  // on the settings gear sanction one of those some seconds later.
  const ARMED_AFTER_RELEASE_MS = 2000;

  // One video at a time, never a set: coming back to a track that was playing
  // earlier starts refused, like any other new load.
  let armedId = null;    // a human has just asked for this video
  let armedUntil = 0;    // Infinity while the button is still down
  let approvedId = null; // this video is playing with a human's say-so

  const videoId = () => (location.pathname === '/watch'
    ? new URLSearchParams(location.search).get('v')
    : null);

  function arm(until) {
    armedId = videoId();
    armedUntil = until;
  }

  // The current video id, having first forgotten any approval that belonged
  // to a different one.
  function currentId() {
    const id = videoId();
    if (approvedId !== id) approvedId = null;
    if (armedId !== id) armedId = null;
    return id;
  }

  const allowed = (id) =>
    approvedId === id || (armedId === id && performance.now() <= armedUntil);

  // ---------------------------------------------------------------- asking
  // The mixer's own cluster sits inside the player. Setting a level is not
  // asking to play, so it does not count.
  addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    if (e.target.closest('.ytm-controls')) return;
    if (e.target.closest('#movie_player')) arm(Infinity);
  }, true);

  const released = () => {
    if (armedUntil === Infinity) armedUntil = performance.now() + ARMED_AFTER_RELEASE_MS;
  };
  addEventListener('pointerup', released, true);
  addEventListener('pointercancel', released, true);

  addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    if (e.key !== ' ' && e.key !== 'k' && e.key !== 'K') return;
    // Typing a space into the search box or a comment is not asking to play.
    const t = e.target;
    if (t instanceof Element && (t.isContentEditable || t.closest('input, textarea'))) return;
    arm(performance.now() + ARMED_AFTER_RELEASE_MS);
  }, true);

  document.addEventListener('ytm-cmd', (e) => {
    let cmd;
    try {
      cmd = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (cmd.type === 'approvePlay') arm(performance.now() + ARMED_AFTER_RELEASE_MS);
  });

  // --------------------------------------------------------------- deciding
  const realPlay = HTMLMediaElement.prototype.play;

  HTMLMediaElement.prototype.play = function play() {
    const id = currentId();
    if (id === null) return realPlay.apply(this, arguments);

    if (!allowed(id)) {
      return Promise.reject(new DOMException(
        "play() failed because the user didn't interact with the document first.",
        'NotAllowedError'));
    }

    // Approved from the moment it is let through, not from when it resolves:
    // YouTube swaps the stream under a pending play (a quality or format
    // change), which aborts that promise, and then calls play() again. On a
    // slow load that second call can arrive long after the press.
    approvedId = id;
    const playing = realPlay.apply(this, arguments);
    // Unless Chrome's own autoplay policy says no - a popup play in a tab
    // nobody has clicked. Leaving that approved would let one of YouTube's
    // later retries start out loud the moment the tab gained activation from
    // some unrelated touch.
    playing.catch((err) => {
      if (err && err.name === 'NotAllowedError' && approvedId === id) {
        approvedId = null;
        armedId = null;
      }
    });
    return playing;
  };

  // Backstop for playback that never calls play(): an autoplay attribute, or
  // media carried into /watch already running. None of these has been seen to
  // happen. It is the old pause-after-the-fact, so it can leak a moment of
  // sound - which is why it is the backstop and not the guard, and why
  // tests/silent-load.mjs fails on any 'play' event at all rather than
  // accepting a tab that this had to rescue.
  document.addEventListener('play', (e) => {
    if (!(e.target instanceof HTMLMediaElement)) return;
    const id = currentId();
    if (id !== null && !allowed(id)) e.target.pause();
  }, true);
})();
