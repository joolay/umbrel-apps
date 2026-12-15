# DICOM Server (`src/dicom-server`, store app `joolay-dicom-server`, port 3947)

A private DICOM server (PACS) for the practice. **Orthanc** (image `orthancteam/orthanc`, the engine) runs next to a small manager app (this folder). Owner-only, behind Umbrel's own login, no icon on the JoolzApp home screen.

```
imaging PC (Handy Dentist) --DICOM 4242--> orthanc container (storage, C-STORE/C-FIND/C-MOVE, DICOMweb, viewers)
browser --Umbrel login--> app_proxy --> web container (this app) --REST (login from APP_SEED)--> orthanc:8042
Home/DICOM-Import  --watched--> importer --> orthanc            Home/DICOM-Export <-- exporter
```

## Ports and security
- Only **4242** (DICOM) is published. The web port is deliberately NOT published (every other JoolzApp does, for LAN routes): a published port skips Umbrel's login and this app holds patient images.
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

## Tests
`npm test` (needs `python3 -m pip install pydicom` and `zip` on the machine): `test-importer.js` (good/broken/duplicate/picture/zip/junk/Orthanc-down cases) and `test-server.js` (guard header, settings clamping, folder rules, upload flow, pass-through to Orthanc) against `fake-orthanc.js`, a small stand-in for Orthanc's REST API. They do NOT exercise real Orthanc: first real run is on the Umbrel.

## Notes
- Built for `linux/amd64` only (`platforms`): the image installs python/pydicom, which the arm64 emulator build would have to run.
- The Orthanc env names and plugins were checked against the image's own startup scripts (`ORTHANC_PASSWORD` creates the `orthanc` user; `DICOM_WEB`, `STONE_WEB_VIEWER`, `OHIF`, `VOLVIEW` plugin switches). A plugin that cannot be installed makes Orthanc refuse to start.
- Moving a study to another patient (`/studies/<id>/modify`) gives the images new UIDs.
