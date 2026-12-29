// Runs clinic_private.dispatch against a real database; every change is rolled back.
// CLINIC_TEST_DATABASE_URL must be the owner URL of a disposable Neon branch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID as uuid } from 'node:crypto';
import pg from 'pg';

const connectionString = process.env.CLINIC_TEST_DATABASE_URL;
if (!connectionString) throw new Error('Set CLINIC_TEST_DATABASE_URL to a disposable branch.');
const db = new pg.Client({ connectionString });
const users = {};
let secondStep; // neon/paused/staff_second_step.sql is applied
const day = '2027-06-14', other = '2027-06-15';

const call = async (user, action, data = {}) =>
  (await db.query('select clinic_private.dispatch($1,$2,$3,$4) r', [users[user]?.id, users[user]?.session, action, data])).rows[0].r;
async function fails(code, ...args) {
  await db.query('savepoint attempt');
  await assert.rejects(call(...args), error => (assert.equal(error.code, code, error.message), true));
  await db.query('rollback to attempt');
}
const visit = (time, extra = {}) => ({
  request_id: uuid(), date: day, time, name: 'Fictional Patient', phone: '9000000123', email: '', age: 40, gender: 'female',
  city: 'Pune', symptoms: 'Made-up symptoms', visit_type: 'first', channel: 'sms', consent: true, ...extra
});
const slot = async (time, date = day) =>
  (await db.query('select id from clinic_private.slots where date=$1 and time=$2', [date, time])).rows[0].id;
const notices = async (id, kind) => (await db.query(
  `select due_at::text from clinic_private.notifications where visit_id=$1 and kind=$2 and status='preview'`, [id, kind])).rows;

test.before(async () => {
  await db.connect();
  await db.query('begin');
  secondStep = (await db.query(`select to_regclass('clinic_private.staff_second_step') is not null as applied`)).rows[0].applied;
  for (const [name, role] of [['patient'], ['rival'], ['doctor', 'doctor'], ['admin', 'admin']]) {
    const user = users[name] = { id: uuid(), session: uuid() };
    await db.query('insert into neon_auth."user"(id,name,email,"emailVerified") values($1,$2,$3,false)', [user.id, name, `${user.id}@example.com`]);
    await db.query(`insert into neon_auth."session"(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 hour',$2,now(),$3)`, [user.session, uuid(), user.id]);
    if (role) {
      await db.query('insert into clinic_private.staff(user_id,role) values($1,$2)', [user.id, role]);
      if (secondStep) await db.query('insert into clinic_private.staff_verified_sessions(session_id,user_id) values($1,$2)', [user.session, user.id]);
    }
  }
});
test.after(async () => {
  await db.query('rollback');
  await db.end();
});
test.beforeEach(() => db.query('savepoint each_test'));
test.afterEach(() => db.query('rollback to each_test'));

test('the same name and phone never merges patients unless a record is chosen', async () => {
  const first = await call('doctor', 'book', visit('09:00'));
  const second = await call('doctor', 'book', visit('09:30', { age: 12, city: 'Mumbai' }));
  assert.notEqual(second.patient_id, first.patient_id);
  const chosen = await call('doctor', 'book', visit('10:00', { patient_id: first.patient_id, age: 99, city: 'Delhi', email: 'gap@example.com' }));
  assert.equal(chosen.patient_id, first.patient_id);
  const { rows: [saved] } = await db.query('select age,city,email from clinic_private.patients where id=$1', [first.patient_id]);
  assert.deepEqual(saved, { age: 40, city: 'Pune', email: 'gap@example.com' });
  await fails('42501', 'rival', 'book', visit('10:30', { patient_id: first.patient_id }));
});

test('a stale reschedule cannot move the next patient in that slot', async () => {
  const first = await call('patient', 'book', visit('09:00'));
  const id = await slot('09:00');
  const move = visit_id => ({ id, date: other, time: '09:00', confirmation: 'delete', visit_id });
  await call('patient', 'cancel', { id: first.id, confirmation: 'delete' });
  await fails('23505', 'doctor', 'slot_edit', move(first.id));
  const next = await call('rival', 'book', visit('09:00'));
  await fails('23505', 'doctor', 'slot_edit', move(first.id));
  await fails('23505', 'doctor', 'slot_edit', move(null));
  assert.equal((await call('doctor', 'slot_edit', move(next.id))).id, next.id);
});

