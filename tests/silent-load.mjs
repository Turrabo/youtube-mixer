// YouTube Mixer - silent-load suite.
//
// The bug: opening a watch page let a burst of audio out before the extension
// stopped it, and on a slow machine the burst ran to seconds. It lived in the
// first moments of a load, on a busy main thread, which is exactly where
// tests/regression.mjs does not look: that suite reads the start state after
// the page has settled, on an unthrottled machine, and passed throughout.
//
// So every case here loads with the main thread throttled, and watches from
// before the page's own scripts run (tests/media-log.mjs). "Silent" means no
// 'play' or 'playing' event and an empty video.played - not "paused by the
// time we looked", which is what the old suite checked and the bug satisfied.
//
// Run:
//     & scripts\test-rig.ps1 -Headed
//     node tests/silent-load.mjs
//
// NOT TESTED HERE, and the summary says so on every run: a tab loaded in the
// background, then switched to, then played. The rig's window is hidden, and
// in that state Chrome freezes each tab's visibility at whatever it was
// created with and delivers no mouse input to a hidden one. That path can
// only be checked by hand in a real window.

import { newTab, connect, evalIn, waitFor, sleep, closeTab } from './cdp.mjs';
import { MEDIA_LOG_SOURCE, READ_MEDIA_LOG } from './media-log.mjs';

