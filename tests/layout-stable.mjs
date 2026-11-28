// YouTube Mixer - layout-stability suite.
//
// The bug: while a watch page loaded, the player and its control bar moved
// under the pointer - once when YouTube swapped its placeholder page for the
// real layout, and again when late buttons squeezed the mixer's slider.
//
// So every case here loads with the main thread throttled and samples from
// before the page's own scripts run. A thing is "stable" when every position
// it was ever seen at is the one it settled at - not "in the right place by
// the time we looked".
//
// content/stabilize.css copies arithmetic that YouTube's script does, so this
// is also the alarm for YouTube changing that arithmetic: the placeholder
// cases fail, and the sizes printed are the new numbers to fit.
//
// Run:
//     & scripts\test-rig.ps1 -Headed
//     node tests/layout-stable.mjs
//
// NOT TESTED HERE, and the summary says so on every run: that a settled page
// looks the same as it does without the extension. The rig cannot switch the
// extension off mid-run. To check by hand, compare the "settled" lines this
// prints against a run started with  scripts\test-rig.ps1 -Headed -NoExtension
// (the mixer cases fail there, as they should).

import { newTab, connect, evalIn, waitFor, sleep, closeTab } from './cdp.mjs';

const THROTTLE = 4;
const TOLERANCE = 1; // px
const VIDEO = 'https://www.youtube.com/watch?v=OyxTRFNUQ6A'; // 16:9, no advert when signed in

// Viewports: a short laptop screen (height caps the player), a mid window
// (width decides), and a full HD one.
const VIEWPORTS = [[1366, 657], [1300, 813], [1920, 952]];

// What must not move, and which of x, y, width, height that means. The time
// display's width is left out: its text grows when the duration arrives.
const WATCHED = {
  player: ['#movie_player', [0, 1, 2, 3]],
  mixer: ['.ytm-controls', [0, 1, 2, 3]],
  time: ['.ytp-left-controls .ytp-time-display', [0]],
};

const SAMPLER = `(() => {
  const watched = ${JSON.stringify(Object.fromEntries(Object.entries(WATCHED).map(([k, v]) => [k, v[0]])))};
  window.__layout = { seen: {}, placeholderSeen: false };
  for (const k in watched) window.__layout.seen[k] = [];
  setInterval(() => {
    const placeholder = !!document.querySelector('#player.skeleton #movie_player');
    if (placeholder) window.__layout.placeholderSeen = true;
    for (const k in watched) {
      const el = document.querySelector(watched[k]);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const rect = [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10);
      const list = window.__layout.seen[k];
      const last = list[list.length - 1];
      if (!last || last.rect.join() !== rect.join()) {
        list.push({ t: Math.round(performance.now()), rect, placeholder });
      }
    }
  }, 50);
})()`;

const SETTLED = `!!document.querySelector('ytd-watch-flexy #movie_player')
  && !!document.querySelector('.ytm-controls')
  && (document.querySelector('#title h1')?.getBoundingClientRect().height > 0)`;

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? '  -> ' + detail : ''}`);
};

// Every position a thing was seen at, against the one it settled at.
function strays(samples, fields) {
  const final = samples[samples.length - 1].rect;
  return samples
    .filter((s) => fields.some((i) => Math.abs(s.rect[i] - final[i]) > TOLERANCE))
    .map((s) => `t=${s.t}ms ${s.placeholder ? 'placeholder ' : ''}${s.rect.join(',')}`);
}

let placeholderEverSeen = true;

for (const [width, height] of VIEWPORTS) {
  console.log(`\n${width}x${height}, main thread x${THROTTLE} slower`);
  const t = await newTab('about:blank');
  const s = await connect(t.webSocketDebuggerUrl);
  try {
    await s.send('Page.enable');
    await s.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await s.send('Page.addScriptToEvaluateOnNewDocument', { source: SAMPLER });
    await s.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    await s.send('Page.navigate', { url: VIDEO });
    try {
      await waitFor(s, SETTLED, 180000);
    } catch {
      console.error('\nABORT: the page never settled with the mixer in it. Is the rig running WITH the extension?');
      process.exitCode = 2;
      break;
    }
    await sleep(8000); // late buttons arrive after the title does

    const log = JSON.parse(await evalIn(s, 'JSON.stringify(window.__layout)'));
    const still = await evalIn(s, `!!document.querySelector('#player.skeleton')`);

    for (const [key, [, fields]] of Object.entries(WATCHED)) {
      const samples = log.seen[key];
      if (!samples.length) { check(`${key} appeared`, false); continue; }
      const moved = strays(samples, fields);
      console.log(`      ${key} settled at ${samples[samples.length - 1].rect.join(',')}`);
      check(`${key} never moved`, moved.length === 0, moved.slice(0, 4).join(' | '));
    }
    if (!log.placeholderSeen) placeholderEverSeen = false;
    check('the placeholder is gone once settled', !still);
  } finally {
    await closeTab(t.id).catch(() => {});
    s.close();
  }
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (!placeholderEverSeen) {
  console.log('NOT TESTED: the placeholder was never caught on screen in at least one size, ' +
    'so "player never moved" there only covers the real layout.');
}
console.log('NOT TESTED: that a settled page matches YouTube without the extension (see the header).');
process.exit(process.exitCode || (failed ? 1 : 0));
