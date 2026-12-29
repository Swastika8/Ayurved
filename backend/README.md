# Neon clinic backend

## Trial target

- Project: Swasthyam Ayurved Trial
- Neon project ID: delicate-salad-72832286
- Organization: Kalix (Free plan)
- Region: Singapore (aws-ap-southeast-1), PostgreSQL 17
- Branch: main (br-autumn-credit-bifox6op)
- Database: swasthyam
- [Open the Neon project](https://console.neon.tech/app/projects/delicate-salad-72832286)

Migration 010_no_reminders_on_leave.sql holds follow-up reminders for days the doctor is on leave; it patches `dispatch`, so later edits must start from the function in the database, not from 009.

Migrations 001 through 008 were previously applied. Apply the updated `neon/migrations/009_r2_photos_and_notifications.sql` before deploying this Worker, including on branches that ran an earlier draft of 009. It adds R2 photo keys, paged staff records, notification leases, booking limits, patient links for clinic-booked visits and visit note history. Migration 008_doctor_is_admin.sql gives the doctor full Admin rights. Migration 007_safer_records.sql prevents merged patients, misdirected reschedules and lost visit notes. Migration 006_immutable_records.sql makes the audit log append-only and saved prescriptions immutable through triggers. Migration 005_updated_frontend.sql integrates the teammate's latest frontend: editable availability, longer consultations and rescheduling. It preserves earlier appointments and patient records, assigning older appointments a 30-minute duration. The previous Supabase clinic project remains paused and its data was not imported.

## Run locally

Use Node.js 22+ and run these commands from the repository.

~~~powershell
npm ci
npm start
~~~

The local .env.local file is already configured and ignored by Git. For a new checkout, configure CLINIC_DATABASE_URL with the restricted clinic_app pooled PostgreSQL connection string. Set CLINIC_NEON_AUTH_URL to the branch Auth URL below and CLINIC_ORIGIN to http://127.0.0.1:4173.

~~~text
https://ep-winter-tree-biwey2ku.neonauth.c-5.ap-southeast-1.aws.neon.tech/swasthyam/auth
~~~

Open http://127.0.0.1:4173. The startup script builds the browser Auth SDK bundle and starts the local server. The database connection string stays in the Node process. A new trial database requires Neon managed Better Auth before applying the clinic migrations, followed by the restricted login role and permissions in neon/runtime-role.sql.

## Authentication and access

The official Neon Auth SDK implements the existing Google and email/password sign-in controls. Browser requests go through the local /api/clinic/auth proxy, which uses Neon's server SDK to establish first-party authentication cookies. Google shared trial credentials and local origins are enabled. Production Google sign-in will require clinic-owned OAuth credentials.

The Node API verifies the branch-issued JWT signature, expiry, issuer, audience and authenticated role. The database verifies that the submitted session identifier belongs to the JWT subject and is still active. Roles come from the database and not browser metadata. The runtime role cannot directly access patient or Auth tables. The JWT and session identifier are independently checked against the authenticated account.

- Patient: new Google users receive patient access by default. Patients can see and cancel their own appointments. A visit booked by staff appears once the patient signs in with the verified email saved on their record, so staff must check that email. An account can make 6 bookings in 24 hours, counting cancelled ones.
- Doctor: has full Admin rights (migration 008), so enroll doctors as `admin`. The approved main Google account is enrolled when it first signs in with a verified Google identity. Staff enrollment requires a Google-created account without a pre-existing password identity.
- Admin: website management, exports, audit and restoration require a separate operator-approved enrollment.

**The staff authenticator step is paused for testing.** Staff currently sign in with email and password only. The step is ready in `neon/paused/staff_second_step.sql` and must be on before real patient data is used. To switch it on, deploy this website, move that file into `neon/migrations` with the next free number and apply it. After that, change `clinic_private.dispatch_verified`, not `dispatch`, and never run an earlier migration again.

Once on, staff also need a 6-digit code from an authenticator app in every new session. The database enforces this: until the code is accepted, `dispatch` gives a staff account only public data. The first staff sign-in shows a setup key, so each person should set theirs up straight away. Five wrong codes lock the step for 15 minutes. For a lost phone, confirm who is asking, then run as the database owner:

~~~sql
delete from clinic_private.staff_verified_sessions where user_id='<staff user id>';
delete from clinic_private.staff_second_step where user_id='<staff user id>';
~~~

Patients sign in with a 6-digit email code or Google; both prove the email address. Password sign-in remains for existing accounts, and the site no longer offers password registration. Neon Auth must have `--require-email-verification true` and `--disable-sign-up false`: disabling sign-up also silently stops codes for new patients. The clinic-approved main Google account has claimed its Doctor enrollment. Staff activation uses verified Google identities. Admin enrollment still requires operator approval.

## Database tables

In the Neon project open Tables, select branch main, database swasthyam, and schema clinic_private. Open Auth to inspect accounts.

| Website feature | Tables | Authorized access |
| --- | --- | --- |
| Booking, availability and cancellation | appointments, slots, patients, patient_access | Patient (own), Doctor, Admin |
| Add, remove, edit or reschedule slots | slots, appointments | Doctor, Admin |
| Search, notes and visit completion | patients, appointments | Doctor, Admin |
| Replaced visit notes | visit_note_versions | Doctor, Admin (append-only) |
| Letterpad and prescription history | prescriptions | Doctor, Admin |
| Leave and blocked slots | leaves, appointments | Doctor, Admin |
| Appointment and follow-up notifications | notifications | Doctor, Admin |
| Clinic profile, cards, navigation and visibility | site_settings | Public read, Admin edit |
| Clinic and doctor images | photos | Public read, Admin edit |
| Review cards and reply drafts | review_cards, review_drafts | Public cards, Admin edit |
| Soft deletion and restoration | deletion_log, site_archives | Admin |
| Export and activity trail | audit_log | Admin |
| Staff permissions | staff, staff_enrollments | Operator-managed enrollment |
| Staff second step | staff_second_step, staff_verified_sessions | Paused, not created yet |
| Authentication | neon_auth.user, neon_auth.session, neon_auth.account | Neon Auth |

The booking transaction lock, range exclusion constraint and unique booking request identifier protect slot allocation against overlapping reservations and retried requests. The initial slot schedule covers the next 366 days. A 45-minute consultation reserves two 30-minute slots, and a 75-minute consultation reserves three. Staff can modify the schedule.

## API

GET /api/clinic/status returns configuration status and the local Auth proxy URL. POST /api/clinic/rpc accepts action, data and expected_user. It requires application/json and the specific configured Origin. Protected calls must include an Authorization Bearer JWT and X-Clinic-Session UUID. The server calls the clinic_private.dispatch function using parameterized SQL. Public content, approved photos and week-scoped availability support anonymous requests. The snapshot operation returns role-scoped data for the updated frontend. Staff manage schedules using slot_add, slot_edit, slot_remove and slot_week.

## Email

- Login codes are sent by Neon Auth over SMTP. Change provider with `neon neon-auth config email-provider update`; no code changes.
- Clinic emails go through `createMailer(env).send({ to, subject, text, idempotencyKey })` in backend/email.mjs, the only file that knows a provider's API. To switch, add a function to `providers` and change `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM`. A failed send throws `EmailError`; retry only when `retryable` is true. The Worker checks every 15 minutes. Only configured channels are claimed, and dispatch skips visits that have already started. Emails for an online booking go to the account that made it; emails for a staff booking go to the patient's recorded address. Review existing previews for upcoming appointments before enabling email. Claims expire after ten minutes. If a provider accepts mail but the acknowledgement fails, a retry can still duplicate delivery unless the provider enforces idempotency.

## Backup and restore

`scripts/backup.sh` writes an encrypted dump of the clinic and login tables. `scripts/restore.sh` loads one into an empty database, all or nothing. Usage is at the top of each file; both need pg_dump 17 or newer and gpg. Run neon/runtime-role.sql on a new project afterwards.

The nightly workflow writes a separate encrypted photo archive after uploading the database dump. Its R2 credentials need list and read access to the photo bucket and write access to a separate private backup bucket. The source defaults to `swasthyam-photos`. Set the GitHub Actions variable `R2_PHOTO_BUCKET` if the Worker uses a different bucket. Both archives use `BACKUP_PASSPHRASE`.

To restore photos, download the matching `photos-*.tar.gpg` file from the backup bucket. Run the following in an empty recovery directory with the archive path in `PHOTO_ARCHIVE` and an empty destination bucket in `RESTORE_BUCKET`. Check the restored keys against `clinic_private.photos.storage_key` before switching the Worker binding.

~~~sh
set -eo pipefail
gpg --decrypt "$PHOTO_ARCHIVE" | tar -xf -
aws s3 sync photos/ "s3://${RESTORE_BUCKET:?}/photos/" --endpoint-url "https://${CF_ACCOUNT_ID:?}.r2.cloudflarestorage.com"
~~~

## Connection verification

- All 27 frontend and duration unit tests and repository syntax checks passed.
- Live pooled Neon connection authenticated as clinic_app. Direct patient-table reads, Auth schema access and direct staff enrollment execution were denied.
- The local API returned HTTP 200 for public site data and live week-scoped slots. Anonymous snapshot requests contained no patient records or bookings.
- Unauthenticated private operations and forged tokens returned HTTP 401. Foreign Origin returned HTTP 403.
- The updated browser frontend recovered the existing Google patient session and displayed the previously stored appointment. The next-week calendar and 90-minute selection worked using live Neon availability.
- Rolled-back database checks passed for 45-minute reservation, retry idempotency, overlapping-slot rejection, cancellation, returning patient reuse, adding/editing/removing slots, and rescheduling a 75-minute appointment with a notification preview. Existing data was preserved.
- Full browser workflows for email/password registration, staff and Admin workflows, multi-account isolation and concurrent/load testing are pending.

SMS and WhatsApp remain previews. Real SMS and WhatsApp delivery, payment processing, video consultation rooms and Google Business Profile publishing need additional provider integration. Clinical permanent purge remains disabled. Use fictional records until production privacy, security, recovery and capacity requirements are verified.

[Neon plans](https://neon.com/docs/introduction/plans) | [Neon Auth](https://neon.com/auth) | [Connection pooling](https://neon.com/docs/connect/connection-pooling)