const THROTTLE = 6;          // main-thread slowdown for every case
const WATCH_MS = 60000;      // how long a tab must stay silent
const SEARCH = 'epic orchestral battle music';
const RESULTS = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(SEARCH);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? '  -> ' + detail : ''}`);
};

const open = [];
async function openTab(url, { background = false, via } = {}) {
  let id, ws;
  if (background) {
    const made = await via.s.send('Target.createTarget', { url: 'about:blank', background: true });
    id = made.targetId;
    ws = via.ws.replace(/[^/]+$/, id);
  } else {
    const t = await newTab('about:blank');
    id = t.id;
    ws = t.webSocketDebuggerUrl;
  }
  const s = await connect(ws);
  await s.send('Page.enable');
  await s.send('Page.addScriptToEvaluateOnNewDocument', { source: MEDIA_LOG_SOURCE });
  await s.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  await s.send('Page.navigate', { url });
  const tab = { id, ws, s };
  open.push(tab);
  return tab;
}

async function cleanup() {
  for (const tab of open.splice(0)) {
    try { await closeTab(tab.id); } catch { /* browser already gone */ }
    try { tab.s.close(); } catch { /* already closed */ }
  }
  await sleep(250);
}
process.on('uncaughtException', async (e) => { console.error(e); await cleanup(); process.exit(1); });

const read = (tab) => evalIn(tab.s, READ_MEDIA_LOG);

// The suite means nothing without the extension, and an advert plays in the
// same <video> and would be measured as the track. Stop and say which.
async function preflight(tab) {
  const r = await read(tab);
  if (!r.mixerUi) {
    console.error('\nABORT: the extension is not in this browser. Start the rig WITHOUT -NoExtension.');
    await cleanup(); process.exit(2);
  }
  if (r.adShowing) {
    console.error('\nABORT: an advert is showing, so the rig profile is not signed in to Premium.\n' +
      '  Sign in once:  & scripts\\test-rig.ps1 -SignIn');
    await cleanup(); process.exit(2);
  }
}

// Watch for WATCH_MS, then report whether anything played since `from`. Take
// `from` with mark() BEFORE the click or navigation under test: a mark taken
// after it can land later than the blip it is there to catch.
const mark = (tab) => evalIn(tab.s, 'Math.round(performance.now())');

async function staysSilent(tab, name, from = 0) {
  await sleep(WATCH_MS);
  await preflight(tab);
  const r = await read(tab);
  const started = r.events.filter((e) => e.t >= from && (e.type === 'play' || e.type === 'playing'));
  check(name, started.length === 0 && r.playedSeconds === 0 && r.paused === true,
    `played=${r.playedSeconds}s paused=${r.paused} events=[${started.map((e) => e.type).join(' ')}]`);
}

async function centreOf(tab, expr) {
  const box = await evalIn(tab.s, `(() => {
    const el = ${expr};
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width };
  })()`);
  if (!box || box.w < 2) throw new Error('nothing to press: ' + expr);
  await sleep(600);
  return box;
}

// A real press, held the way a hand holds it. The hold matters: YouTube acts
// on the release, so a rule that times a play from the moment the button went
// DOWN refuses anyone who is not quick, and more so on a slow machine.
async function press(tab, expr, holdMs = 0) {
  const { x, y } = await centreOf(tab, expr);
  await tab.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await tab.s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(holdMs);
  await tab.s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function plays(tab, name) {
  let ok = true;
  try {
    await waitFor(tab.s, `(() => { const v = document.querySelector('#movie_player video');
      return !!v && !v.paused && v.played.length > 0; })()`, 45000);
    // ...and is still going a moment later, not started and then stopped.
    await sleep(4000);
    ok = (await read(tab)).paused === false;
  } catch { ok = false; }
  const r = await read(tab);
  check(name, ok, `paused=${r.paused} played=${r.playedSeconds}s`);
}

const cmd = (tab, type) => evalIn(tab.s,
  `document.dispatchEvent(new CustomEvent('ytm-cmd', { detail: JSON.stringify({ type: ${JSON.stringify(type)} }) })); 1`);

const PLAYER = `document.getElementById('movie_player')`;
const RECOMMENDED = `[...document.querySelectorAll('#secondary a[href*="/watch?v="]')]
  .find((a) => a.getBoundingClientRect().width > 50)`;
const FIRST_RESULT = `document.querySelector('a#video-title[href*="/watch"]')`;
const READY = `!!document.querySelector('#movie_player .ytm-controls')`;

// ---------------------------------------------------------------- the cases
console.log(`\nmain thread throttled x${THROTTLE}; each silence case watches for ${WATCH_MS / 1000} s`);

// Pick the tracks from a search, as the other suite does, so nothing here
// depends on one video id staying up.
const picker = await openTab(RESULTS);
await waitFor(picker.s, `document.querySelectorAll('a#video-title[href*="/watch"]').length >= 2`, 120000);
const [A, B] = await evalIn(picker.s, `[...document.querySelectorAll('a#video-title[href*="/watch"]')]
  .slice(0, 2).map((a) => 'https://www.youtube.com/watch?v=' + new URL(a.href).searchParams.get('v'))`);

console.log('\n--- from a results page, in the same tab ---');
await press(picker, FIRST_RESULT);
await waitFor(picker.s, `location.pathname === '/watch'`, 120000);
await staysSilent(picker, 'clicking a search result opens it silent');

console.log('\n--- only a human, or the popup, can start it ---');
// What the popup sends, minus chrome.runtime: this exercises the bridge and
// the guard, not the message hop from the popup to the content script.
const beforeBarePlay = await mark(picker);
await cmd(picker, 'play');
await staysSilent(picker, 'a bare play command, with no approval, stays silent', beforeBarePlay);
await cmd(picker, 'approvePlay');
await cmd(picker, 'play');
await plays(picker, 'an approved play command plays');
await closeTab(picker.id); picker.s.close(); open.splice(open.indexOf(picker), 1);

console.log('\n--- a fresh tab ---');
const tab = await openTab(A);
await waitFor(tab.s, READY, 180000);
await staysSilent(tab, 'a cold load stays silent');

console.log('\n--- a held press plays, first time ---');
await press(tab, PLAYER, 1500);
await plays(tab, 'a 1.5 s press on the player plays on the first press');

console.log('\n--- moving between videos in one tab ---');
const idOfA = JSON.stringify(new URL(A).searchParams.get('v'));
const beforeRecommended = await mark(tab);
await press(tab, RECOMMENDED);
await waitFor(tab.s, `location.pathname === '/watch' && !location.search.includes(${idOfA})`, 120000);
await staysSilent(tab, 'a recommendation, clicked while another track plays, opens silent', beforeRecommended);
await evalIn(tab.s, 'window.scrollTo(0, 0)');
await press(tab, PLAYER);
await plays(tab, 'that recommendation plays when pressed');
const beforeBack = await mark(tab);
await evalIn(tab.s, 'history.back()');
await waitFor(tab.s, `location.search.includes(${idOfA})`, 120000);
await staysSilent(tab, 'going Back to a track that was playing does not restart it', beforeBack);

console.log('\n--- a tab created in the background ---');
const hidden = await openTab(B, { background: true, via: tab });
const hiddenFor = await evalIn(hidden.s, 'document.visibilityState');
await staysSilent(hidden, `a tab created hidden stays silent (visibility: ${hiddenFor})`);

// ------------------------------------------------------------------ summary
const passed = results.filter((r) => r.ok).length;
console.log(`\n===== ${passed}/${results.length} passed =====`);
console.log('NOT TESTED: switching to a background tab and playing it. The rig cannot show a hidden tab; check by hand.');
await cleanup();
if (passed !== results.length) {
  console.error('FAILED: ' + results.filter((r) => !r.ok).map((r) => r.name).join('; '));
  process.exit(1);
}
