# DICOM Server (`src/dicom-server`, store app `joolay-dicom-server`, port 3947)

A private DICOM server (PACS) for the practice. **Orthanc** (image `orthancteam/orthanc`, the engine) runs next to a small manager app (this folder). Owner-only, behind Umbrel's own login, no icon on the JoolzApp home screen.

```
imaging PC (Handy Dentist) --DICOM 4242--> orthanc container (storage, C-STORE/C-FIND/C-MOVE, DICOMweb, viewers)
browser --Umbrel login--> app_proxy --> web container (this app) --REST (login from APP_SEED)--> orthanc:8042
Home/DICOM-Import  --watched--> importer --> orthanc            Home/DICOM-Export <-- exporter
```

## Ports and security
- Only **4242** (DICOM) and **7785** (PC sync: TLS with its own pinned certificate, one key per PC) are published. The web port is deliberately NOT published (every other JoolzApp does, for LAN routes): a published port skips Umbrel's login and this app holds patient images.
- Orthanc's web port 8042 is internal. Its HTTP login is `orthanc` / `APP_SEED`, known only to the two containers. The manager proxies Orthanc's own pages (`/ui`, `/stone-webviewer`, `/ohif`, `/volview`, `/dicom-web`) and adds that login, so Umbrel's login is the only door.
- Anyone on the network may *send* images (`DicomAlwaysAllowStore`, any called AE title, so imaging software never has to be registered). Searching, fetching and moving out of the server only works for devices added under **Devices**.
- Every state-changing `/api` call needs the `x-requested-with: jz` header (CSRF guard); server folders can only be browsed or imported from Home, `/umbrel/external`, `/umbrel/network`.

