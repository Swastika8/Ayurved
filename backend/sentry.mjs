// Lightweight Sentry envelope reporter using fetch (no bundle overhead, safe for Workers Free 10 ms CPU).
export function parseSentryDsn(dsn) {
  if (!dsn) return null;
  let url;
  try { url = new URL(dsn.trim()); } catch { return null; }
  const projectId = url.pathname.replace(/^\/+/, '');
  const publicKey = url.username;
  if (!publicKey || !projectId) return null;
  return {
    endpoint: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
    dsn: url.toString()
  };
}

export async function reportSentryError(env, error, context = {}, fetcher = fetch) {
  const parsed = parseSentryDsn(env?.SENTRY_DSN);
  if (!parsed) return false;
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const now = new Date().toISOString();
  const header = JSON.stringify({ event_id: eventId, sent_at: now, dsn: parsed.dsn });
  const itemHeader = JSON.stringify({ type: 'event' });
  const event = JSON.stringify({
    event_id: eventId,
    timestamp: now,
    platform: 'javascript',
    environment: env.CLINIC_ENV || 'production',
    level: 'error',
    exception: {
      values: [{
        type: error?.name || 'Error',
        value: String(error?.message || error || 'Unknown error').slice(0, 500)
      }]
    },
    tags: {
      route: String(context.route || ''),
      kind: String(context.kind || 'worker')
    }
  });
  try {
    const response = await fetcher(parsed.endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body: `${header}\n${itemHeader}\n${event}`
    });
    return response.ok;
  } catch {
    return false;
  }
}
