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
 * CHROMIUM names the browser when Playwright did not install one.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  calendar: { selector: '[data-workspace-panel]', text: 'Bench planning hour' },
  ask: { selector: 'body', text: 'Bench chat answer' },
  // A sentence that is false while the accounts load.
  falseEmpty: { selector: '[data-mail-results]', text: 'No mailbox connected' },
};

function watchPage(probes) {
  const seen = {};
  const state = { started: 0, seen, shift: 0 };
  window.__bench = state;
  const holds = (root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!walker.currentNode.nodeValue.includes(text)) continue;
      const box = walker.currentNode.parentElement?.getBoundingClientRect();
      if (box?.width && box.height) return true;
    }
    return [...root.querySelectorAll('iframe')].some(
      (frame) => frame.srcdoc?.includes(text) && frame.clientHeight > 0,
    );
  };
  const look = () => {
    for (const [name, probe] of Object.entries(probes)) {
      if (seen[name] !== undefined) continue;
      const root = document.querySelector(probe.selector);
      if (root && (!probe.text || holds(root, probe.text))) seen[name] = performance.now() - state.started;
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

/** Runs one step and returns its numbers. `probes` are the texts it waits for. */
async function step(session, label, action, probes, { settle = 700, limit = LIMIT } = {}) {
  const { page, requests } = session;
  requests.clear();
  const startedAt = Date.now();
  await action();
  await page
    .waitForFunction((names) => names.every((name) => window.__bench?.seen[name] !== undefined), probes, {
      timeout: limit,
      polling: 50,
    })
    .catch(() => undefined);
  const readableBy = Date.now() - startedAt;
  const until = [...requests.values()];
  await page.waitForTimeout(settle);
  const { seen, shift } = await page.evaluate(() => ({
    seen: { ...window.__bench.seen },
    shift: window.__bench.shift,
  }));
  if (process.env.BENCH_SHOTS) {
    mkdirSync(`${OUT}/shots`, { recursive: true });
    await page.screenshot({ path: `${OUT}/shots/${session.name}-${label}.png` });
  }
  const isScript = (item) => /\.js(\?|$)/.test(item.url);
  const isApi = (item) => new URL(item.url).pathname.startsWith('/api/');
  return {
    label,
    ...Object.fromEntries(
      probes.map((name) => [name, seen[name] === undefined ? null : Math.round(seen[name])]),
    ),
    falseEmpty: seen.falseEmpty === undefined ? null : Math.round(seen.falseEmpty),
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
  await add('home-reload', () => page.reload({ waitUntil: 'commit' }), ['shell', 'home']);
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
  await add('inbox-reload', () => page.reload({ waitUntil: 'commit' }), ['shell', 'inbox']);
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

function compare(first, second) {
  const [before, after] = [first, second].map((label) =>
    JSON.parse(readFileSync(`${OUT}/${label}.json`, 'utf8')),
  );
  for (const [name, rows] of Object.entries(after.profiles)) {
    console.log(`\n${name}: ${first} → ${second}`);
    console.table(
      rows.map((row) => {
        const old = before.profiles[name]?.find((item) => item.label === row.label) ?? {};
        const keys = Object.keys(row).filter((key) => key !== 'label' && key !== 'readableBy');
        return {
          step: row.label,
          ...Object.fromEntries(keys.map((key) => [key, `${old[key] ?? '-'} → ${row[key] ?? '-'}`])),
        };
      }),
    );
  }
}

if (import.meta.main) {
  const [command = 'run', ...rest] = process.argv.slice(2);
  if (command === 'build') {
    const { status } = spawnSync('node_modules/.bin/next', ['build'], {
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
