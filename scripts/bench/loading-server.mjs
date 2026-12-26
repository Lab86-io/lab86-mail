/**
 * The stand-in backend of scripts/bench-loading.mjs. It sits in front of an
 * unchanged production build and answers for Clerk, Convex, and the API with
 * invented data and fixed delays. Nothing here reaches a real service.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { serve } from 'bun';

const HOUR = 3_600_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base64url = (value) => Buffer.from(value).toString('base64url');

/** Server time of each backend, in milliseconds. The browser's network adds its own round trip. */
export const DELAYS = {
  clerkLoad: 220, // Clerk's environment and client reads inside Clerk.load()
  clerkToken: 120, // One Convex token
  convexQuery: 90,
  tools: { list_accounts: 220, list_smart_category: 450, search_threads: 650, get_thread: 380 },
  api: { '/api/brief/view': 420, '/api/chats': 220 },
  otherApi: 160,
};

const USER_ID = 'user_bench';
const ACCOUNT = 'bench-account';

function threadRow(index) {
  return {
    _id: `thread-${index}`,
    account: ACCOUNT,
    from: index % 2 ? 'Alex Morgan <alex@example.test>' : 'Studio North <hello@example.test>',
    subject: index === 0 ? 'Bench inbox first subject' : `Schedule for the garden plan ${index}`,
    snippet: 'Notes, decisions, and the next useful step.',
    unread: index < 4,
    date: Date.now() - index * HOUR,
    lastDate: Date.now() - index * HOUR,
    messageCount: 1,
    labels: [],
  };
}

function thread(id) {
  return {
    threadId: id,
    subject: 'Bench inbox first subject',
    messages: [
      {
        _id: 'message-1',
        id: 'message-1',
        from: 'Studio North <hello@example.test>',
        to: 'Sam Reed <sam@example.test>',
        subject: 'Bench inbox first subject',
        date: Date.now() - HOUR,
        body: 'Bench thread body text. The garden plan is ready for a look.',
        textBody: 'Bench thread body text. The garden plan is ready for a look.',
        htmlBody: '',
        unread: false,
        labels: [],
        attachments: [],
      },
    ],
    summary: null,
    summaryAt: null,
    labels: [],
  };
}

const account = {
  accountId: ACCOUNT,
  email: 'sam@example.test',
  displayName: 'Personal',
  provider: 'google',
  authed: true,
  primary: true,
  sync: { status: 'idle', corpusReady: true },
};

function obligation(index) {
  return {
    id: `obligation-${index}`,
    kind: 'action',
    state: 'open',
    source: 'mail',
    sourceKey: `mail:${ACCOUNT}:thread-${index}`,
    accountId: ACCOUNT,
    threadId: `thread-${index}`,
    title: index === 0 ? 'Bench home first item' : `Confirm the planting date ${index}`,
    asker: 'Studio North',
    why: 'They asked for an answer this week.',
    due: 'soon',
    dueAt: Date.now() + (index + 1) * 24 * HOUR,
    pushLevel: 'none',
    probability: 0.9,
    createdAt: Date.now() - HOUR,
    updatedAt: Date.now() - HOUR,
  };
}

const letter = {
  _id: 'bench-edition',
  kind: 'morning',
  generatedAt: Date.now() - 2 * HOUR,
  title: 'Bench edition',
  narrative: 'A quiet day with one plan to read.',
  sections: {},
  stats: { noise: 3 },
  status: 'ready',
  artifactStatus: 'ready',
  artifactSource: 'deterministic',
};

function calendarEvent() {
  const start = new Date();
  start.setHours(11, 0, 0, 0);
  return {
    providerEventId: 'bench-event',
    providerCalendarId: 'bench-calendar',
    accountId: ACCOUNT,
    title: 'Bench planning hour',
    startAt: start.getTime(),
    endAt: start.getTime() + HOUR,
    allDay: false,
    readOnly: true,
    status: 'confirmed',
  };
}

