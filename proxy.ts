import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import type { NextFetchEvent } from 'next/server';
import { NextRequest, NextResponse } from 'next/server';
import { envFlag, isDevelopmentRuntime } from './lib/hosted/controls';
import { NATIVE_BROWSER_COOKIE, verifyNativeBrowserAccess } from './lib/native/browser-access';
import {
  buildContentSecurityPolicy,
  CSP_NONCE_HEADER,
  continuesToPage,
  createCspNonce,
  cspHeaderName,
  cspMode,
  isDocumentCspPath,
  isLoopbackHost,
  withMiddlewareRequestHeaders,
} from './lib/security/csp';

const hasClerkKeys = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);

// Every route here authenticates its caller in the handler, or is public by
// design. tests/proxy-public-routes.test.ts fails when a route handler uses a
// non-Clerk credential but is missing from this list.
export const isPublicRoute = createRouteMatcher([
  '/__clerk(.*)',
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/native/session',
  '/api/healthz',
  '/api/clerk/webhook',
  '/api/nylas/callback',
  '/api/nylas/webhook',
  '/api/billing/webhook',
  // Google Cross-Account Protection: the handler verifies Google's signature.
  '/api/google/risc',
  // Google push (Pub/Sub for Gmail, channels for Calendar and Drive). The
  // handler checks the Pub/Sub OIDC token or the channel token.
  '/api/google/push/(.*)',
  // Convex scheduled actions call these; they authenticate with the internal
  // secret in-handler, so they must bypass Clerk (which would 302 → sign-in).
  '/api/cron(.*)',
  // Operator and Convex calls with the internal secret, checked in-handler.
  '/api/mail/corpus/backfill',
  '/api/mail/corpus/reconcile',
  // The AutoFill extension has no Clerk session. The handler accepts a
  // consume-scoped token, or else the Clerk session of the app.
  '/api/mobile/one-time-codes/consume',
  // The Inbox widget has no Clerk session either. These two handlers accept
  // only a widget token; the route that makes the token stays protected.
  '/api/mobile/widget/inbox',
  '/api/mobile/widget/inbox/action',
  // Provider redirects can arrive with no Clerk cookie (native web sessions).
  // The single-use, short-lived OAuth state is the credential.
  '/api/mcp/oauth/callback',
  '/api/files/oauth/callback',
  '/privacy',
  '/terms',
  '/support',
  '/pricing',
  // Public read-only board links: the token in the path is the credential.
  '/b/(.*)',
]);

const passthroughProxy = (_req: NextRequest) => NextResponse.next();

const protectedProxy = clerkMiddleware(
  async (auth, req) => {
    if (!isPublicRoute(req) && !isOfficeServerRoute(req.nextUrl.pathname)) {
      await auth.protect({
        unauthenticatedUrl: new URL('/sign-in', req.url).toString(),
      });
    }
    return NextResponse.next();
  },
  {
    frontendApiProxy: {
      enabled: Boolean(process.env.NEXT_PUBLIC_CLERK_PROXY_URL && isDevelopmentRuntime()),
    },
  },
);

export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  const nativeBrowser = await verifyNativeBrowserAccess(
    req.cookies.get(NATIVE_BROWSER_COOKIE)?.value,
    req.nextUrl.origin,
    process.env.LAB86_CONVEX_INTERNAL_SECRET,
  );
  const basicAuth = nativeBrowser ? NextResponse.next() : await basicAuthOrNext(req);
  if (basicAuth.status !== 200) return basicAuth;

  // Development basic auth makes browsers attach `Authorization: Basic ...` to every
  // same-origin request. Clerk rejects requests that carry both `Origin` and
  // `Authorization`, and its server SDK prefers the header over the session
  // cookie, so the credential must not reach Clerk after it has been verified.
  let forwarded = req;
  const [scheme] = (req.headers.get('authorization') || '').split(/\s+/, 2);
  if (scheme?.toLowerCase() === 'basic') {
    const headers = new Headers(req.headers);
    headers.delete('authorization');
    forwarded = new NextRequest(req, { headers, duplex: 'half' } as ConstructorParameters<
      typeof NextRequest
    >[1]);
  }

  const response =
    (hasClerkKeys ? await protectedProxy(forwarded, event) : passthroughProxy(forwarded)) ??
    NextResponse.next();
  return applyDocumentCsp(forwarded, response);
}

// A fresh nonce and policy for each page request (lib/security/csp.ts). The
// page render gets both through request headers: Next.js reads the nonce from
// the policy for its own scripts, and the root layout reads x-nonce.
export function applyDocumentCsp(req: NextRequest, response: Response) {
  const mode = cspMode();
  if (mode === 'off' || !isDocumentCspPath(req.nextUrl.pathname)) return response;
  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    development: process.env.NODE_ENV !== 'production',
    upgradeInsecureRequests: !isLoopbackHost(req.nextUrl.hostname),
  });
  const header = cspHeaderName(mode);
  try {
    response.headers.set(header, policy);
    if (continuesToPage(response)) {
      withMiddlewareRequestHeaders(response, req.headers, {
        [CSP_NONCE_HEADER]: nonce,
        [header.toLowerCase()]: policy,
      });
    }
  } catch {
    // Response.redirect() and Response.error() have read-only headers; a
    // redirect renders no page, so it needs no policy.
  }
  return response;
}

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/__clerk/(.*)',
    '/(api|trpc)(.*)',
  ],
};

