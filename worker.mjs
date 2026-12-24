import { neon } from '@neondatabase/serverless';
import { createClinicService, validateConfig } from './backend/clinic-service.mjs';

let clinic;
function getClinic(env) {
  if (!clinic) {
    const config = validateConfig(env);
    const sql = config && neon(config.databaseUrl);
    clinic = createClinicService(config, {
      cookieSecret: env.CLINIC_AUTH_COOKIE_SECRET,
      query: (statement, params) => sql.query(statement, params, {
        fetchOptions: { signal: AbortSignal.timeout(20000) }
      })
    });
  }
  return clinic;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && env.CLINIC_ORIGIN?.startsWith('https:')) {
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }
    if (url.pathname.startsWith('/api/clinic/')) {
      try {
        return await getClinic(env)(request);
      } catch (error) {
        console.error('Clinic Worker failed:', error.message);
        return Response.json({ error: 'Clinic backend is temporarily unavailable.' }, {
          status: 503, headers: { 'Cache-Control': 'no-store' }
        });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