test('stale visit notes are rejected instead of overwriting newer ones', async () => {
  const { id, version } = await call('patient', 'book', visit('09:00'));
  const saved = await call('doctor', 'set_visit_notes', { id, version, notes: 'Newer', medicines: 'A' });
  await fails('40001', 'admin', 'set_visit_notes', { id, version, notes: 'Older', medicines: '' });
  await fails('40001', 'admin', 'set_visit_notes', { id, notes: 'No version', medicines: '' });
  assert.equal((await call('admin', 'set_visit_notes', { id, version: saved.version, notes: 'Next' })).medicines, 'A');
});

test('a patient account holds at most three upcoming visits; staff are not limited', async () => {
  const request = visit('09:00');
  const first = await call('patient', 'book', request);
  await call('patient', 'book', visit('09:30'));
  await call('patient', 'book', visit('10:00'));
  await fails('CL001', 'patient', 'book', visit('10:30'));
  assert.equal((await call('patient', 'book', request)).id, first.id);
  await call('patient', 'cancel', { id: first.id, confirmation: 'delete' });
  await call('patient', 'book', visit('10:30'));
  for (const time of ['11:00', '11:30', '14:00', '14:30']) await call('doctor', 'book', visit(time));
});

test('prescriptions save once per request, open individually and stay immutable', async () => {
  const { patient_id } = await call('patient', 'book', visit('09:00'));
  const sheet = { request_id: uuid(), patient_id, text: 'Made-up', strokes: [{ tool: 'pen', points: [] }] };
  const saved = await call('doctor', 'save_prescription', sheet);
  assert.equal((await call('doctor', 'save_prescription', sheet)).id, saved.id);
  const listed = (await call('doctor', 'snapshot')).prescriptions.find(row => row.id === saved.id);
  assert.equal('strokes' in listed, false);
  assert.deepEqual((await call('doctor', 'prescription', { id: saved.id })).strokes, sheet.strokes);
  await fails('42501', 'patient', 'prescription', { id: saved.id });
  await db.query('savepoint attempt');
  await assert.rejects(db.query('update clinic_private.prescriptions set text=$1 where id=$2', ['x', saved.id]), { code: '42501' });
  await db.query('rollback to attempt');
});

test('restoring a rescheduled follow-up revives only its current reminder', async () => {
  const { id } = await call('patient', 'book', visit('09:00', { visit_type: 'followup' }));
  await call('doctor', 'slot_edit', { id: await slot('09:00'), date: other, time: '09:00', confirmation: 'delete', visit_id: id });
  await call('patient', 'cancel', { id, confirmation: 'delete' });
  const entry = (await call('admin', 'deletion_log')).find(row => row.target_id === id);
  await call('admin', 'restore', { id: entry.id });
  assert.deepEqual(await notices(id, 'followup-reminder'), [{ due_at: '2027-06-13' }]);
});

test('leave notices follow the leave when it is removed and restored', async () => {
  const { id } = await call('patient', 'book', visit('09:00'));
  const leave = await call('doctor', 'add_leave', { start: day, end: day, confirmation: 'delete' });
  assert.equal((await notices(id, 'doctor-leave')).length, 1);
  await call('doctor', 'remove_leave', { id: leave.id, confirmation: 'delete' });
  assert.equal((await notices(id, 'doctor-leave')).length, 0);
  const entry = (await call('admin', 'deletion_log')).find(row => row.target_id === leave.id);
  await call('admin', 'restore', { id: entry.id });
  assert.equal((await notices(id, 'doctor-leave')).length, 1);
});

test('archived patients leave the export, and opening the records is logged once an hour', async () => {
  const booked = await call('patient', 'book', visit('09:00'));
  await call('patient', 'cancel', { id: booked.id, confirmation: 'delete' });
  const rows = () => call('admin', 'export', { dataset: 'appointments', clinical: true, purpose: 'Test', consent: true });
  assert.ok((await rows()).some(row => row.id === booked.id));
  await call('admin', 'archive_patient', { id: booked.patient_id, confirmation: 'delete' });
  assert.ok(!(await rows()).some(row => row.id === booked.id));
  await call('doctor', 'snapshot');
  await call('doctor', 'snapshot');
  const { rows: views } = await db.query(`select 1 from clinic_private.audit_log where actor_id=$1 and action='patient-records-viewed'`, [users.doctor.id]);
  assert.equal(views.length, 1);
});

