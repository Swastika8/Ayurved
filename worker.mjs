import { neon } from '@neondatabase/serverless';
import { createClinicService, validateConfig } from './backend/clinic-service.mjs';
import { createMailer } from './backend/email.mjs';
import { dispatchDueNotifications } from './backend/notifications.mjs';
import { reportSentryError } from './backend/sentry.mjs';

let clinic;
function createQuery(env) {
  const config = validateConfig(env);
  const sql = config && neon(config.databaseUrl);
  return {
    config,
    query: (statement, params) => sql.query(statement, params, {
      fetchOptions: { signal: AbortSignal.timeout(20000) }
    })
  };
}

function createPhotoStore(bucket) {
  if (!bucket) return null;
  return {
    put: (key, bytes, { contentType }) => bucket.put(key, bytes, { httpMetadata: { contentType } }),
    get: key => bucket.get(key),
    delete: key => bucket.delete(key)
  };
}

function getClinic(env) {
  if (!clinic) {
    const { config, query } = createQuery(env);
    clinic = createClinicService(config, {
      cookieSecret: env.CLINIC_AUTH_COOKIE_SECRET,
      query,
      photoStore: createPhotoStore(env.CLINIC_PHOTOS)
    });
  }
  return clinic;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && env.CLINIC_ORIGIN?.startsWith('https:')) {
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }
    if (url.pathname.startsWith('/api/clinic/')) {
      try {
        // AUTH_LIMIT guards login codes, the daily email quota and passwords; API_LIMIT guards the database.
        const limiter = /^\/api\/clinic\/auth\/(sign-in|email-otp)\//.test(url.pathname) ? env.AUTH_LIMIT : env.API_LIMIT;
        if (!(await limiter.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' })).success) {
          return Response.json({ error: 'Too many requests. Wait a minute and try again.' }, {
            status: 429, headers: { 'Cache-Control': 'no-store' }
          });
        }
        const response = await getClinic(env)(request);
        if (response.status >= 500) {
          // Report handled failures without including request data or patient identifiers.
          const route = url.pathname.startsWith('/api/clinic/photos/') ? 'photo'
            : url.pathname.startsWith('/api/clinic/auth/') ? 'auth' : 'rpc';
          ctx?.waitUntil?.(reportSentryError(env, new Error(`Clinic ${route} returned HTTP ${response.status}`), { route, kind: 'fetch' }));
        }
        return response;
      } catch (error) {
        console.error('Clinic Worker failed:', error.message);
        ctx?.waitUntil?.(reportSentryError(env, error, { route: url.pathname, kind: 'fetch' }));
        return Response.json({ error: 'Clinic backend is temporarily unavailable.' }, {
          status: 503, headers: { 'Cache-Control': 'no-store' }
        });
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event, env, ctx) {
    const task = (async () => {
      const { config, query } = createQuery(env);
      if (!config) return;
      const mailer = createMailer(env);
      await dispatchDueNotifications({ query, mailer });
    })().catch(error => {
      console.error('Scheduled notification dispatch failed:', error.message);
      return reportSentryError(env, error, { route: 'scheduled', kind: 'cron' });
    });
    ctx?.waitUntil?.(task);
    await task;
  }
};
