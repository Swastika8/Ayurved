// The only file that knows an email provider's API. Callers use createMailer(env).send(...).
// To switch provider, add a function to `providers` and change EMAIL_PROVIDER, EMAIL_API_KEY and EMAIL_FROM.
// Login codes do not pass through here: Neon Auth sends them using its own SMTP settings.

export class EmailError extends Error {
  constructor(message, retryable) {
    super(message);
    this.retryable = retryable;
  }
}

function parseSender(from) {
  const match = /^\s*(.+?)\s*<([^<>@\s]+@[^<>@\s]+)>\s*$/.exec(from);
  return match ? { name: match[1].replace(/^["']|["']$/g, ''), address: match[2] } : { address: from.trim() };
}

// Each provider turns a message into a request and reads the message ID from the reply.
const providers = {
  resend: {
    request: ({ from, to, subject, text, idempotencyKey }, apiKey) => ['https://api.resend.com/emails', {
      headers: { Authorization: 'Bearer ' + apiKey, 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ from, to: [to], subject, text })
    }],
    id: reply => reply.id
  },
  zeptomail: {
    request: ({ from, to, subject, text, idempotencyKey }, apiKey, env) => [
      env.EMAIL_ENDPOINT || 'https://api.zeptomail.in/v1.1/email',
      {
        headers: { Accept: 'application/json', Authorization: 'Zoho-enczapikey ' + apiKey },
        body: JSON.stringify({
          from: parseSender(from),
          to: [{ email_address: { address: to } }],
          subject,
          textbody: text,
          client_reference: idempotencyKey
        })
      }
    ],
    id: reply => reply.request_id || reply.data?.[0]?.message_id || ''
  }
};

// Returns null when email is not configured, so callers can keep messages as previews.
export function createMailer(env, fetcher = fetch) {
  const { EMAIL_PROVIDER: name, EMAIL_API_KEY: apiKey, EMAIL_FROM: from } = env;
  if (!name && !apiKey && !from) return null;
  if (!Object.hasOwn(providers, name ?? '') || !apiKey || !from) {
    throw new Error('Set EMAIL_PROVIDER to a supported provider, with EMAIL_API_KEY and EMAIL_FROM.');
  }
  const provider = providers[name];
  return {
    // idempotencyKey must stay the same when one message is retried, so it is not delivered twice.
    async send({ to, subject, text, idempotencyKey }) {
      if (!to || !subject || !text || !idempotencyKey) throw new EmailError('Incomplete email.', false);
      const [url, options] = provider.request({ from, to, subject, text, idempotencyKey }, apiKey, env);
      let response;
      try {
        response = await fetcher(url, { method: 'POST', signal: AbortSignal.timeout(10000), ...options,
          headers: { 'Content-Type': 'application/json', ...options.headers } });
      } catch {
        throw new EmailError('The email provider could not be reached.', true);
      }
      if (!response.ok) {
        throw new EmailError('The email provider refused the message: ' + response.status,
          response.status === 429 || response.status >= 500);
      }
      return { id: provider.id(await response.json().catch(() => ({}))) };
    }
  };
}
