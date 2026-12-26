/**
 * Measures how long each surface takes to show readable content.
 *
 *   bun scripts/bench-loading.mjs build              makes the production build (some minutes)
 *   bun scripts/bench-loading.mjs run --label before runs all scenarios (about one minute)
 *   bun scripts/bench-loading.mjs compare before after
 *
 * It drives an unchanged production build. scripts/bench/loading-server.mjs
 * answers for Clerk, Convex, and the API with invented data and fixed delays,
 * so two runs differ only by the client code. The numbers compare builds. They
 * are not production numbers.
 *
 * CHROMIUM names the browser when Playwright did not install one. BENCH_ONLY=phone
 * runs one form factor. BENCH_SHOTS=1 saves the end of each step, BENCH_FILM=1
 * saves each painted frame, and BENCH_PROFILE=<step> prints where the processor
 * time of one step goes.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startBenchServer } from './bench/loading-server.mjs';

const PORT = Number(process.env.BENCH_PORT || 18871);
const APP_PORT = Number(process.env.BENCH_APP_PORT || PORT + 100);
const ORIGIN = `http://localhost:${PORT}`;
// A step that shows nothing ends here and reports null.
const LIMIT = Number(process.env.BENCH_LIMIT || 6_000);
const OUT = resolve(process.env.BENCH_OUT || 'data/bench-loading');

// The build bakes the public values into the browser code, so build and run share them.
const APP_ENV = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from('clerk.bench.example$').toString('base64')}`,
  NEXT_PUBLIC_CLERK_JS_URL: `${ORIGIN}/__bench/clerk.js`,
  NEXT_PUBLIC_CLERK_UI_URL: `${ORIGIN}/__bench/clerk-ui.js`,
  NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED: '1',
  NEXT_PUBLIC_CONVEX_URL: ORIGIN,
  CLERK_SECRET_KEY: 'sk_live_bench',
  CLERK_API_URL: `${ORIGIN}/__bench/clerk-api`,
  NEXT_TELEMETRY_DISABLED: '1',
};

/** The network and processor of each form factor. Bits are megabits each second. */
const PROFILES = {
  desktop: { width: 1440, height: 900, rtt: 40, mbps: 20, cpu: 1 },
  phone: { width: 390, height: 844, rtt: 90, mbps: 8, cpu: 4, mobile: true },
};

// Each probe is the first text that a reader can use on that surface.
const PROBES = {
  shell: { selector: '[data-workspace-panel]' },
  home: { selector: '[data-today-needs-you]', text: 'Bench home first item' },
  inbox: { selector: '[data-mail-results]', text: 'Bench inbox first subject' },
  threadBody: { selector: '[data-workspace-panel]', text: 'Bench thread body text' },
  // The week of a phone has narrow columns, so the title of an event is cut
  // there. This is the time at which the event stands in its place.
  calendar: { selector: '[data-workspace-panel]', text: 'Bench planning hour', part: 0.02 },
  ask: { selector: 'body', text: 'Bench chat answer' },
  // The same words in any place of the page: a reload can show them before the
  // list responds to a tap. The reader reads from here on.
  homeWords: { selector: 'body', text: 'Bench home first item' },
  inboxWords: { selector: 'body', text: 'Bench inbox first subject' },
  // A sentence that is false while the accounts load.
  falseEmpty: { selector: '[data-mail-results]', text: 'No mailbox connected' },
};

function watchPage(probes) {
  const seen = {};
  const state = { started: 0, seen, shift: 0 };
  window.__bench = state;
  // The reader can see it: on the screen, and not transparent.
  const canRead = (element) => {
    const box = element?.getBoundingClientRect();
    if (!box?.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) return false;
    for (let node = element; node; node = node.parentElement)
      if (Number(getComputedStyle(node).opacity) < 0.5) return false;
    return element.checkVisibility({ visibilityProperty: true });
  };
  // How much of the text is not cut by an ellipsis, by a box above it, or by the screen.
  const shownPart = (node, text) => {
    const range = document.createRange();
    const from = node.nodeValue.indexOf(text);
    range.setStart(node, from);
    range.setEnd(node, from + text.length);
    const box = range.getBoundingClientRect();
    if (!box.width || !box.height) return 0;
    let { left, top, right, bottom } = box;
    const cut = (by) => {
      left = Math.max(left, by.left);
      top = Math.max(top, by.top);
      right = Math.min(right, by.right);
      bottom = Math.min(bottom, by.bottom);
    };
    cut({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    for (let above = node.parentElement; above; above = above.parentElement)
      if (getComputedStyle(above).overflow !== 'visible') cut(above.getBoundingClientRect());
    return (Math.max(0, right - left) * Math.max(0, bottom - top)) / (box.width * box.height);
  };
  const holds = (root, text, part = 0.9) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!walker.currentNode.nodeValue.includes(text)) continue;
      if (canRead(walker.currentNode.parentElement) && shownPart(walker.currentNode, text) >= part)
        return true;
    }
    return [...root.querySelectorAll('iframe')].some(
      (frame) => frame.srcdoc?.includes(text) && canRead(frame),
    );
  };
  const look = () => {
    for (const [name, probe] of Object.entries(probes)) {
      if (seen[name] !== undefined) continue;
      const root = document.querySelector(probe.selector);
      if (root && (!probe.text || holds(root, probe.text, probe.part)))
        seen[name] = performance.now() - state.started;
    }
  };
  setInterval(look, 16);
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) state.shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
  // A new step of the same page starts its own clock.
  window.__benchStep = () => {
    for (const key of Object.keys(seen)) delete seen[key];
    state.started = performance.now();
    state.shift = 0;
  };
}