test('patients cannot run staff actions and strangers see no records', async () => {
  for (const action of ['search_patients', 'patient_record', 'set_visit_notes', 'save_prescription', 'slot_edit', 'export', 'audit', 'restore', 'save_site']) {
    await fails('42501', 'patient', action);
  }
  await call('patient', 'book', visit('09:00'));
  assert.deepEqual((await call('rival', 'snapshot')).patients, []);
  assert.deepEqual((await call(null, 'snapshot')).appointments, []);
  await fails('28000', null, 'my_patients');
});

test('migration 009 supports paged snapshots, R2 photo keys, and cron notification dispatch', async () => {
  const booked = await call('patient', 'book', visit('09:00', { channel: 'email', email: 'p@example.com' }));
  const paged = await call('doctor', 'snapshot', { paged: true });
  assert.equal(paged.paged, true);
  assert.ok(paged.stats.patients >= 1);
  assert.ok(paged.stats.confirmed >= 1);

  const due = await db.query(`select clinic_private.dispatch(null, null, 'due_notifications', '{"internal":"cron","channels":["email"]}'::jsonb) r`);
  const targetNotice = due.rows[0].r.find(n => n.visit_id === booked.id);
  assert.ok(targetNotice);
  assert.equal('symptoms' in targetNotice, false);

  await db.query(`select clinic_private.dispatch(null, null, 'mark_notification', $1::jsonb)`, [
    JSON.stringify({ internal: 'cron', id: targetNotice.id, claim_id: targetNotice.claim_id, status: 'sent', provider_id: 'email-1' })
  ]);
  assert.equal((await notices(booked.id, 'appointment-confirmation')).length, 0);

  const photoId = uuid();
  await call('admin', 'add_photo', { id: photoId, title: 'Clinic', target: 'gallery', storage_key: `photos/${photoId}.webp` });
  assert.deepEqual(await call(null, 'photo', { id: photoId }), { storage_key: `photos/${photoId}.webp` });
});

test('cron skips disabled channels and past visits, leases notices and rejects stale acknowledgements', async () => {
  const sms = await call('doctor', 'book', visit('09:00'));
  await db.query(`insert into clinic_private.notifications(visit_id,kind,channel,destination,created_at)
    select $1,'appointment-confirmation','sms','9000000123',now()-interval '1 day' from generate_series(1,25)`, [sms.id]);
  const email = { channel: 'email', email: 'p@example.com' };
  const past = await call('doctor', 'book', visit('09:30', email));
  await db.query("update clinic_private.appointments set date=current_date-2 where id=$1", [past.id]);
  const current = await call('doctor', 'book', visit('10:00', email));
  const claim = () => call(null, 'due_notifications', { internal: 'cron', channels: ['email'] });
  const batch = await claim();
  assert.ok(batch.every(n => n.channel === 'email' && n.visit_id !== past.id));
  const first = batch.find(n => n.visit_id === current.id);
  assert.ok(first?.claim_id);
  assert.ok(!(await claim()).some(n => n.id === first.id));
  await db.query("update clinic_private.notifications set claim_until=now()-interval '1 minute' where id=$1", [first.id]);
  const second = (await claim()).find(n => n.id === first.id);
  assert.notEqual(second.claim_id, first.claim_id);
  const ack = { internal: 'cron', id: first.id, status: 'sent' };
  await fails('P0002', null, 'mark_notification', { ...ack, claim_id: first.claim_id });
  await call(null, 'mark_notification', { ...ack, claim_id: second.claim_id });
});

test('staff appointments include contact details outside page one and search reaches page two', async () => {
  await db.query(`insert into clinic_private.patients(name,phone)
    select 'AAA Fixture '||i,'9000000123' from generate_series(1,101) i`);
  const booked = await call('doctor', 'book', visit('09:00'));
  const snapshot = await call('doctor', 'snapshot', { paged: true });
  assert.ok(!snapshot.patients.some(p => p.id === booked.patient_id));
  const row = snapshot.appointments.find(a => a.id === booked.id);
  assert.equal(row.patient_name, 'Fictional Patient');
  assert.equal(row.phone, '9000000123');
  const first = await call('doctor', 'search_patients', { query: 'AAA Fixture' });
  const second = await call('doctor', 'search_patients', { query: 'AAA Fixture', offset: 100 });
  assert.equal(new Set([...first,...second].map(p => p.id)).size, 101);
});