## Batch import (`importer.js`)
Uploads (files, folders, zips; the browser sends one PUT per file, 4 at a time), a folder on the Umbrel, and the watched folder `Home/DICOM-Import` use one pipeline:
1. zip -> unpacked (path-trick and zip-bomb guarded, 3 levels deep) and each file imported
2. DICOM, whatever the name (`IM000001`, `.dcm`, no extension, no preamble) -> `POST /instances`
3. Orthanc refuses it -> `repair.py` (pydicom) adds the missing header, transfer syntax, UIDs, patient data (UIDs made from the folder name so a folder stays one study) and it is tried again
4. JPEG/PNG/BMP/TIFF -> `/tools/create-dicom` ("XC" pictures, one series per folder; patient from a folder name like `Smith John 12345`)
5. DICOMDIR, viewers, text, unreadable non-DICOM -> *skipped*, never an error. A file that has the DICOM marker but cannot be read is a *failure* and is kept (`import-failed/`, 14 days, or the watcher's `_failed/` with a `.reason.txt`)

Patient modes: use what is in the files (gaps from the folder name) / folder name / one patient for everything. Duplicates are recognised (`AlreadyStored`); `OverwriteInstances` stays off so the report is accurate. Every job has a CSV report. The watcher waits until a file stops changing, moves originals to `_imported/<date>` (or deletes them, setting), failures to `_failed`, non-DICOM files to `_skipped`; leftovers older than `keepDays` are removed.

## Export (`exporter.js`)
`flat` (every image as a .dcm in one folder, what most "import from folder" buttons want), `dicomdir` (patient-CD layout), `zip`, `png`. Written to `Home/DICOM-Export`, owned by uid 1000 so the Files app can delete them.

## Handy Dentist
Handy's own documentation does not describe its DICOM exchange, so everything it might use is covered: send to the server (AE title `UMBRELPACS`, host = the Umbrel, port 4242), pull from it (add the PC under Devices), or drop `.dcm`/zip/pictures in the watched folder. **Not yet confirmed against a real Handy install.**

## PC sync for DS Viewer (`sync.js`, `dicomwrap.js`, `selfcert.js`, port 7785)
DS Viewer is a rebranded Handy Dentist. On each PC the "DS Viewer Sync" program (Windows, source in the owner's DS Viewer folder) answers DS Viewer's remote-database protocol from a full local copy and syncs it here.
- **Records** (patients, studies, images) are keyed by a random 32-hex id, never by DS Viewer's numbers, which differ per PC. Every change raises one counter (`seq`); a PC asks for everything after the last number it has. `/sync/wait` stays open and answers at once when something changes.
- **Conflicts** are judged per field: a change says which `seq` the PC had seen. Changed by another PC after that = conflict: the newest wins, the other value is kept in `history` and listed on the PC Sync page. A deletion never beats work the deleting PC had not seen.
- **Files** are named by SHA-256. JPEGs are wrapped as DICOM (picture untouched), stored in Orthanc, read back and compared, and only then is the hub's copy removed, so there is one copy. Other types (video, voice notes, unusual JPEGs) stay in `/data/sync/files`. Renaming a patient rebuilds the DICOM files with the same UIDs; deleted images leave Orthanc and wait in the bin.
- Studies that belong to DS Viewer cannot be deleted or re-assigned on the Studies page. If they are removed in Orthanc itself, the PCs are asked for the files again.
- If the hub is restored from a backup, a PC that is ahead offers its whole copy again with the real time of every value.
- **Damage:** every read is checked against the file's name. A damaged file is set aside in `sync/damaged` (or left in Orthanc until replaced) and the PCs are asked for a good one. All files are reread about once a month (`check`), or at once with "Check all files now".
- **Database:** checked at every start; one verified copy a day in `sync/backups`, seven kept. A damaged database is replaced by the newest good copy, and the PCs send what is newer. Without a good copy the app stops once, sets it aside, and starts empty: link the PCs again.
- **Merging** shows both records with their X-rays first. A merge can be undone; studies added after it stay with the kept record.
- `sync/tls.json` is the hub's identity. If it is lost, every PC must be linked again.
- **DS Viewer page** (`/api/sync/patients`, `/api/sync/frames/<study>`): each image is drawn in the frame it has in DS Viewer. The frame positions in `public/app.js` (`LAY`) were measured in DS Viewer 3.31; the numbering is not the reading order. Two pictures in one frame are placed by the same rule as on the PCs (`Store.Place`). Only studies that came through PC sync have a layout.
- **Editing** (`edit.js`): every change goes through the hub like a change from a PC (device "hub"), so the PCs get it and `history` keeps the old value. An adjusted picture is worked out in the browser from the original, uploaded, checked (baseline JPEG, size of the original) and becomes a new file; the image record then points to it. The table `edit` remembers the original, which stays on the server. DS Viewer fetches a picture again only when its size differs, so `stamp()` gives every version its own size.
- **Recycle bin** (`/api/sync/bin`): everything with `deleted=1`, whoever deleted it, except records that were merged. Nothing is removed for good.
- **Merging** offers the oldest record (`PCreatedOn`) as the one to keep.
- **`pc.js`** runs the same server on a Windows PC, started by DS Viewer Sync: without Orthanc (`ORTHANC_URL=none`), page on 127.0.0.1 only and opened with a one-time ticket.
- DS Viewer limits: patient and study numbers above 65 535 open the wrong record, and more pictures than frames in a study crashes it. The PC program guards both.

## Tests
`test-sync.js` needs nothing extra and covers the rules above.
`npm test` (needs `python3 -m pip install pydicom` and `zip` on the machine): `test-importer.js` (good/broken/duplicate/picture/zip/junk/Orthanc-down cases) and `test-server.js` (guard header, settings clamping, folder rules, upload flow, pass-through to Orthanc) against `fake-orthanc.js`, a small stand-in for Orthanc's REST API. They do NOT exercise real Orthanc: first real run is on the Umbrel.

## Notes
- Built for `linux/amd64` only (`platforms`): the image installs python/pydicom, which the arm64 emulator build would have to run.
- The Orthanc env names and plugins were checked against the image's own startup scripts (`ORTHANC_PASSWORD` creates the `orthanc` user; `DICOM_WEB`, `STONE_WEB_VIEWER`, `OHIF`, `VOLVIEW` plugin switches). A plugin that cannot be installed makes Orthanc refuse to start.
- Moving a study to another patient (`/studies/<id>/modify`) gives the images new UIDs.

## Claude (read-only, owner only)

Settings > Claude makes one key. With it the owner's own Claude can connect to `https://<this app's Tailscale name>/mcp` (MCP over HTTP, `claude-read.js`, the same file in `src/dicom-server` and `src/bds-database`). It offers look-ups only, is off until a key is made, keeps only the key's hash and notes every look-up by record ID in `claude-log.jsonl`. Test: `node test-claude.js`.

## Link with eMD

`namematch.js` is a copy of the file in BDS Database. `sync.js` uses it to list records whose names differ by a few letters (from 90%), compared in small steps beside the other work. The PCs use `/sync/doubles`, `/sync/merge` and `/sync/notduplicate`.

`/api/link/people`, `/api/link/person` and `/api/link/image` (`link.js`) give BDS Database the people who have images here. BDS links them to eMD and keeps the links. `POST /api/link/name` corrects a name to the spelling in eMD: a DS Viewer patient through the normal edit (so the PCs get it), other studies by a corrected copy in the engine that replaces the originals once every image is there. `POST /api/link/new` adds a patient who is booked in eMD to DS Viewer; BDS picks the id, so asking twice makes one patient. `/api/sync/blank` (PC Sync page, *Patients without images*) lists DS Viewer patients without a live image and moves the chosen ones to the recycle bin after checking again. Test: `node test-link.js`.