/**
 * The longest run of requests in which each one waited for the one before it.
 * A static file from the browser's own cache costs no wait, so it does not count.
 */
export function longestChain(requests) {
  const waited = (item) =>
    item.end && (item.bytes > 0 || !new URL(item.url).pathname.startsWith('/_next/static/'));
  const sorted = requests.filter(waited).sort((a, b) => a.start - b.start);
  const depth = sorted.map(() => 1);
  for (let i = 0; i < sorted.length; i += 1)
    for (let j = 0; j < i; j += 1)
      if (sorted[j].end <= sorted[i].start) depth[i] = Math.max(depth[i], depth[j] + 1);
  return Math.max(0, ...depth);
}

function launch() {
  const cache = `${homedir()}/.cache/ms-playwright`;
  const executablePath =
    process.env.CHROMIUM ||
    readdirSync(cache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .map((name) => `${cache}/${name}/chrome-linux64/chrome`)
      .filter(existsSync)
      .at(-1);
  return chromium.launch({ executablePath, args: ['--no-sandbox'] });
}

async function openPage(browser, name, token) {
  const profile = PROFILES[name];
  const context = await browser.newContext({
    viewport: { width: profile.width, height: profile.height },
    isMobile: Boolean(profile.mobile),
    hasTouch: Boolean(profile.mobile),
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const cookie = { domain: 'localhost', path: '/', expires: Date.now() / 1000 + 86_400 };
  await context.addCookies([
    { ...cookie, name: '__session', value: token },
    { ...cookie, name: '__client_uat', value: String(Math.floor(Date.now() / 1000) - 60) },
  ]);
  await context.addInitScript(watchPage, PROBES);
  // The welcome steps and the release note are not part of this measurement.
  await context.addInitScript(() => localStorage.setItem('lab86-mail-onboarding-dismissed-v1', '1'));
  const page = await context.newPage();
  page.setDefaultTimeout(4_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: profile.rtt,
    downloadThroughput: (profile.mbps * 1e6) / 8,
    uploadThroughput: (profile.mbps * 1e6) / 16,
  });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (event) => {
    requests.set(event.requestId, {
      url: event.request.url,
      type: event.type,
      start: event.timestamp,
      bytes: 0,
    });
  });
  cdp.on('Network.loadingFinished', (event) => {
    const request = requests.get(event.requestId);
    if (request) Object.assign(request, { end: event.timestamp, bytes: event.encodedDataLength });
  });
  page.on('pageerror', (error) => console.error(`[${name}] page error: ${String(error).slice(0, 200)}`));
  if (process.env.BENCH_CONSOLE)
    page.on('console', (m) => console.error(`[${name}] ${m.type()}: ${m.text().slice(0, 300)}`));
  return { context, page, cdp, requests, profile };
}

/** Saves each frame that the browser paints in a step, with its time in the name. */
async function startFilm({ cdp, name }, label) {
  const folder = `${OUT}/film/${name}-${label}`;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const startedAt = Date.now() / 1000;
  const save = ({ data, metadata, sessionId }) => {
    const ms = Math.max(0, Math.round((metadata.timestamp - startedAt) * 1000));
    writeFileSync(`${folder}/${String(ms).padStart(5, '0')}.jpg`, Buffer.from(data, 'base64'));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  };
  cdp.on('Page.screencastFrame', save);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70 });
  return {
    stop: async () => {
      await cdp.send('Page.stopScreencast');
      cdp.off('Page.screencastFrame', save);
    },
  };
}