/** Convex query name to its answer. A name that is not here answers an empty list. */
const CONVEX = {
  'obligations:needsYou': () => ({
    enabled: true,
    timezone: 'America/New_York',
    items: Array.from({ length: 6 }, (_, index) => obligation(index)),
  }),
  'liveMail:listAccounts': () => ({ accounts: [account] }),
  'liveMail:listThreads': () => ({ items: Array.from({ length: 40 }, (_, index) => threadRow(index)) }),
  'liveMail:getThread': (args) => thread(args.threadId),
  'calendarData:liveCalendars': () => ({
    calendars: [
      {
        _id: 'bench-calendar',
        providerCalendarId: 'bench-calendar',
        accountId: ACCOUNT,
        name: 'Personal',
        isPrimary: true,
        readOnly: false,
        hidden: false,
      },
    ],
    syncStates: [
      { accountId: ACCOUNT, status: 'idle', lastSyncedAt: Date.now() - 60_000, updatedAt: Date.now() },
    ],
  }),
  'calendarData:liveEvents': () => [calendarEvent()],
  'calendarData:myDayEvents': () => [{ ...calendarEvent(), id: 'bench-day-event', title: 'Bench day event' }],
  'liveMail:categoryCounts': () => ({ counts: {} }),
  'boards:listDueCards': () => [],
  'boards:liveCardsForThread': () => [],
  'albatross:railAreas': () => [],
  'albatrossThreads:activity': () => [],
  'albatrossNotifications:currentCheckin': () => null,
  'albatrossWorkV2:railNeedsYouCount': () => ({ needsYou: 0 }),
  'mailAgents:count': () => 0,
  'albatrossNotifications:liveCenter': () => ({ notifications: [] }),
  'albatrossWorkV2:livePendingQuestions': () => [],
  'albatrossWorkV2:allWork': () => [],
  'albatrossWorkV2:executionSnapshot': () => ({ currentMove: null }),
  'albatrossWork:listApprovals': () => [],
  'albatrossStepRuns:openHandoffs': () => [],
  'mailAgents:attention': () => ({ accounts: [], agents: [], items: [], paused: false, more: false }),
};

const unknown = new Set();
function answer(name, args) {
  if (CONVEX[name]) return CONVEX[name](args);
  if (!unknown.has(name)) console.error(`[bench] No invented answer for ${name}`);
  unknown.add(name);
  return [];
}

const API = {
  '/api/brief/view': () => ({ stamp: 'idle', pending: null, revision: 'bench', report: letter }),
  '/api/chats': (url) =>
    url.searchParams.get('id')
      ? {
          ok: true,
          session: {
            _id: 'bench-chat',
            messages: [
              { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'What needs a reply today?' }] },
              {
                id: 'm2',
                role: 'assistant',
                parts: [{ type: 'text', text: 'Bench chat answer: one plan waits for you.' }],
              },
            ],
          },
        }
      : { sessions: [{ _id: 'bench-chat', title: 'Replies for today', updatedAt: Date.now() }] },
  '/api/nylas/status': () => ({ accounts: [account] }),
  '/api/calendar/resync': () => ({ ok: true, accounts: [] }),
};

const TOOLS = {
  list_accounts: () => ({ accounts: [account] }),
  list_smart_category: () => ({ items: Array.from({ length: 25 }, (_, index) => threadRow(index)) }),
  search_threads: () => ({ items: Array.from({ length: 25 }, (_, index) => threadRow(index)) }),
  get_thread: (body) => thread(body.threadId),
  list_smart_labels: () => ({ custom: [] }),
  resolve_photos: () => ({ photos: {} }),
  list_daily_reports: () => ({ reports: [letter] }),
};

/** A stand-in for Clerk's browser script: one signed-in person, after the same two waits. */
function clerkScript(token, claims, bytes) {
  // The real scripts are large. A comment of random text costs the same bytes on the wire.
  const padding = Buffer.from(crypto.getRandomValues(new Uint8Array(Math.round(bytes * 0.75)))).toString(
    'base64',
  );
  return `/*${padding}*/(()=>{
    const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));
    const user={id:${JSON.stringify(USER_ID)},fullName:'Sam Reed',firstName:'Sam',primaryEmailAddress:{emailAddress:'sam@example.test'}};
    const session={id:'sess_bench',status:'active',user,actor:null,factorVerificationAge:null,lastActiveOrganizationId:null,
      lastActiveToken:{jwt:{claims:${JSON.stringify(claims)}},getRawString:()=>${JSON.stringify(token)}},
      getToken:async()=>{await wait(${DELAYS.clerkToken});return ${JSON.stringify(token)}},checkAuthorization:()=>true};
    const client={id:'client_bench',sessions:[session],signedInSessions:[session],activeSessions:[session],lastActiveSessionId:session.id};
    const state=()=>({client:clerk.client,session:clerk.session,user:clerk.user,organization:clerk.organization});
    const noop=()=>{};
    const base={version:'6.0.0',loaded:false,status:'loading',instanceType:'production',isSignedIn:false,
      client:undefined,session:undefined,user:undefined,organization:undefined,__internal_lastEmittedResources:undefined,
      load:async()=>{await wait(${DELAYS.clerkLoad});clerk.client=client;clerk.session=session;clerk.user=user;clerk.organization=null;clerk.isSignedIn=true;clerk.loaded=true;clerk.status='ready';clerk.__internal_lastEmittedResources=state();for(const f of status)f('ready');for(const f of listeners)f(state())},
      addListener:(f,o)=>{listeners.add(f);if(clerk.loaded&&!o?.skipInitialEmit)f(state());return()=>listeners.delete(f)},
      on:(name,f,o)=>{if(name==='status'){status.add(f);if(o?.notify)f(clerk.status)}},off:(name,f)=>status.delete(f)};
    const listeners=new Set(),status=new Set();
    const clerk=new Proxy(base,{get:(t,k)=>k in t?t[k]:(typeof k==='string'&&/^(mount|unmount|open|close|__internal|__experimental)/.test(k)?noop:undefined)});
    window.Clerk=clerk;
  })();`;
}

