#!/usr/bin/env python3
"""Make a DICOM file that Orthanc refuses storable (and optionally move it to another patient).

Usage: repair.py IN OUT [--patient-id X] [--patient-name Y] [--force-patient] [--study-key K] [--study-desc D]
Prints one JSON line {"ok": true, "fixed": [..]} or {"ok": false, "error": ".."}; exit code 0 on success.
Dental imaging software often writes files with no preamble or meta header, no Study/Series UIDs or no patient data.
UIDs are made from --study-key (for example the folder name), so every file of one folder ends up in the same study.
"""
import sys, json, argparse, os, datetime
import pydicom
from pydicom.dataset import FileMetaDataset
from pydicom.uid import (generate_uid, ImplicitVRLittleEndian, ExplicitVRLittleEndian, ExplicitVRBigEndian,
                         SecondaryCaptureImageStorage, PYDICOM_IMPLEMENTATION_UID)

ap = argparse.ArgumentParser()
ap.add_argument("src"); ap.add_argument("dst")
ap.add_argument("--patient-id", default=""); ap.add_argument("--patient-name", default="")
ap.add_argument("--force-patient", action="store_true")
ap.add_argument("--study-key", default=""); ap.add_argument("--study-desc", default="")
a = ap.parse_args()
fixed = []
try:
    ds = pydicom.dcmread(a.src, force=True)
    # only files that really contain DICOM data are repaired: random bytes can parse as a few bogus elements
    if not any(t in ds for t in ("SOPInstanceUID", "SOPClassUID", "StudyInstanceUID", "SeriesInstanceUID", "PixelData", "PatientID", "PatientName", "Rows", "Modality")):
        raise ValueError("not a DICOM file (no DICOM data found)")
    key = a.study_key or os.path.basename(os.path.dirname(os.path.abspath(a.src))) or "import"
    meta = ds.file_meta if hasattr(ds, "file_meta") and ds.file_meta is not None else FileMetaDataset()
    ds.file_meta = meta
    if not getattr(meta, "TransferSyntaxUID", None):
        if ds.is_implicit_VR: meta.TransferSyntaxUID = ImplicitVRLittleEndian
        elif ds.is_little_endian: meta.TransferSyntaxUID = ExplicitVRLittleEndian
        else: meta.TransferSyntaxUID = ExplicitVRBigEndian
        fixed.append("transfer syntax")
    ds.is_implicit_VR = meta.TransferSyntaxUID == ImplicitVRLittleEndian
    ds.is_little_endian = meta.TransferSyntaxUID != ExplicitVRBigEndian
    if a.force_patient:
        if a.patient_id: ds.PatientID = a.patient_id
        if a.patient_name: ds.PatientName = a.patient_name.replace(" ", "^", 1) if "^" not in a.patient_name else a.patient_name
        fixed.append("patient")
    else:
        if not str(getattr(ds, "PatientID", "") or "").strip():
            ds.PatientID = a.patient_id or ("UNKNOWN-" + key[:40]); fixed.append("patient id")
        if not str(getattr(ds, "PatientName", "") or "").strip():
            n = a.patient_name or key
            ds.PatientName = n.replace(" ", "^", 1) if "^" not in n else n; fixed.append("patient name")
    if not getattr(ds, "StudyInstanceUID", None):
        ds.StudyInstanceUID = generate_uid(entropy_srcs=["study", str(ds.PatientID), key, str(getattr(ds, "StudyDate", ""))]); fixed.append("study uid")
    if not getattr(ds, "SeriesInstanceUID", None):
        ds.SeriesInstanceUID = generate_uid(entropy_srcs=["series", str(ds.StudyInstanceUID), str(getattr(ds, "SeriesNumber", "")), str(getattr(ds, "Modality", ""))]); fixed.append("series uid")
    if not getattr(ds, "SOPClassUID", None):
        ds.SOPClassUID = getattr(meta, "MediaStorageSOPClassUID", None) or SecondaryCaptureImageStorage; fixed.append("sop class")
    if not getattr(ds, "SOPInstanceUID", None):
        ds.SOPInstanceUID = getattr(meta, "MediaStorageSOPInstanceUID", None) or generate_uid(); fixed.append("sop instance uid")
    if a.force_patient and "StudyInstanceUID" in ds and a.patient_id:
        pass  # keep the original study grouping; Orthanc nests it under the new patient
    if not getattr(ds, "Modality", None): ds.Modality = "OT"; fixed.append("modality")
    if not getattr(ds, "StudyDate", None):
        ds.StudyDate = datetime.date.fromtimestamp(os.path.getmtime(a.src)).strftime("%Y%m%d"); fixed.append("study date")
    if a.study_desc and not getattr(ds, "StudyDescription", None): ds.StudyDescription = a.study_desc
    meta.MediaStorageSOPClassUID = ds.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.ImplementationClassUID = getattr(meta, "ImplementationClassUID", None) or PYDICOM_IMPLEMENTATION_UID
    ds.save_as(a.dst, enforce_file_format=True)
    print(json.dumps({"ok": True, "fixed": fixed}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)[:300]})); sys.exit(2)