/** Where the processor time of a step goes: the milliseconds of each script file, the largest first. */
async function startProfile({ cdp, name }, label) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await cdp.send('Profiler.start');
  return {
    stop: async () => {
      const { profile } = await cdp.send('Profiler.stop');
      const parts = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
      const files = new Map();
      const calls = new Map();
      const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
      profile.samples.forEach((id, index) => {
        const { url, functionName } = parts.get(id);
        const ms = (profile.timeDeltas[index] ?? 0) / 1000;
        if (functionName === '(idle)') return;
        const file = url.split('/').at(-1) || functionName;
        add(files, file, ms);
        add(calls, `${functionName || 'anonymous'} ${file}`, ms);
      });
      const top = (map) =>
        [...map]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 14)
          .map(([key, ms]) => `${Math.round(ms)} ${key}`);
      console.log(`\n${name} ${label}: processor time by file\n  ${top(files).join('\n  ')}`);
      console.log(`by function\n  ${top(calls).join('\n  ')}`);
    },
  };
}

/** Runs one step and returns its numbers. `probes` are the texts it waits for. */
export async function step(session, label, action, probes, { settle = 700, limit = LIMIT } = {}) {
  const { page, requests } = session;
  requests.clear();
  const film = process.env.BENCH_FILM ? await startFilm(session, label) : null;
  const profile = process.env.BENCH_PROFILE === label ? await startProfile(session, label) : null;
  const startedAt = Date.now();
  await action();
  await page
    .waitForFunction((names) => names.every((name) => window.__bench?.seen[name] !== undefined), probes, {
      timeout: limit,
      polling: 50,
    })
    .catch(() => undefined);
  const readableBy = Date.now() - startedAt;
  // The measurement ends here. A text that arrives in the settle time came too late, so it stays null.
  const read = await page.evaluate(() => ({ ...window.__bench.seen }));
  await profile?.stop();
  const until = [...requests.values()];
  await page.waitForTimeout(settle);
  const { falseEmpty, shift, paint } = await page.evaluate(() => ({
    // A false sentence is a fault at any time, so the settle time counts too.
    falseEmpty: window.__bench.seen.falseEmpty,
    shift: window.__bench.shift,
    paint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
  }));
  await film?.stop();
  if (process.env.BENCH_SHOTS) {
    mkdirSync(`${OUT}/shots`, { recursive: true });
    await page.screenshot({ path: `${OUT}/shots/${session.name}-${label}.png` });
  }
  const isScript = (item) => /\.js(\?|$)/.test(item.url);
  const isApi = (item) => new URL(item.url).pathname.startsWith('/api/');
  return {
    label,
    // A step inside the page has no first paint of its own.
    ...(probes.includes('shell') ? { firstPaint: paint === undefined ? null : Math.round(paint) } : {}),
    ...Object.fromEntries(
      // Text is in the page a moment before the browser paints it. The paint counts.
      probes.map((name) => [
        name,
        read[name] === undefined
          ? null
          : Math.round(Math.max(read[name], probes.includes('shell') ? (paint ?? 0) : 0)),
      ]),
    ),
    falseEmpty: falseEmpty === undefined ? null : Math.round(falseEmpty),
    layoutShift: Math.round(shift * 1000) / 1000,
    apiRequests: until.filter(isApi).length,
    requests: until.length,
    chain: longestChain(until),
    scriptKb: Math.round(until.filter(isScript).reduce((sum, item) => sum + item.bytes, 0) / 1024),
    readableBy,
  };
}

const saveView = (view) => {
  const saved = JSON.parse(localStorage.getItem('lab86-mail-ui') || '{"state":{},"version":0}');
  Object.assign(saved.state, { primaryView: view, lastChatId: 'bench-chat', lastChatAt: Date.now() });
  localStorage.setItem('lab86-mail-ui', JSON.stringify(saved));
  // The page that goes away can still save its own state. It would win over this one.
  const save = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key !== 'lab86-mail-ui') save.call(this, key, value);
  };
};

async function scenario(browser, name, token) {
  const session = { ...(await openPage(browser, name, token)), name };
  const { page, context } = session;
  const goto = async (view) => {
    if (session.profile.mobile) await page.locator('nav[aria-label="App navigation"] button').first().click();
    const row = page.locator(`[data-rail-target="${view}"]:visible`).first();
    await row.waitFor({ state: 'visible', timeout: 4_000 });
    await page.waitForTimeout(350);
    await page.evaluate(() => window.__benchStep());
    await row.click();
  };
  const rows = [];
  const add = async (...args) => rows.push(await step(session, ...args));
  await add('home-first-visit', () => page.goto(ORIGIN, { waitUntil: 'commit' }), ['shell', 'home']);
  await add('home-reload', () => page.reload({ waitUntil: 'commit' }), ['shell', 'homeWords', 'home']);
  await add('inbox-from-home', () => goto('mail'), ['inbox']);
  await add('thread-open', async () => {
    const row = page.locator('[data-mail-results]').getByText('Bench inbox first subject').first();
    await page.evaluate(() => window.__benchStep());
    await row.click();
  }, ['threadBody']);
  await page.keyboard.press('Escape');
  if (session.profile.mobile) await page.goBack().catch(() => undefined);
  await page.waitForTimeout(400);
  await add('calendar-first', () => goto('calendar'), ['calendar']);
  await add('home-return', () => goto('today'), ['home']);
  await add('calendar-return', () => goto('calendar'), ['calendar']);
  await page.evaluate(saveView, 'mail');
  await add('inbox-reload', () => page.reload({ waitUntil: 'commit' }), ['shell', 'inboxWords', 'inbox']);
  await page.evaluate(saveView, 'calendar');
  await add('calendar-reload', () => page.reload({ waitUntil: 'commit' }), ['shell', 'calendar']);
  await add('ask-from-calendar', () => goto('chat'), ['ask']);
  await context.close();
  return rows;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const ok = await fetch(`http://localhost:${APP_PORT}/api/healthz`).then(
      (r) => r.status < 500,
      () => false,
    );
    if (ok) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('The production server did not start. Run the build step first.');
}

