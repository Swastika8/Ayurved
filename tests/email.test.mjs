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

test('callers learn only whether a failure is worth retrying', async () => {
  for (const [status, retryable] of [[429, true], [503, true], [403, false], [422, false]]) {
    await assert.rejects(createMailer(env, async () => new Response('', { status })).send(message), { retryable });
  }
  await assert.rejects(createMailer(env, async () => { throw new TypeError(); }).send(message), { retryable: true });
  await assert.rejects(createMailer(env).send({ ...message, to: '' }), { retryable: false });
});
