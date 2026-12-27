import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailer } from '../backend/email.mjs';

const env = { EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'key', EMAIL_FROM: 'Clinic <a@example.com>' };
const message = { to: 'b@example.com', subject: 'Hello', text: 'Body', idempotencyKey: 'visit-1' };

test('email stays off without settings and rejects partial or unknown settings', () => {
  assert.equal(createMailer({}), null);
  assert.throws(() => createMailer({ ...env, EMAIL_FROM: '' }));
  assert.throws(() => createMailer({ ...env, EMAIL_PROVIDER: 'constructor' }));
});

test('a message reaches the provider with its idempotency key', async () => {
  let sent;
  const mailer = createMailer(env, async (url, options) => { sent = { url, ...options }; return Response.json({ id: 'm1' }); });
  assert.deepEqual(await mailer.send(message), { id: 'm1' });
  assert.equal(sent.headers['Idempotency-Key'], 'visit-1');
  assert.deepEqual(JSON.parse(sent.body), { from: env.EMAIL_FROM, to: ['b@example.com'], subject: 'Hello', text: 'Body' });
});

test('zeptomail provider formats sender, textbody, Zoho auth header and client_reference', async () => {
  let sent;
  const mailer = createMailer(
    { ...env, EMAIL_PROVIDER: 'zeptomail', EMAIL_API_KEY: 'z-key' },
    async (url, options) => { sent = { url, ...options }; return Response.json({ request_id: 'req-9' }); }
  );
  assert.deepEqual(await mailer.send(message), { id: 'req-9' });
  assert.equal(sent.url, 'https://api.zeptomail.in/v1.1/email');
  assert.equal(sent.headers.Authorization, 'Zoho-enczapikey z-key');
  assert.deepEqual(JSON.parse(sent.body), {
    from: { name: 'Clinic', address: 'a@example.com' },
    to: [{ email_address: { address: 'b@example.com' } }],
    subject: 'Hello',
    textbody: 'Body',
    client_reference: 'visit-1'
  });
});

test('callers learn only whether a failure is worth retrying', async () => {
  for (const [status, retryable] of [[429, true], [503, true], [403, false], [422, false]]) {
    await assert.rejects(createMailer(env, async () => new Response('', { status })).send(message), { retryable });
  }
  await assert.rejects(createMailer(env, async () => { throw new TypeError(); }).send(message), { retryable: true });
  await assert.rejects(createMailer(env).send({ ...message, to: '' }), { retryable: false });
});