const timestamp = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes.toString('base64');
};

/**
 * Enough of the Convex sync protocol for reads: Connect, Authenticate, and
 * ModifyQuerySet. A read before Authenticate fails, as the real functions do,
 * and it runs again after it.
 */
function convexSocket(log) {
  return {
    open(ws) {
      Object.assign(ws.data, {
        version: { querySet: 0, identity: 0, ts: 0 },
        queue: Promise.resolve(),
        active: new Map(),
      });
    },
    message(ws, raw) {
      const message = JSON.parse(String(raw));
      const { data } = ws;
      const step = (change, modifications) => {
        const from = data.version;
        const to = { ...from, ...change, ts: from.ts + 1 };
        data.version = to;
        const wire = (version) => ({ ...version, ts: timestamp(version.ts) });
        ws.send(
          JSON.stringify({
            type: 'Transition',
            startVersion: wire(from),
            endVersion: wire(to),
            modifications,
          }),
        );
      };
      const read = async (queries) => {
        await sleep(DELAYS.convexQuery);
        return queries.map(([queryId, { name, args }]) =>
          data.signedIn
            ? {
                type: 'QueryUpdated',
                queryId,
                value: answer(name, args ?? {}),
                logLines: [],
                journal: null,
              }
            : {
                type: 'QueryFailed',
                queryId,
                errorMessage: 'Not authenticated',
                logLines: [],
                journal: null,
              },
        );
      };
      if (message.type === 'Authenticate') {
        data.queue = data.queue.then(async () => {
          data.signedIn = message.tokenType !== 'None';
          step({ identity: message.baseVersion + 1 }, await read([...data.active]));
        });
      }
      if (message.type !== 'ModifyQuerySet') return;
      const added = [];
      for (const change of message.modifications) {
        if (change.type === 'Remove') data.active.delete(change.queryId);
        if (change.type !== 'Add') continue;
        const query = { name: change.udfPath.replace(/\.js:/, ':'), args: change.args[0] };
        log.push({ name: query.name, signedIn: Boolean(data.signedIn) });
        data.active.set(change.queryId, query);
        added.push([change.queryId, query]);
      }
      const work = read(added);
      data.queue = data.queue.then(async () => step({ querySet: message.newVersion }, await work));
    },
  };
}

/** Starts the stand-in on `port` in front of the Next server on `appPort`. */
export function startBenchServer({ port, appPort }) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    azp: `http://localhost:${port}`,
    exp: now + 86_400,
    iat: now - 10,
    nbf: now - 10,
    iss: 'https://clerk.bench.example',
    sid: 'sess_bench',
    sub: USER_ID,
    sts: 'active',
    v: 2,
  };
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', kid: 'bench', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
  const token = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'bench', alg: 'RS256', use: 'sig' }] };
  const clerk = clerkScript(token, claims, 90_000);
  const clerkUi = `/*${'x'.repeat(200)}*/window.__internal_ClerkUICtor=class{};`;
  const log = [];
  const script = (body) =>
    new Response(body, {
      headers: {
        'content-type': 'text/javascript',
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*',
      },
    });
  const server = serve({
    port,
    hostname: 'localhost',
    idleTimeout: 60,
    websocket: convexSocket(log),
    async fetch(request, self) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (/^\/api\/[\d.]+\/sync$/.test(path))
        return self.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 400 });
      if (path === '/__bench/clerk.js') return script(clerk);
      if (path === '/__bench/clerk-ui.js') return script(clerkUi);
      if (path.startsWith('/__bench/')) return Response.json(path.endsWith('/jwks') ? jwks : {});
      if (path.startsWith('/api/')) {
        const tool = path.startsWith('/api/tools/') ? path.slice('/api/tools/'.length) : null;
        const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
        await sleep((tool ? DELAYS.tools[tool] : DELAYS.api[path]) ?? DELAYS.otherApi);
        if (tool) return Response.json({ ok: true, result: TOOLS[tool]?.(body) ?? {} });
        return Response.json(API[path]?.(url) ?? { ok: true });
      }
      const target = `http://localhost:${appPort}${path}${url.search}`;
      const headers = new Headers(request.headers);
      headers.set('host', `localhost:${appPort}`);
      return fetch(target, { method: request.method, headers, redirect: 'manual', decompress: false });
    },
  });
  return { server, token, log };
}