function print(result) {
  for (const [name, rows] of Object.entries(result.profiles)) {
    console.log(`\n${name}`);
    console.table(rows.map(({ readableBy: _r, ...row }) => row));
  }
}

async function run(label) {
  const app = spawn(resolve('node_modules/.bin/next'), ['start', '-H', 'localhost', '-p', String(APP_PORT)], {
    // BENCH_APP_DIR measures a build that you kept in another directory.
    cwd: process.env.BENCH_APP_DIR || process.cwd(),
    env: { ...process.env, ...APP_ENV, LAB86_MAIL_PUBLIC_URL: ORIGIN },
    stdio: [
      'ignore',
      process.env.BENCH_CONSOLE ? 'inherit' : 'ignore',
      process.env.BENCH_CONSOLE ? 'inherit' : 'ignore',
    ],
  });
  const { server, token } = startBenchServer({ port: PORT, appPort: APP_PORT });
  const started = Date.now();
  try {
    await waitForApp();
    const browser = await launch();
    const profiles = {};
    const only = process.env.BENCH_ONLY;
    await Promise.all(
      Object.keys(PROFILES)
        .filter((name) => !only || only === name)
        .map(async (name) => {
          profiles[name] = await scenario(browser, name, token);
        }),
    );
    await browser.close();
    const result = {
      label,
      at: new Date().toISOString(),
      seconds: Math.round((Date.now() - started) / 1000),
      profiles,
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/${label}.json`, `${JSON.stringify(result, null, 2)}\n`);
    print(result);
    console.log(`\n${result.seconds} seconds. Saved ${OUT}/${label}.json`);
  } finally {
    app.kill();
    server.stop(true);
  }
}

/** The middle value of the runs. A run that showed nothing before the limit counts as the slowest one. */
export function median(values) {
  const known = values
    .filter((value) => value !== undefined)
    .map((value) => value ?? Number.POSITIVE_INFINITY)
    .sort((a, b) => a - b);
  if (!known.length) return undefined;
  const middle = known.length >> 1;
  if (known.length % 2) return known[middle];
  const mean = (known[middle - 1] + known[middle]) / 2;
  // Milliseconds are whole. A layout shift is a small fraction.
  return mean >= 1 ? Math.round(mean) : Number(mean.toFixed(4));
}

/** Each side is one label, or some with a comma between them. Then the numbers are medians. */
function compare(first, second) {
  const [before, after] = [first, second].map((labels) =>
    labels.split(',').map((label) => JSON.parse(readFileSync(`${OUT}/${label}.json`, 'utf8'))),
  );
  const value = (runs, profile, step, key) =>
    median(runs.map((run) => run.profiles[profile]?.find((item) => item.label === step)?.[key]));
  for (const [name, rows] of Object.entries(after[0].profiles)) {
    console.log(`\n${name}: ${first} → ${second}`);
    console.table(
      rows.map((row) => {
        const keys = Object.keys(row).filter((key) => key !== 'label' && key !== 'readableBy');
        const word = (number) => (Number.isFinite(number) ? number : 'not seen');
        const cell = (key) =>
          `${word(value(before, name, row.label, key))} → ${word(value(after, name, row.label, key))}`;
        return { step: row.label, ...Object.fromEntries(keys.map((key) => [key, cell(key)])) };
      }),
    );
  }
}

if (import.meta.main) {
  const [command = 'run', ...rest] = process.argv.slice(2);
  if (command === 'build') {
    // The build script of the package, so the benchmark measures the build that production makes.
    const { status } = spawnSync(process.execPath, ['run', 'build'], {
      env: { ...process.env, ...APP_ENV },
      stdio: 'inherit',
    });
    process.exit(status ?? 1);
  }
  if (command === 'compare') compare(rest[0], rest[1]);
  else {
    const at = rest.indexOf('--label');
    await run(at >= 0 ? rest[at + 1] : 'latest');
    process.exit(0);
  }
}
