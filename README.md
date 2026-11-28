# YouTube Mixer

Chrome extension (Manifest V3) that turns open YouTube tabs into a live audio
mixing desk for tabletop games: a wide, always-visible, eased volume slider in
every player, plus a popup that controls all open tracks at once.

Vanilla JS, no build step, no external dependencies. Store-compatible (MV3, no
remote code).

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder (the one with `manifest.json`).
4. Reload any YouTube tabs that were already open - content scripts only
   inject into pages loaded after install.

## What it does

In every `youtube.com/watch` player:

- The native speaker icon + hover volume slider are removed. In their place,
  inline in the bottom control bar: a **0–100 numeric readout**, a **speaker
  icon** that toggles mute, a **wide slider** that is always expanded, and a
  **FADE** button (7.5-second ramp to zero).
- The speaker's **three wave lines** light a third of the volume range at a
  time (1 wave up to 33, 2 up to 66, 3 above), and pulse outward in a
  staggered loop. Muting hides all three and shows a slash; it never touches
  the volume, so unmuting restores exactly the waves it hid. The pulse is
  disabled under `prefers-reduced-motion`.
- The control bar auto-hides on idle exactly as normal YouTube does; while
  visible, the mixer slider is always expanded (never hover-to-expand).
- Every video starts **silent**, with **looping on**, at the **lowest video
  quality** (144p). Silent means the play is refused before it begins, not
  paused after - see "Silent start" below. It is keyed on the watch URL's
  video id, so a routine quality switch mid-playback is not mistaken for a new
  video. It is deliberately **not** muted: a refused play is what keeps a new
  tab silent, and forcing mute on top of it just cost an unmute per tab.
- **Volume and mute go through YouTube's own player API** (`setVolume`,
  `mute`/`unMute`), never by writing `video.volume`. This is load-bearing, and
  the reasons are measured rather than assumed - see "Volume architecture"
  below. Because content scripts run in an isolated world and cannot reach the
  player object, everything about the media - volume, mute, play, pause, loop
  and quality - crosses into the page through a MAIN-world bridge
  (`content/bridge.js`), which also reports state back so the UI tracks changes
  YouTube makes itself.

Slider feel (same in player and popup):

- **Click** anywhere on the track: volume jumps there immediately.
- **While the handle is held**, the control bar is kept awake. The slider takes
  pointer capture and calls `preventDefault()` on `pointerdown`, which by spec
  suppresses the compatibility mouse events for that pointer - so a slow,
  careful drag looked completely idle to YouTube and the bar faded out from
  under the hand using it. The fix calls the player's own `wakeUpControls()`
  every 500 ms through the bridge, and stops on release, so the bar goes back
  to hiding on YouTube's own schedule rather than being pinned open. A
  synthetic `mousemove` was measured as the alternative and only counts when
  the coordinates change, which during a drag on one control they do not.
- **Drag** the handle: heavily damped follow - the displayed value eases
  toward the pointer each animation frame (`displayed += (target − displayed)
  × k`, time-constant ≈ 0.45 s), and the real volume follows the eased value.
  It trails the hand, smooths jitter, and settles within ~1.5 s of the hand
  stopping. The easing never travels past the point where you released.

The popup (toolbar icon) lists every live YouTube watch tab - discarded
("sleeping") tabs are filtered out - with thumbnail, title, play/pause, the
same eased slider, readout, MUTE and FADE - the popup deliberately still uses
a text MUTE button rather than the player's speaker icon, because a row of
tabs reads better with labels than with repeated glyphs. Clicking a
title/thumbnail focuses
that tab. State polls every 400 ms while the popup is open.

## Layout-shift diagnosis

**The rule: a settled page looks exactly as it does without the extension,
apart from the mixer in the control bar.** Everything below only changes what
happens on the way there. A slowed load showed four things moving under the
pointer, each fixed separately:

