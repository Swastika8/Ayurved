import { createRemoteJWKSet, jwtVerify } from 'jose';
import { handleAuthProxyRequest, parseSetCookies, serializeSetCookie } from '@neon/auth/server';

const publicActions = new Set(['public_site', 'photo', 'availability', 'snapshot', 'slot_list']);
const actions = new Set([
  ...publicActions, 'me', 'book', 'my_patients', 'my_appointments', 'cancel',
  'search_patients', 'patient_record', 'staff_appointments', 'set_visit_notes',
  'complete_visit', 'save_prescription', 'prescription', 'add_leave', 'remove_leave', 'leaves',
  'notifications', 'archive_patient', 'deletion_log', 'restore', 'export', 'audit',
  'save_site', 'set_visibility', 'save_review', 'review_drafts', 'add_review',
  'archive_site', 'add_photo', 'slot_add', 'slot_edit', 'slot_remove', 'slot_week',
  'second_step_setup', 'second_step_verify'
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxBodyBytes = 460000;
const authPrefix = '/api/clinic/auth/';
const photoPrefix = '/api/clinic/photos/';
const authRoutes = new Map([
  ['get-session', 'GET'], ['token', 'GET'], ['sign-in/email', 'POST'],
  ['sign-in/social', 'POST'], ['sign-out', 'POST'],
  ['email-otp/send-verification-otp', 'POST'], ['sign-in/email-otp', 'POST']
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(status, body) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' } });
}

async function readJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get('content-type') || '')) {
    throw new HttpError(415, 'JSON request required.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.body || []) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const input = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      input.set(chunk, offset);
      offset += chunk.length;
    }
    const body = JSON.parse(new TextDecoder().decode(input));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid JSON object.');
  }
}

export function validateConfig(env) {
  const databaseUrl = env.CLINIC_DATABASE_URL?.trim();
  const authUrl = env.CLINIC_NEON_AUTH_URL?.trim().replace(/\/$/, '');
  if (!databaseUrl && !authUrl) return null;
  if (!databaseUrl || !authUrl) throw new Error('Set CLINIC_DATABASE_URL and CLINIC_NEON_AUTH_URL together.');
  const database = new URL(databaseUrl);
  if (database.protocol !== 'postgresql:' || !database.hostname.endsWith('.neon.tech') ||
      !database.username || !database.password) throw new Error('Expected a Neon Postgres connection URL.');
  const auth = new URL(authUrl);
  if (auth.protocol !== 'https:' || !auth.hostname.endsWith('.neon.tech') ||
      !auth.pathname.endsWith('/auth') || auth.username || auth.password || auth.search || auth.hash) {
    throw new Error('Expected the HTTPS Neon Auth URL.');
  }
  const origin = env.CLINIC_ORIGIN || 'http://127.0.0.1:' + (env.PORT || 4173);
  const originUrl = new URL(origin);
  const loopback = ['127.0.0.1', 'localhost'].includes(originUrl.hostname);
  if (originUrl.origin !== origin || originUrl.username || originUrl.password ||
      !(originUrl.protocol === 'https:' || (loopback && originUrl.protocol === 'http:'))) {
    throw new Error('CLINIC_ORIGIN must be the exact HTTPS website origin or a local trial origin.');
  }
  return { databaseUrl: database.toString(), authUrl, origin };
}

function databaseError(error) {
  const code = error.code;
  if (code === '28000') return new HttpError(401, 'Your session has expired.');
  if (code === '42501') return new HttpError(403, 'Access denied.');
  if (code === 'CL001') return new HttpError(429, 'You already have 3 upcoming appointments. Cancel one before booking another, or call the clinic.');
  if (code === 'CL002') return new HttpError(429, 'You have reached the limit of 6 bookings in 24 hours. Please try again later or call the clinic.');
  if (code === '23505' || code === '23P01' || code === '40001') return new HttpError(409, 'Conflict. Refresh the data before retrying.');
  if (code === 'P0002') return new HttpError(404, 'Record unavailable.');
  if (typeof code === 'string' && (code.startsWith('22') || code.startsWith('23'))) {
    return new HttpError(400, 'The supplied details are invalid.');
  }
  return new HttpError(503, 'Clinic database is unavailable. Please try again.');
}