/**
 * Compares the SHA-256 digests of two strings, byte by byte through all 32
 * bytes. The time depends on neither where the strings differ nor the length
 * of the configured value, so a caller cannot learn the secret or its length.
 */
export async function constantTimeEqual(a: string, b: string) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function basicAuthOrNext(req: Request) {
  const url = new URL(req.url);
  if (!shouldRequireBasicAuth(req, url.pathname)) return NextResponse.next();

  const user = process.env.LAB86_BASIC_AUTH_USER || '';
  const password = process.env.LAB86_BASIC_AUTH_PASSWORD || '';
  if (!user || !password) {
    return new NextResponse('Development basic auth is not configured.', { status: 503 });
  }

  const authHeader = req.headers.get('authorization') || '';
  const [scheme, encoded] = authHeader.split(/\s+/, 2);
  if (scheme?.toLowerCase() === 'basic' && encoded) {
    const decoded = decodeBase64(encoded);
    if (await constantTimeEqual(decoded, `${user}:${password}`)) return NextResponse.next();
  }

  return new NextResponse('Authentication required.', {
    status: 401,
    headers: {
      'www-authenticate': 'Basic realm="lab86-mail development", charset="UTF-8"',
    },
  });
}

export function shouldRequireBasicAuth(req: Request, pathname: string) {
  if (process.env.LAB86_MAIL_DISABLE_BASIC_AUTH === '1' && isBasicAuthBypassAllowed(req)) return false;
  if (!envFlag('LAB86_MAIL_REQUIRE_BASIC_AUTH')) return false;
  if (pathname === '/api/healthz') return false;
  // These exact endpoints authenticate expiring, document-bound capabilities
  // (and callback JWTs) in their handlers. Other Office routes stay protected.
  if (isOfficeServerRoute(pathname)) return false;
  const [authorizationScheme, bearerToken] = (req.headers.get('authorization') || '').split(/\s+/, 2);
  // Native clients authenticate API requests with a Clerk session token. Do
  // not challenge those requests for development-only Basic credential;
  // clerkMiddleware still validates the bearer token immediately afterwards.
  if (pathname.startsWith('/api/') && authorizationScheme?.toLowerCase() === 'bearer' && bearerToken) {
    return false;
  }
  if (pathname === '/api/clerk/webhook') return false;
  // Convex validates Clerk JWTs by fetching the issuer's OIDC discovery
  // document server-to-server — it can never present development basic auth.
  // With the proxy URL as the issuer, /__clerk must be reachable bare, or
  // every browser live query fails ("Auth provider discovery ... 401").
  // The Clerk Frontend API behind it is public by design.
  if (pathname.startsWith('/__clerk')) return false;
  // Nylas deliveries authenticate via HMAC signature in the route handler;
  // the challenge GET and signed POSTs come from Nylas servers, which can
  // never satisfy development basic auth.
  if (pathname === '/api/nylas/webhook') return false;
  if (pathname === '/api/billing/webhook') return false;
  // Google signs each security event token; the handler verifies it.
  if (pathname === '/api/google/risc') return false;
  // Google push deliveries come from Google servers, which can never satisfy
  // development basic auth. The handler checks the OIDC or channel token.
  if (pathname.startsWith('/api/google/push/')) return false;
  // Internal cron callbacks authenticate via the internal secret, not basic auth.
  if (pathname.startsWith('/api/cron')) return false;
  return true;
}

export function isOfficeServerRoute(pathname: string) {
  return (
    /^\/api\/office\/[a-zA-Z0-9-]+\/(?:callback|content)$/u.test(pathname) ||
    /^\/api\/office\/wopi\/[a-zA-Z0-9-]+(?:\/contents)?$/u.test(pathname)
  );
}

export function isBasicAuthBypassAllowed(req: Request) {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return isLocalBasicAuthBypassHost(req);
}

export function isLocalBasicAuthBypassHost(req: Request) {
  const url = new URL(req.url);
  const host = req.headers.get('host') || url.host;
  const hostname = hostnameWithoutPort(host);
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1' ||
    hostname.endsWith('.localhost') ||
    hostname === 'albatross.lab86.io'
  );
}

function hostnameWithoutPort(host: string) {
  const normalized = host.trim().toLowerCase();
  if (normalized.startsWith('[')) {
    const closeBracket = normalized.indexOf(']');
    return closeBracket === -1 ? normalized : normalized.slice(0, closeBracket + 1);
  }
  const colonCount = [...normalized].filter((char) => char === ':').length;
  if (colonCount > 1) return normalized;
  return normalized.replace(/:\d+$/, '');
}

function decodeBase64(value: string) {
  try {
    return atob(value);
  } catch {
    return '';
  }
}