test('rescheduling replaces pending confirmation with a single current update', async () => {
  const { id } = await call('patient', 'book', visit('09:00'));
  await call('doctor', 'slot_edit', { id: await slot('09:00'), date: other, time: '09:00', confirmation: 'delete', visit_id: id });
  const due = await call(null, 'due_notifications', { internal: 'cron', channels: ['sms'] });
  assert.deepEqual(due.filter(n => n.visit_id === id).map(n => [n.kind,n.visit_date]), [['appointment-rescheduled',other]]);
});

test('cancelling does not reset the daily booking limit; staff are not limited', async () => {
  const request = visit('09:00');
  for (let i = 0; i < 6; i++) {
    const { id } = await call('patient', 'book', i ? visit('09:00') : request);
    await call('patient', 'cancel', { id, confirmation: 'delete' });
  }
  await fails('CL002', 'patient', 'book', visit('09:00'));
  assert.equal((await call('patient', 'book', request)).status, 'cancelled');
  await db.query(`update clinic_private.appointments set created_at=now()-interval '25 hours' where requested_by=$1`, [users.patient.id]);
  await call('patient', 'book', visit('09:00'));
  for (const time of ['09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30']) await call('doctor', 'book', visit(time));
});

test('online booking emails go only to the account that booked; staff bookings use the patient email', async () => {
  const destinations = async id => (await db.query('select distinct destination from clinic_private.notifications where visit_id=$1', [id])).rows.map(r => r.destination);
  const typed = { channel: 'email', email: 'stranger@example.com', visit_type: 'followup' };
  const online = await call('patient', 'book', visit('09:00', typed));
  const desk = await call('doctor', 'book', visit('09:30', typed));
  const phone = await call('patient', 'book', visit('10:00'));
  await call('doctor', 'add_leave', { start: day, end: day, confirmation: 'delete' });
  await call('doctor', 'slot_edit', { id: await slot('09:00'), date: other, time: '09:00', confirmation: 'delete', visit_id: online.id });
  for (const { id } of [online, desk, phone]) await call('doctor', 'cancel', { id, confirmation: 'delete' });
  assert.deepEqual(await destinations(online.id), [users.patient.id + '@example.com']);
  assert.deepEqual(await destinations(desk.id), ['stranger@example.com']);
  assert.deepEqual(await destinations(phone.id), ['9000000123']);
});

test('clinic-booked visits reach only the verified owner of the recorded email', async () => {
  const email = users.patient.id.toUpperCase() + '@example.com';
  const desk = await call('doctor', 'book', visit('09:00', { email }));
  const online = await call('rival', 'book', visit('09:30', { email }));
  const mine = async user => (await call(user, 'snapshot')).appointments.map(v => v.id);
  assert.deepEqual(await mine('patient'), []);
  await db.query('update neon_auth."user" set "emailVerified"=true where id=any($1)', [[users.patient.id, users.rival.id]]);
  assert.deepEqual(await mine('patient'), [desk.id]);
  assert.deepEqual(await mine('patient'), [desk.id]);
  assert.deepEqual(await mine('rival'), [online.id]);
  const { rows } = await db.query(`select 1 from clinic_private.audit_log where action='patient-access-linked' and entity_id=$1`, [desk.patient_id]);
  assert.equal(rows.length, 1);
  await call('patient', 'cancel', { id: desk.id, confirmation: 'delete' });
});

test('replaced visit notes are kept and cannot be altered', async () => {
  const { id, patient_id, version } = await call('doctor', 'book', visit('09:00'));
  const save = (version, notes, medicines) => call('doctor', 'set_visit_notes', { id, version, notes, medicines });
  const history = async () => (await call('doctor', 'patient_record', { id: patient_id })).appointments[0].note_history.map(h => [h.notes, h.medicines]);
  let saved = await save(version, 'First', 'A');
  assert.deepEqual(await history(), []);
  saved = await save(saved.version, 'First', 'A');
  assert.deepEqual(await history(), []);
  saved = await save(saved.version, 'Second', 'A');
  await save(saved.version, '', '');
  assert.deepEqual(await history(), [['Second', 'A'], ['First', 'A']]);
  await db.query('savepoint attempt');
  await assert.rejects(db.query('delete from clinic_private.visit_note_versions'), { code: '42501' });
  await db.query('rollback to attempt');
});

