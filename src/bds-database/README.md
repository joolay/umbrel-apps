# BDS Database (Berea Dental Studio)

Patient details are **read live from eMD** (read-only search, never copied). This app keeps only what is saved through it: clinical notes (with edit history) and imaging, keyed to the eMD record ID (UNID) plus a small label (name, ID number, plan).

- People and roles are JoolzApp Biz (JAB) accounts: JAB's data folder is mounted at `/jab` and `accounts.js` is the same file as `src/jab/accounts.js` (keep equal).
- Roles: **Admin** (everything, eMD settings, bin), **Assistant** (search, notes and imaging), **Receptionist** (search, imaging only; no clinical notes). One table: `PERMS` in `server.js`.
- eMD login: entered once in Settings (admin), stored only in `<data>/emd.json` (0600), never returned by the API. "Test eMD connection" signs in from the Umbrel.
- Only the eMD patient *search* is requested; full patient records are never opened (that triggers eMD's benefit checks). Requests are one at a time, 0.8 s apart, searches cached 60 s.
- Deletes only hide into a bin (admin restores). `<data>/audit.log` records who did what, never patient details.
- Calendar (all roles) and Visits (admin and assistant only, it holds diagnoses) are read-only views of eMD services: `cal.js` (node.e-md.co.za:3011, no sign-in) and `visits.js` (:3031 timeline with a server-side read token). DOB, age and gender come from the SA ID number (`idinfo.js`).
- Tests: `node test-server.js` (fake eMD, no real system contacted).
- Calendar colours and icons (10/12/2026): `public/calcolors.js` is the one list of colour sets, the Custom palette and the status icons, used by the page, the calendar inside it (`window.parent.BDS_CC`) and the server (`calColors` pref check: no two statuses may share a colour). `bds-cal.js` `paint()` colours each appointment and draws BDS's icons in place of eMD's; the Legend button opens BDS's own legend (`calLegend()`). The appointment window's Create new patient / Auto Member / Self registration open eMD's create forms over the calendar (`BDS_CALNEW`).

## Claude (read-only, owner only)

Settings > Claude makes one key. With it the owner's own Claude can connect to `https://<this app's Tailscale name>/mcp` (MCP over HTTP, `claude-read.js`, the same file in `src/dicom-server` and `src/bds-database`). It offers look-ups only, is off until a key is made, keeps only the key's hash and notes every look-up by record ID in `claude-log.jsonl`. Test: `node test-claude.js`.

## X-ray links

Settings > X-ray links (admin) links the image patients of the DICOM Server app (`DICOM_URL`, by default `http://joolay-dicom-server_web_1:3947` on Umbrel's own network) to eMD patients. `namematch.js` compares names, `imglink.js` looks them up in eMD one at a time with a pause. Linked by itself only when the name is written the same, one eMD patient and one image patient have it, and no ID number or date of birth disagrees; everyone else is listed with the closest names. Links are kept in `<data>/image-links.json`; images are shown from the DICOM Server, not copied. eMD's spelling counts: linking a differently written name by hand corrects it on the DICOM Server, taking the link away puts it back. New patients: every 5 minutes between 05:00 and 22:00 the patients on today's calendar and in the visit queue who are not in DS Viewer are added there, already linked (`prepare` in `imglink.js`; switch on the same page). Nearly the same name there: listed under To check instead. Cleared patients are not added again on the same day. Test: `node test-links.js`.
