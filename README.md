# Swasthyam Ayurvedic Hospital

A responsive Ayurvedic hospital website and Patient, Doctor, and Admin demo in forest green, terracotta, and warm ivory. Independent stock photos are placeholders.

## Run and deploy

Node.js 20+; no dependencies or build step.

```sh
npm start
npm run check
npm test
```

Open http://127.0.0.1:4173. Vercel: Root Directory `./`, Framework Other, empty Build Command, Output Directory `dist`. Static hosts must serve `.mjs` as JavaScript.

## Three role previews

Use the visible Preview as switch. Navigation follows the selected role. All original website links remain in Patient navigation, with no duplicate booking link. Only Admin-added links may enter More when they overflow; default desktop links stay visible, and mobile uses a hamburger.

- Patient: local symptom-to-condition reference matching with NHS source links and symptoms prefilled into booking, automatic photo slides, existing treatments/editorial sections, gallery, sample Google-style review cards, sample Pune address/map. Booking: current-week Monday-Sunday slots in India time, mobile number, name/symptoms, generated demo OTP, verification, printable designer receipt. Past/occupied slots are disabled and the week refreshes while open. OTP expires after five minutes; five failed attempts require a new code.
- Doctor: patient name/ID search in the same search position, multiple visit tickets, symptoms, editable medication/visit notes, printable visit records and receipts, appointment list/cancellation, patient removal, and a hospital letterpad. Type, draw, erase ink, or use Ruler to draw a straight line on the same sheet. Save prescription explicitly to a selected patient. The patient record has a Prescriptions button showing every saved version, with Open and Print. Unsaved drafts reset whenever the letterpad is reopened; old patient-linked autosaved notes migrate to saved sheets. Drawing uses incremental canvas updates rather than replaying all previous strokes on each pointer move. Hide About Us/Photos and remove site photos.
- Admin: all Doctor tools, switches for every section/navigation link and individual treatment/journal/FAQ/custom card. Content studio adds cards, nav links and sample reviews, edits hospital/address details, and removes sections/cards/navigation/reviews/photos/patients/notes. Deletion log records actor/time, restores items, and permanently removes archived copies.

Every cancellation, removal, letterpad clear, and permanent-delete requires typing the exact word `delete`. Closing an unfinished booking with the cross, Escape, or backdrop dismisses it directly. Actual appointment cancellation and deletions still require typed confirmation. Normal navigation and closing read-only previews do not remove data.

## Demo boundaries

No passwords, backend, real RBAC, database, SMS, payments, or Google Reviews API are connected. Role restrictions are a front-end preview and cannot protect real medical records. Use fictional information only. OTP is displayed, not sent. Fees are illustrative; receipts are not payment confirmations or valid prescriptions.

Bookings, records, notes/pen strokes, site edits and deletion logs persist only in this browser's localStorage (`swasthyam-demo-v2`). They do not sync across devices or update GitHub/deployed source. Fresh browsers start with sample patients. Clear site data to reset the demo. Storage failures show a notice that changes are limited to the tab.

Review cards are marked as samples, not real Google testimonials. Doctor identity/credentials/portrait and sample address need approved details. The sample map points to Koregaon Park, Pune.

## Source

- `dist/index.html`, `styles.css`, `app.js`: public site and original editorial interactions.
- `dist/demo.js`, `demo-core.mjs`, `dashboard.css`: role workspaces, booking, persistence, content controls, print layouts and calendar/deletion logic.
- `tests/demo-core.test.mjs`: India-week rollover, slot availability, permissions, removal/restoration and escaping.
- `download-assets.py`: original asset sources. Stock photos/fonts are served locally; sample map loads Google Maps.

The ignored `aranya-ayurveda/` directory is the separate Sites publishing checkout. GitHub repository root is the source used for Vercel.

Symptom matches are an incomplete reference index, not a diagnosis, probability estimate, or full triage system. Condition cards link to NHS sources; urgent search terms show emergency guidance. Search has no network or model request. The compact Doctor view has a distinct staff background and Welcome, Doctor heading. Literal zero latency is not promised.