function decodeWebpBase64(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length > 420000) {
    throw new HttpError(400, 'Compressed WebP photo required.');
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length < 12 || bytes.length > 300000 ||
      bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) {
    throw new HttpError(400, 'Compressed WebP required.');
  }
  return bytes;
}

function encodeBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function createClinicService(config, { query, cookieSecret, photoStore = null }) {
  if (config && (!query || typeof cookieSecret !== 'string' || cookieSecret.length < 32)) {
    throw new Error('Database query and a secure authentication cookie secret are required.');
  }
  const jwks = config && createRemoteJWKSet(new URL(config.authUrl + '/.well-known/jwks.json'), { timeoutDuration: 8000 });
  const authIssuer = config && new URL(config.authUrl).origin;

  async function proxyAuth(req, pathname) {
    const route = pathname.slice(authPrefix.length);
    const origin = req.headers.get('origin');
    if (authRoutes.get(route) !== req.method) throw new HttpError(404, 'Unknown authentication endpoint.');
    if ((origin && origin !== config.origin) || (req.method === 'POST' && origin !== config.origin) ||
        new URL(req.url).origin !== config.origin || req.headers.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Request origin is not allowed.');
    }
    const headers = new Headers({ Origin: config.origin });
    for (const name of ['cookie', 'content-type', 'accept', 'user-agent', 'x-neon-client-info']) {
      const value = req.headers.get(name);
      if (value) headers.set(name, value);
    }
    const input = req.method === 'POST' ? await readJson(req) : undefined;
    if (route === 'email-otp/send-verification-otp' && input.type !== 'sign-in') throw new HttpError(400, 'Unsupported code type.');
    const body = input && JSON.stringify(input);
    const url = new URL(req.url);
    const response = await handleAuthProxyRequest({
      request: new Request(url, { method: req.method, headers, body, signal: AbortSignal.timeout(20000) }),
      path: route, baseUrl: config.authUrl, cookieSecret, sameSite: 'lax'
    });
    const bytes = await response.arrayBuffer();
    const responseHeaders = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    // Make provider cookies host-only on this local app. Preserve their Secure,
    // HttpOnly, expiration and SameSite attributes as set by the SDK.
    const cookies = response.headers.getSetCookie().flatMap(parseSetCookies).map(cookie => {
      delete cookie.domain;
      return serializeSetCookie(cookie);
    });
    for (const cookie of cookies) responseHeaders.append('Set-Cookie', cookie);
    for (const name of ['content-type', 'set-auth-jwt', 'set-auth-token']) {
      const value = response.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(bytes, { status: response.status, headers: responseHeaders });
  }

  async function identity(req) {
    const authorization = req.headers.get('authorization');
    if (!authorization) return null;
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
    const session = req.headers.get('x-clinic-session');
    if (!match || match[1].length > 16000 || typeof session !== 'string' || !uuid.test(session)) {
      throw new HttpError(401, 'Sign in required.');
    }
    try {
      const { payload } = await jwtVerify(match[1], jwks, {
        requiredClaims: ['sub', 'exp', 'iss', 'aud'],
        issuer: authIssuer,
        audience: authIssuer
      });
      if (!uuid.test(payload.sub) || payload.role !== 'authenticated') throw new Error();
      const signedSession = payload.session_id ?? payload.sid ?? payload.sessionId;
      if (signedSession && signedSession !== session) throw new Error();
      return { user: payload.sub, session };
    } catch (error) {
      console.info('[clinic auth] JWT verification rejected', { code: error.code || 'CLAIM_MISMATCH', claim: error.claim });
      if (['ERR_JWKS_TIMEOUT', 'ERR_JOSE_GENERIC'].includes(error.code) || error instanceof TypeError) {
        throw new HttpError(503, 'Sign-in could not be checked. Please try again.');
      }
      throw new HttpError(401, 'Your session has expired. Sign in again.');
    }
  }

  async function servePhoto(pathname) {
    const id = pathname.slice(photoPrefix.length);
    if (!uuid.test(id)) throw new HttpError(404, 'Photo unavailable.');
    let result;
    try {
      const rows = await query('select clinic_private.dispatch(null,null,$1::text,$2::jsonb) as result',
        ['photo', JSON.stringify({ id })]);
      result = rows[0].result;
    } catch (error) {
      throw databaseError(error);
    }
    const headers = {
      'Content-Type': 'image/webp',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    };
    if (result?.storage_key) {
      if (!photoStore) throw new HttpError(503, 'Photo storage is unavailable.');
      const obj = await photoStore.get(result.storage_key);
      if (!obj) throw new HttpError(404, 'Photo unavailable.');
      return new Response(obj.body, { status: 200, headers });
    }
    if (typeof result?.data === 'string') {
      const binary = atob(result.data.replace(/\s/g, ''));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Response(bytes, { status: 200, headers });
    }
    throw new HttpError(404, 'Photo unavailable.');
  }

  return async function clinicApi(req) {
    const url = new URL(req.url);
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/clinic/')) return null;
    try {
      if (pathname === '/api/clinic/status' && req.method === 'GET') {
        return json(200, { configured: Boolean(config), ...(config && { authUrl: config.origin + '/api/clinic/auth', provider: 'neon' }) });
      }
      if (!config) throw new HttpError(503, 'Clinic backend is not configured.');
      if (pathname.startsWith(photoPrefix) && req.method === 'GET') {
        return await servePhoto(pathname);
      }
      if (url.origin !== config.origin) throw new HttpError(403, 'Request origin is not allowed.');
      if (pathname.startsWith(authPrefix)) return await proxyAuth(req, pathname);
      if (req.method !== 'POST' || req.headers.get('origin') !== config.origin) throw new HttpError(403, 'Request origin is not allowed.');
      if (pathname !== '/api/clinic/rpc') throw new HttpError(404, 'Unknown clinic endpoint.');
      const body = await readJson(req);
      if (!actions.has(body.action)) throw new HttpError(400, 'Unknown clinic operation.');
      const actor = await identity(req);
      if (body.expected_user && actor?.user !== body.expected_user) throw new HttpError(401, 'The browser session has changed. Sign in again.');
      if (!publicActions.has(body.action) && !actor) throw new HttpError(401, 'Sign in required.');
      const data = body.data ?? {};
      if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new HttpError(400, 'Invalid operation data.');
      if (body.action === 'add_photo' && photoStore) {
        let me;
        try {
          const authRows = await query('select clinic_private.dispatch($1::uuid,$2::uuid,$3::text,$4::jsonb) as result',
            [actor.user, actor.session, 'me', '{}']);
          me = authRows[0].result;
        } catch (error) {
          throw databaseError(error);
        }
        if (me?.role !== 'admin') throw new HttpError(403, 'Admin access required.');
        const bytes = decodeWebpBase64(data.data);
        const photoId = crypto.randomUUID();
        const storageKey = `photos/${photoId}.webp`;
        await photoStore.put(storageKey, bytes, { contentType: 'image/webp' });
        try {
          const rows = await query('select clinic_private.dispatch($1::uuid,$2::uuid,$3::text,$4::jsonb) as result',
            [actor.user, actor.session, 'add_photo', JSON.stringify({
              id: photoId, title: data.title, target: data.target, storage_key: storageKey
            })]);
          return json(200, rows[0].result);
        } catch (error) {
          await photoStore.delete(storageKey).catch(() => {});
          throw databaseError(error);
        }
      }
      let result;
      try {
        const rows = await query('select clinic_private.dispatch($1::uuid,$2::uuid,$3::text,$4::jsonb) as result',
          [actor?.user ?? null, actor?.session ?? null, body.action, JSON.stringify(data)]);
        result = rows[0].result;
      } catch (error) {
        if (body.action === 'me') console.info('[clinic auth] Database identity check failed', { code: error.code });
        throw databaseError(error);
      }
      if (body.action === 'photo' && result?.storage_key) {
        if (!photoStore) throw new HttpError(503, 'Photo storage is unavailable.');
        const obj = await photoStore.get(result.storage_key);
        if (!obj) throw new HttpError(404, 'Photo unavailable.');
        const bytes = new Uint8Array(await obj.arrayBuffer());
        result = { data: encodeBase64(bytes) };
      }
      return json(200, result);
    } catch (error) {
      return json(error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : 'Internal clinic error.' });
    }
  };
}