1. **The placeholder page.** YouTube paints a placeholder first, with the
   player already in it, and swaps in the real layout seconds later at a
   different position and size. Fix (`content/stabilize.css`): put the
   placeholder's player where the real layout will put it. The real sizes are
   worked out by YouTube's script, so the stylesheet repeats that arithmetic,
   read off the settled page across window sizes (`cw` is the page width
   without the scrollbar, `sb` the scrollbar's width):

   | | |
   |---|---|
   | recommendations column, at least | `max(320, 0.275 * (cw - sb))` |
   | recommendations column, at most | `min(700, 0.35 * (cw - sb))` |
   | player width | the smaller of `cw - 48 - column minimum` and `(window height - 116) * 16/9`, never under 640 |
   | column, when the height capped the player | grows into the spare width, up to its maximum; what is still spare is split either side |
   | player top-left | 16 px in (plus that half share), 68 px down |
   | under 1000 px wide | one column, player edge to edge, height `min(cw * 9/16, window height - 169)` |

   Every rule is tied to the placeholder element, which YouTube removes, so
   none of it can touch a settled page.
2. **The scrollbar.** The placeholder has none and the real page does, so
   everything moves sideways when it arrives. Fix: show the scrollbar while
   the placeholder is up. (`scrollbar-gutter` was tried first and made the
   settled layout a few pixels wrong: YouTube's script read the page as full
   width, and with nothing resizing it never read again.)
3. **The mixer's own width.** The cluster used to take whatever room was free
   in the bar, so each button YouTube added late squeezed it and slid the
   handle sideways. Fix (`content/content.css`): its width comes from the
   bar's width alone.
4. **The mixer arriving.** Mounting it pushed the time display aside. Fix: the
   emptied native volume area holds the cluster's place until it mounts.

The content script also scrolls to the top on `yt-navigate-finish`, so tabs
restored or navigated in-app do not settle at different scroll positions.

**Not fixed, and not fixable from a stylesheet: a video that is not 16:9.**
YouTube resizes the player once it knows the video's shape, which the
placeholder cannot know in advance. An earlier version locked the player box
to 16:9 to stop that; YouTube's layout moved on, the lock left the title and
buttons drawn over the bottom of square videos, and it is gone.

(The extension deliberately does not hide or block any YouTube ads or promos -
doing so would breach Chrome Web Store policy.)

## Checking it still works

```
.\scripts\test-rig.ps1 -Headed
node tests/regression.mjs
node tests/silent-load.mjs
node tests/layout-stable.mjs
```

That is the gate for this extension. Between them the suites carry one
case per bug that ever reached a user, drive a real browser with real mouse
input, and exit non-zero on failure. `-Headed` is required (the fade case
disables `requestAnimationFrame`, and the suites need real mouse events); the
window is parked off-screen and the audio is muted, so it neither appears nor
makes a sound.

`silent-load.mjs` is separate because it asks a different question, under
different conditions: does a tab make any sound while it LOADS, with the main
thread slowed to imitate a slow machine. `regression.mjs` reads the start
state after the page has settled, and passed throughout the bug that suite
exists for.

`layout-stable.mjs` asks whether anything moves while a page loads: the
player, the mixer and the time display must only ever be seen where they
settle. It is also the alarm for YouTube changing the layout arithmetic that
`stabilize.css` repeats. It cannot check that a settled page matches YouTube
without the extension; its header says how to compare by hand.

**One path no suite can test: a tab loaded in the background, switched
to, then played.** The rig's window is hidden, and in that state Chrome
freezes each tab's `visibilityState` at whatever it was created with
(`/json/activate`, `Target.activateTarget`, `Page.bringToFront` and moving or
minimising the window all leave it unchanged) and delivers no mouse input to a
hidden tab. Check that one by hand in a real window before a release.

It runs against a deliberately loud, loudness-normalised track. On a quiet track
YouTube's normalisation factor is 1.0 and the volume bugs below are invisible,
so a suite that used one would pass while broken.

Sign in once first, so tests are not disrupted by preroll ads:
`scripts/test-rig.ps1 -SignIn`.

## Releasing to the store

**Bump `version` in `manifest.json` before packaging.** The Chrome Web Store
refuses any upload whose version is not strictly greater than the published
one. This has already cost a release: the store served 1.0.2 from 31 July 2026,
and the volume-ratchet and fade fixes were built on 17 August under that *same*
version number, so the fixed build could not be uploaded at all - the store had
1.0.2 already. The fixes sat unshippable until the bump to 1.0.3. Check the
live version before assuming an upload will be accepted.

Then:

```
.\scripts\package.ps1
```

It reads the version from `manifest.json`, so the filename can never disagree
with the contents, and writes `youtube-mixer-v<version>.zip` in the repo root.
It refuses to overwrite an existing zip of the same version unless you pass
`-Force`, because silently replacing one is how an uploaded artifact stops
matching the one that was tested.

What ships is an **allowlist** - `manifest.json` plus `content/`, `icons/`,
`popup/`, `shared/` - not an exclusion list, so a new file added to the repo
later stays out of the package by default rather than shipping because nobody
remembered to exclude it. `README.md`, `store/`, `tests/` and `scripts/` are
therefore never in the zip.

**Ship a chapter as one version, not one version per change.** The store gives
an item a single draft slot and a pending review occupies it, so a second
submission has to wait for the first to clear - and review runs hours to
overnight. 1.0.4 and 1.0.5 were two halves of one evening's work; the first
sat in the queue for 11 hours blocking the second and was withdrawn so the
combined 1.0.5 could take the slot. The mechanism and the withdrawal guard
live in `store-publisher`, which is their canonical home.

The item id, publisher id and dashboard URL are recorded in this machine's
store-publisher config (`~/.claude/state/store-publisher/config.json`), which is
their canonical home; they are deliberately not restated here. Visibility is
Private (named trusted testers), set on the dashboard and inherited by every
update - an update cannot widen the audience.

## Volume architecture (why it does not touch `video.volume`)

The obvious implementation - set `video.volume` on the HTML5 element - is
wrong, in two ways that only show up minutes into real use. Both were measured
in a scripted browser, not guessed:

YouTube's player holds its own user-volume value (0–100) and writes the
element's volume itself, applying **per-video loudness normalisation** as it
goes:

```
video.volume = userVolume / 100 × normFactor
```

Measured `normFactor`: 1.0 on two quiet tracks, 0.60 on a loud orchestral one.
So `video.volume` is not the user's volume, and the player considers itself the
owner of that property. Hence:

1. **Writes get wiped.** Setting `video.volume` directly holds only until the
   player next rebuilds its state - a quality or stream-format switch during
   playback. It then re-applies its own value, undoing your setting at a moment
   that feels random. Confirmed: a directly-written `0.64` survived 8 s of
   playback, then snapped to `0.3` the instant a quality change landed.
2. **Reads ratchet.** Reading `video.volume` back and re-applying it as if it
   were user volume multiplies by `normFactor` every cycle. With a 0.8166
   factor: `0.64 → 0.52 → 0.42 → 0.34 …`, decaying geometrically and settling
   at **2**, where integer rounding becomes a fixed point (push 2 → 0.0163 →
   rounds back to 2).

The fix is to make the player API the single source of truth: `setVolume` and
`getVolume` for volume, `mute`/`unMute`/`isMuted` for mute, and nothing writing
`video.volume` at all. The stored state then always agrees with what you chose,
so a state rebuild re-applies *your* value, and no read-back loop exists.

The 0–100 readout shows the **user volume** (what `getVolume` returns), not
`video.volume × 100`. On a loudness-normalised track those differ: 70 on the
readout is `0.42` on the element, and 70 is the honest number.

Loudness normalisation is left switched on deliberately, since it is what
YouTube users expect and it keeps layered tracks roughly balanced.

## Silent start (why it refuses the play)

The obvious implementation - wait for the `play` event, then `pause()` - lets
sound out first. Audio is rendered off the page's main thread; the pause has to
queue on it behind YouTube's own startup work. Measured 2026-11-28 on Chrome
158, signed in to Premium, with the main thread throttled
(`Emulation.setCPUThrottlingRate`) and `video.played` read afterwards, two
videos per row:

| Main thread | Played before the pause landed |
| --- | --- |
| x1 | 0.12 s, 0.16 s |
| x4 | 1.89 s, 2.19 s |
| x8 | 3.73 s, 3.44 s |

Signed out it was worse: the advert system retries `play()` by itself (seen at
about 11 s and 28 s after load), and each retry was another burst.

So `content/guard.js` runs in the MAIN world at `document_start`, before any
of the page's scripts, and replaces `HTMLMediaElement.prototype.play`. A call
nobody asked for is answered the way Chrome's own autoplay policy answers it:
a promise rejected with `NotAllowedError`. The decision is made inside the
call, so there is no queue, and playback never begins. YouTube already has to
handle Chrome saying this, and shows its thumbnail and large play button. The
control bar stays up in that state and the fader works, so a level can be set
before anything has played.

Who counts as having asked:

- A press inside the player, from the moment it goes down until two seconds
  after it comes up. The clock starts at the release because YouTube plays
  from its click handler (measured 11 ms after the press): timing from the
  press refuses anyone who holds the button, which on a slow machine is most
  people. The mixer's own cluster does not count - setting a level is not
  asking to play.
- Space or K, unless typed into a text field.
- The popup, which sends `approvePlay` ahead of `play`.

Once a video has been let through it stays approved, so quality switches and
stall recoveries replay freely. Approval is one slot, not a list: going back
to a track that was playing earlier starts refused.

## Start quality

Every video is set to 144p once, as it loads, through the player's own
`setPlaybackQualityRange`. A quality picked by hand afterwards stands until the
next video. The default stream measured on the test track was 1080p AV1, which
is real decoding work on a slow machine for a picture nobody is watching.

The audio is not affected. Measured at 1080p, 480p, 360p, 240p and 144p, the
audio stream was the same one throughout (opus, itag 251).

The player writes this choice into YouTube's own stored quality preference
(`yt-player-quality` in the site's local storage). That is why it applies from
the first byte of the next load, and it also means it **outlives the
extension**: with the extension removed, YouTube stays at 144p in that browser
profile until a quality is picked by hand.

Worth switching off by hand as well: **Ambient mode**, in the player's settings
menu. It redraws the video behind the player continuously, and YouTube
remembers the choice.

## What the extension itself costs

Next to nothing, measured: across a 25 s page load in which the main thread
was busy for 8 to 10 s, the extension's scripts accounted for 6 to 14 ms. A
slow watch page is YouTube's own code. There is nothing worth optimising in
the extension's polling or its DOM observer, and making either cleverer would
be regression risk for no gain.

## Fragile YouTube selectors

YouTube's markup changes without notice. If something stops working, these
are the assumptions to re-check (in `content/`):

| Selector / hook | Used for |
| --- | --- |
| `HTMLMediaElement.prototype.play` | the silent start. Not YouTube's, but everything depends on YouTube starting playback through it and on taking a `NotAllowedError` calmly. `tests/silent-load.mjs` fails if either stops being true |
| `#movie_player video` | the video element, in the bridge |
| `#movie_player` API: `setPlaybackQualityRange` | the start quality. If it disappears, videos simply load at YouTube's default |
| `#movie_player .ytp-left-controls` | where the mixer cluster mounts |
| `.ytp-volume-area`, `.ytp-mute-button`, `.ytp-volume-panel` | native volume UI to hide / insertion point |
| `.ytp-time-display`, `.ytp-chapter-container` | re-centring native controls in the flex row |
| `yt-navigate-finish` event | SPA navigation hook |
| `#player.skeleton.flexy`, `#player-wrap`, `#player-api`, `#player-placeholder` | YouTube's placeholder page, restyled to match the real layout. If these are renamed the load jumps again and nothing else breaks |
| `.ytp-chrome-bottom` | the control bar; made a size container so the mixer's width follows it |
| `#movie_player` API: `getVolume`, `setVolume`, `mute`, `unMute`, `isMuted`, `playVideo`, `pauseVideo` | all volume/mute control and state, via the bridge. If these disappear the bridge falls back to the raw element, which works but brings the snap-back back |
| `#movie_player` API: `wakeUpControls` | keeping the control bar up during a fader drag. If it disappears the bridge falls back to a jittered synthetic `mousemove`, which is what YouTube's idle timer listens for anyway |
| `ytp-autohide` class on `#movie_player` | read by the test suite to tell whether the bar is up; also the hook for the CSS grace period |

## Other assumptions / limitations

- Desktop `www.youtube.com` only (not `m.youtube.com` or `music.youtube.com`).
- **Only watch pages are guarded.** A channel page's trailer, a Short, or a
  hover preview plays as YouTube intends.
- **A play asked for from outside the page is refused**: a hardware media key,
  the OS media overlay, or picture-in-picture controls. They ask YouTube to
  play with no gesture on the page, which looks exactly like autoplay. Press
  play in the tab or the popup instead.
- **Chrome autoplay policy:** pressing play *from the popup* on a tab you have
  never clicked inside can be rejected by Chrome for unmuted media. YouTube's
  high media-engagement score usually allows it; if a tab refuses, click once
  anywhere in that tab. **This got more likely when videos stopped starting
  muted**, because Chrome permits muted playback unconditionally and a muted
  tab therefore never met this policy at all. The rejection is silent at every
  layer - `playVideo()` returns nothing and the element fallback swallows the
  promise - so it shows up as the popup's play button simply not changing. The
  test rig cannot catch it either: it launches with
  `--autoplay-policy=no-user-gesture-required`, which disables the policy.
- The fade is a linear volume ramp over 7.5 s. Pressing FADE again mid-fade
  stops the ramp, leaving the volume where it is; touching the slider (or
  setting volume from the popup) also cancels an in-flight fade.
- The fade is driven by a **wall-clock timer, not `requestAnimationFrame`**.
  Chrome pauses rAF completely in hidden tabs, which froze a fade the moment
  you switched tabs. Each tick recomputes from elapsed time rather than
  accumulating, so the ramp still ends at exactly 7.5 s even if the browser
  throttles the tick rate in the background; worst case it steps slightly
  instead of stopping dead. The slider easing still uses rAF, which is correct
  - you can only drag a slider you can see.
- Loop uses `video.loop`, so tracks repeat seamlessly but playlist auto-advance
  never happens (intended for ambience use).

## Folder structure

```
manifest.json           MV3 manifest
content/
  guard.js              MAIN world, document_start: refuses any play nobody
                        asked for, which is what makes a new tab silent
  content.js            in-player controls, the fade, popup messaging
  bridge.js             MAIN-world bridge: everything that touches the player
                        or the <video> - volume, mute, play, pause, loop, start
                        quality - and reports state back to content.js
  content.css           control-bar styles + native volume UI removal
  stabilize.css         layout-shift fixes (document_start)
shared/
  slider.js             eased slider used by player and popup
  slider.css
popup/
  popup.html / .css / .js
icons/                  generated by scripts/make-icons.ps1
tests/
  regression.mjs        one case per bug that reached a user; drives a real
                        browser with real mouse input
  silent-load.mjs       does a loading tab make a sound, with the main thread
                        throttled
  layout-stable.mjs     does anything move while a page loads
  media-log.mjs         records media events from before the page's own
                        scripts run; what silent-load.mjs reads
  cdp.mjs               dependency-free DevTools Protocol client
scripts/
  package.ps1           builds the store zip from an allowlist; version comes
                        from manifest.json
  make-icons.ps1        icon generator (System.Drawing, run once)
  test-rig.ps1          dev-only: launches Chrome headless + muted with the
                        extension loaded and a CDP port, on a persistent
                        signed-in profile. `-SignIn` once to authenticate,
                        `-Headed` for tests needing a real window. The profile
                        comes from the machine-wide devports ledger entry
                        `youtube-mixer-chrome`; the CDP port is OS-picked.
```
