import { EmailError } from './email.mjs';

const kindMeta = {
  'appointment-confirmation': {
    subject: h => `Appointment confirmed · ${h}`,
    line: (d, t) => `Your in-clinic appointment is confirmed for ${d} at ${t} IST.`
  },
  'appointment-cancelled': {
    subject: h => `Appointment cancelled · ${h}`,
    line: (d, t) => `Your appointment scheduled for ${d} at ${t} IST has been cancelled.`
  },
  'appointment-rescheduled': {
    subject: h => `Appointment rescheduled · ${h}`,
    line: (d, t) => `Your appointment has been moved to ${d} at ${t} IST.`
  },
  'followup-reminder': {
    subject: h => `Follow-up appointment reminder · ${h}`,
    line: (d, t) => `Reminder: your follow-up appointment is on ${d} at ${t} IST.`
  },
  'doctor-leave': {
    subject: h => `Doctor availability update · ${h}`,
    line: (d, t) => `The doctor is unavailable on ${d} (your ${t} IST slot). Please contact the clinic to reschedule.`
  }
};

// Keep patient symptoms, notes and prescriptions out of emails (privacy & provider retention limits).
export function formatNotificationEmail(notice) {
  const hospital = notice.hospital || 'Swasthyam';
  const meta = kindMeta[notice.kind] || {
    subject: h => `Appointment update · ${h}`,
    line: (d, t) => `Update regarding your appointment on ${d} at ${t} IST.`
  };
  return {
    subject: meta.subject(hospital),
    text: `${hospital}\n\n${meta.line(notice.visit_date, notice.visit_time)}\n\nPlease contact the clinic if you need assistance.`
  };
}

export async function dispatchDueNotifications({ query, mailer = null, smsSender = null, whatsappSender = null }) {
  const senders = { email: mailer, sms: smsSender, whatsapp: whatsappSender };
  const channels = Object.keys(senders).filter(channel => senders[channel]);
  let sent = 0, failed = 0, deferred = 0;
  if (!channels.length) return { checked: 0, sent, failed, deferred };
  const rows = await query(
    "select clinic_private.dispatch(null, null, 'due_notifications', $1::jsonb) as notices",
    [JSON.stringify({ internal: 'cron', channels })]
  );
  const notices = rows?.[0]?.notices || [];
  for (const notice of notices) {
    const sender = senders[notice.channel];
    if (!sender) { deferred++; continue; }
    const mark = (status, extra) => query(
      "select clinic_private.dispatch(null, null, 'mark_notification', $1::jsonb)",
      [JSON.stringify({ internal: 'cron', id: notice.id, claim_id: notice.claim_id, status, ...extra })]
    );
    let reply;
    try {
      reply = await sender.send(notice.channel === 'email' ? {
        to: notice.destination,
        ...formatNotificationEmail(notice),
        idempotencyKey: 'clinic-notif-' + notice.id
      } : notice);
    } catch (error) {
      const retryable = error instanceof EmailError ? error.retryable : error.retryable !== false;
      await mark(retryable ? 'preview' : 'failed', { error: error.message || 'Delivery failed.' });
      if (!retryable || notice.attempts + 1 >= 3) failed++;
      else deferred++;
      continue;
    }
    // An acknowledgement failure must not immediately requeue an accepted message.
    await mark('sent', { provider_id: reply?.id || '' });
    sent++;
  }
  return { checked: notices.length, sent, failed, deferred };
}
