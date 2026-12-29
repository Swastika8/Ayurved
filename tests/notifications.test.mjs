import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNotificationEmail, dispatchDueNotifications } from '../backend/notifications.mjs';
import { EmailError } from '../backend/email.mjs';
import { parseSentryDsn, reportSentryError } from '../backend/sentry.mjs';

test('notification emails omit clinical data and keep non-PHI appointment timing', () => {
  const mail = formatNotificationEmail({
    kind: 'followup-reminder',
    visit_date: '2027-01-15',
    visit_time: '10:30',
    hospital: 'Swasthyam'
  });
  assert.equal(mail.subject, 'Follow-up appointment reminder · Swasthyam');
  assert.match(mail.text, /2027-01-15 at 10:30 IST/);
});

test('dispatchDueNotifications sends email via mailer, marks sent, and defers SMS/WhatsApp without burning attempts', async () => {
  const marked = [];
  const notices = [
    { id: 'n1', claim_id: 'lease1', kind: 'appointment-confirmation', channel: 'email', destination: 'a@example.com', visit_date: '2027-01-10', visit_time: '09:00', hospital: 'Swasthyam', attempts: 0 },
    { id: 'n2', claim_id: 'lease2', kind: 'followup-reminder', channel: 'email', destination: 'b@example.com', visit_date: '2027-01-12', visit_time: '10:00', hospital: 'Swasthyam', attempts: 0 },
    { id: 'n3', kind: 'appointment-confirmation', channel: 'whatsapp', destination: '9000000001', visit_date: '2027-01-10', visit_time: '09:30', hospital: 'Swasthyam', attempts: 0 }
  ];
  const query = async (sql, params) => {
    if (sql.includes("'due_notifications'")) { assert.deepEqual(JSON.parse(params[0]).channels, ['email']); return [{ notices }]; }
    if (sql.includes("'mark_notification'")) {
      marked.push(JSON.parse(params[0]));
      return [{ dispatch: { updated: true } }];
    }
    throw new Error('Unexpected SQL');
  };
  const mailer = {
    async send({ to, idempotencyKey }) {
      assert.ok(idempotencyKey.startsWith('clinic-notif-'));
      if (to === 'b@example.com') throw new EmailError('Rate limited', true);
      return { id: 'msg-123' };
    }
  };
  const summary = await dispatchDueNotifications({ query, mailer });
  assert.deepEqual(summary, { checked: 3, sent: 1, failed: 0, deferred: 2 });
  assert.equal(marked.length, 2);
  assert.deepEqual(marked[0], { internal: 'cron', id: 'n1', claim_id: 'lease1', status: 'sent', provider_id: 'msg-123' });
  assert.deepEqual(marked[1], { internal: 'cron', id: 'n2', claim_id: 'lease2', status: 'preview', error: 'Rate limited' });
});

test('Sentry DSN parser and reporter stay silent when unconfigured and send an envelope when configured', async () => {
  assert.equal(parseSentryDsn(''), null);
  assert.equal(await reportSentryError({}, new Error('boom')), false);
  let sent;
  const ok = await reportSentryError(
    { SENTRY_DSN: 'https://abc123@o123.ingest.sentry.io/456', CLINIC_ENV: 'trial' },
    new Error('Database timeout'),
    { route: '/api/clinic/rpc', kind: 'fetch' },
    async (url, opts) => { sent = { url, opts }; return new Response('', { status: 200 }); }
  );
  assert.equal(ok, true);
  assert.equal(sent.url, 'https://o123.ingest.sentry.io/api/456/envelope/');
  assert.match(sent.opts.body, /Database timeout/);
});

test('no provider leaves notices unclaimed', async () => {
  const result = await dispatchDueNotifications({ query: () => assert.fail('unexpected claim') });
  assert.equal(result.checked, 0);
});

test('a failed acknowledgement does not requeue an accepted email', async () => {
  const statuses = [];
  const query = async (sql, params) => {
    if (sql.includes('due_notifications')) return [{ notices: [{ id: 'one', channel: 'email' }] }];
    statuses.push(JSON.parse(params[0]).status);
    throw new Error('database unavailable');
  };
  await assert.rejects(dispatchDueNotifications({ query, mailer: { send: async () => ({ id: 'accepted' }) } }), /database unavailable/);
  assert.deepEqual(statuses, ['sent']);
});

test('Worker reports handled server failures without request identifiers', async t => {
  const worker = (await import('../worker.mjs')).default;
  const events = [], pending = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    events.push(options.body);
    return new Response('');
  });
  const ctx = { waitUntil: task => pending.push(task) };
  const env = { SENTRY_DSN: 'https://abc123@o123.ingest.sentry.io/456', API_LIMIT: { limit: async () => ({ success: true }) } };
  const response = await worker.fetch(new Request('https://example.org/api/clinic/photos/private-id'), env, ctx);
  await Promise.all(pending);
  assert.equal(response.status, 503);
  assert.equal(events.length, 1);
  assert.match(events[0], /photo returned HTTP 503/);
  assert.doesNotMatch(events[0], /private-id/);
});

test('Worker limits login and other API requests separately', async () => {
  const worker = (await import('../worker.mjs')).default;
  const used = [];
  const limiter = name => ({ limit: async ({ key }) => { used.push([name, key]); return { success: false }; } });
  const env = { AUTH_LIMIT: limiter('auth'), API_LIMIT: limiter('api') };
  for (const path of ['rpc', 'auth/get-session', 'auth/sign-in/email', 'auth/email-otp/send-verification-otp']) {
    const response = await worker.fetch(new Request('https://example.org/api/clinic/' + path, { headers: { 'cf-connecting-ip': '192.0.2.1' } }), env);
    assert.equal(response.status, 429);
  }
  assert.deepEqual(used, ['api', 'api', 'auth', 'auth'].map(name => [name, '192.0.2.1']));
});