// What an authenticator app would show for this setup key, by the database clock.
async function appCode(secret, drift = 0) {
  const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const { rows: [{ step }] } = await db.query('select floor(extract(epoch from now())/30)::int step');
  const counter = Buffer.alloc(8);
  counter.writeBigInt64BE(BigInt(step + drift));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const newSession = async (user, name) => {
  users[name] = { id: users[user].id, session: uuid() };
  await db.query(`insert into neon_auth."session"(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 hour',$2,now(),$3)`,
    [users[name].session, uuid(), users[name].id]);
};

test('staff get no staff access until the session passes the second step', async t => {
  if (!secondStep) return t.skip('paused');
  await newSession('admin', 'laptop');
  assert.deepEqual(await call('laptop', 'me'), { user_id: users.admin.id, role: 'patient', second_step: 'setup' });
  for (const action of ['search_patients', 'export', 'my_patients', 'book', 'audit']) await fails('28000', 'laptop', action);
  const seen = await call('laptop', 'snapshot', { paged: true });
  assert.equal(seen.user, null);
  assert.deepEqual(seen.patients, []);

  const { secret, email } = await call('laptop', 'second_step_setup');
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(email, users.admin.id + '@example.com');
  assert.equal((await call('laptop', 'second_step_setup')).secret, secret);
  const code = await appCode(secret);
  assert.deepEqual(await call('laptop', 'second_step_verify', { code }), { user_id: users.admin.id, role: 'admin' });
  assert.equal((await call('laptop', 'snapshot', { paged: true })).user.role, 'admin');
  await call('laptop', 'audit');

  // Another session starts over, cannot see the key again and cannot reuse the code.
  await newSession('admin', 'phone');
  assert.equal((await call('phone', 'me')).second_step, 'code');
  await fails('23505', 'phone', 'second_step_setup');
  assert.deepEqual(await call('phone', 'second_step_verify', { code }), { refused: 'code' });
  await fails('28000', 'phone', 'audit');
  assert.equal((await call('phone', 'second_step_verify', { code: await appCode(secret, 1) })).role, 'admin');
  await fails('22023', 'patient', 'second_step_setup');
});

test('a setup key seen by one session cannot be confirmed by another', async t => {
  if (!secondStep) return t.skip('paused');
  await newSession('admin', 'thief');
  await newSession('admin', 'owner');
  const stolen = (await call('thief', 'second_step_setup')).secret;
  assert.deepEqual(await call('owner', 'second_step_verify', { code: await appCode(stolen) }), { refused: 'setup' });
  const { secret } = await call('owner', 'second_step_setup');
  assert.notEqual(secret, stolen);
  assert.deepEqual(await call('thief', 'second_step_verify', { code: await appCode(secret) }), { refused: 'setup' });
  assert.equal((await call('owner', 'second_step_verify', { code: await appCode(secret) })).role, 'admin');
});

test('five wrong codes lock the second step for 15 minutes', async t => {
  if (!secondStep) return t.skip('paused');
  await newSession('admin', 'laptop');
  const { secret } = await call('laptop', 'second_step_setup');
  const guess = code => call('laptop', 'second_step_verify', { code });
  for (let i = 0; i < 4; i++) assert.deepEqual(await guess('wrong'), { refused: 'code' });
  assert.deepEqual(await guess(null), { refused: 'locked' });
  assert.deepEqual(await guess(await appCode(secret)), { refused: 'locked' });
  await db.query(`update clinic_private.staff_second_step set locked_until=now()-interval '1 second' where user_id=$1`, [users.admin.id]);
  assert.equal((await guess(await appCode(secret))).role, 'admin');
});

test('follow-up reminders wait while the doctor is on leave that day', async () => {
  const { id } = await call('doctor', 'book', visit('09:00', { visit_type: 'followup', channel: 'email', email: 'gap@example.com' }));
  await db.query(`update clinic_private.notifications set due_at=current_date-1 where visit_id=$1 and kind='followup-reminder'`, [id]);
  const due = async () => {
    await db.query('update clinic_private.notifications set claim_until=null,claim_id=null where visit_id=$1', [id]);
    return (await call(null, 'due_notifications', { internal: 'cron', channels: ['email'] })).filter(n => n.visit_id === id).map(n => n.kind).sort();
  };
  assert.deepEqual(await due(), ['appointment-confirmation', 'followup-reminder']);
  const leave = await call('doctor', 'add_leave', { start: day, end: day, confirmation: 'delete' });
  assert.deepEqual(await due(), ['appointment-confirmation', 'doctor-leave']);
  await call('doctor', 'remove_leave', { id: leave.id, confirmation: 'delete' });
  assert.deepEqual(await due(), ['appointment-confirmation', 'followup-reminder']);
});
