"""Audit fixes of 14 Dec 2026: roster synthetic entries, bulk start, counts, rejection flows,
check-in gates, scoping, sign-in rules and the rest. Run: python -m pytest tests/test_audit_fixes.py -q."""
import asyncio
import json
from datetime import date, datetime, time, timedelta
from io import BytesIO
from unittest.mock import patch

import pytest
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from starlette.datastructures import Headers

import app.model  # noqa: F401 - register all models
from app.api.v1.attendance import get_independent_attendance, record_independent_attendance
from app.core.security import (
    create_refresh_token, consume_refresh_token, get_current_user, hash_password, store_refresh_token,
)
from app.crud.job import (
    attach_rejection_reasons, delete_job, job_summary_counts, pause_job_today, start_jobs_today,
    validate_job_completion,
)
from app.database import Base, get_db
from app.model.attendance import DailyAttendance
from app.model.ip import IPAdminAssignment, ip
from app.model.job import ChecklistItem, Customer, Job, JobChecklistItemStatus, Checklist
from app.model.job_status_log import JobStatusLog
from app.model.media_document import MediaDocument
from app.model.roster import JobRosterEntry
from app.model.user import User
from app.routes import approval, job as job_routes
from app.routes.roster import get_my_roster
from app.schemas.ip import UserResponse
from app.utils.attendance_policy import now_ist
from app.utils.rate_limiter import limiter, rate_limit_exceeded_handler

TODAY = now_ist().date()


@compiles(ARRAY, "sqlite")
def _array(_t, _c, **_k):
    return "JSON"


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine, autoflush=False) as session:
        yield session


@pytest.fixture
def world(db):
    boss = User(email="boss@x.in", is_active=True, is_approved=True, is_superadmin=True)
    sup = User(email="sup@x.in", is_active=True, is_approved=True, phone_number="9111111111")
    other = User(email="other@x.in", is_active=True, is_approved=True)
    worker = ip(phone_number="9000000001", first_name="Asha", last_name="R", city="Pune", is_id_verified=True, is_phone_verified=True)
    site, far = Customer(name="Acme"), Customer(name="Elsewhere")
    db.add_all([boss, sup, other, worker, site, far])
    db.flush()
    db.add(IPAdminAssignment(ip_id=worker.id, admin_id=sup.id))
    job = Job(customer_id=site.id, admin_assigned=sup.id, assigned_ip_id=worker.id, status="in_progress",
              started_on=TODAY, start_date=TODAY - timedelta(days=1), job_type="installation",
              latitude=12.9, longitude=77.6, rate_amount=10)
    theirs = Job(customer_id=far.id, admin_assigned=other.id, status="created", job_type="installation",
                 latitude=12.9, longitude=77.6, rate_amount=10)
    db.add_all([job, theirs])
    db.commit()
    return db, boss, sup, other, worker, job, theirs


# ---- C1 roster: directly assigned jobs show up -------------------------------------------

def test_assigned_job_without_a_schedule_row_is_offered_with_supervisor_phone(world):
    db, _boss, _sup, _other, worker, job, _t = world
    data = get_my_roster(TODAY, TODAY, current_user=worker, db=db)
    [entry] = data["entries"]
    assert (entry["id"], entry["attendance_entry_id"], entry["slot_number"], entry["visit_id"]) == (None,) * 4
    assert entry["source"] == "assigned" and entry["job_id"] == job.id
    assert entry["status"] == "check_in_open" and entry["blocked_reason"] is None
    assert entry["job"]["supervisor_phone"] == "9111111111"


def test_blocked_reasons_on_assigned_entries(world):
    db, _boss, sup, _other, worker, job, _t = world
    job.started_on = None
    db.commit()
    [entry] = get_my_roster(TODAY, TODAY, current_user=worker, db=db)["entries"]
    assert (entry["status"], entry["blocked_reason"]) == ("blocked", "not_started_today")
    job.started_on, job.paused_on = TODAY, TODAY
    db.commit()
    assert get_my_roster(TODAY, TODAY, current_user=worker, db=db)["entries"][0]["blocked_reason"] == "paused_today"
    job.paused_on, job.status = None, "paused"
    db.commit()
    assert get_my_roster(TODAY, TODAY, current_user=worker, db=db)["entries"][0]["blocked_reason"] == "paused"


def test_a_schedule_row_replaces_the_assigned_entry_and_is_labelled_roster(world):
    db, _boss, sup, _other, worker, job, _t = world
    db.add(JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=TODAY, slot_number=1,
                          slot_start=time(10), slot_end=time(14), created_by_admin_id=sup.id))
    db.commit()
    [entry] = get_my_roster(TODAY, TODAY, current_user=worker, db=db)["entries"]
    assert entry["source"] == "roster" and entry["id"] is not None and entry["blocked_reason"] is None


def test_assigned_entry_status_follows_roster_less_attendance(world):
    db, _boss, _sup, _other, worker, job, _t = world
    db.add(DailyAttendance(job_id=job.id, ip_user_id=worker.id, phone=worker.phone_number, attendance_date=TODAY,
                           attendance_type="check_in", latitude=1.0, longitude=2.0))
    db.commit()
    assert get_my_roster(TODAY, TODAY, current_user=worker, db=db)["entries"][0]["status"] == "checked_in"


def test_range_errors_are_plain_english(world):
    db, _boss, _sup, _other, worker, _job, _t = world
    with pytest.raises(HTTPException) as err:
        get_my_roster(TODAY, TODAY - timedelta(days=1), current_user=worker, db=db)
    assert "cannot be before" in err.value.detail


# ---- attendance posts --------------------------------------------------------------------

def _photo():
    return UploadFile(filename="p.jpg", file=BytesIO(b"\xff\xd8\xff x"), headers=Headers({"content-type": "image/jpeg"}))


def _post(db, worker, kind, day=TODAY, job_id=None, entry_id=None, report=False):
    async def fake_upload(*_a, **_k):
        return "https://files.example/x"

    async def fake_read(_f, **_k):
        return type("U", (), {"content": b"pdf", "filename": "r.pdf", "content_type": "application/pdf"})()

    with patch("app.api.v1.attendance.attendance_business_date", return_value=day), \
         patch("app.api.v1.attendance.async_upload_file_to_s3", fake_upload), \
         patch("app.api.v1.attendance.read_validated_upload", fake_read):
        return asyncio.run(record_independent_attendance(
            job_id=job_id, roster_entry_id=entry_id, phone=None, latitude=12.9, longitude=77.6,
            manual_location="Site", photo=_photo(), attendance_type=kind, report_data=None,
            report_file=_photo() if report else None, progress_photos=None, sunday_reason=None, notes=None,
            current_user=worker, db=db))


def test_directly_assigned_installer_checks_in_with_job_id_only(world):
    db, _boss, _sup, _other, worker, job, _t = world
    result = _post(db, worker, "check_in", job_id=job.id)
    assert result["attendance"]["roster_entry_id"] is None and result["attendance"]["job_id"] == job.id


@pytest.mark.parametrize("status,started,paused,word", [
    ("created", None, None, "not started"),
    ("in_progress", None, None, "not started"),
    ("in_progress", TODAY, TODAY, "paused this job for today"),
    ("paused", None, None, "is paused"),
])
def test_check_in_gate_d2_d5(world, status, started, paused, word):
    db, _boss, _sup, _other, worker, job, _t = world
    job.status, job.started_on, job.paused_on = status, started, paused
    db.commit()
    with pytest.raises(HTTPException) as err:
        _post(db, worker, "check_in", job_id=job.id)
    assert err.value.status_code == 409 and word in err.value.detail
    assert db.query(DailyAttendance).count() == 0


def test_add_report_to_an_auto_check_out_the_next_day_no_second_row(world):
    db, _boss, _sup, _other, worker, job, _t = world
    yesterday = TODAY - timedelta(days=1)
    for kind, source in (("check_in", None), ("check_out", "auto")):
        db.add(DailyAttendance(job_id=job.id, ip_user_id=worker.id, phone=worker.phone_number,
                               attendance_date=yesterday, attendance_type=kind, latitude=1.0, longitude=2.0,
                               checkout_source=source))
    db.commit()
    result = _post(db, worker, "check_out", day=TODAY, job_id=job.id, report=True)
    assert result["message"] == "Daily report added to the check-out"
    rows = db.query(DailyAttendance).filter_by(attendance_type="check_out").all()
    assert len(rows) == 1 and rows[0].report_document_url and rows[0].photo_url
    assert rows[0].checkout_source == "auto" and rows[0].attendance_date == yesterday
    with pytest.raises(HTTPException) as err:
        _post(db, worker, "check_out", day=TODAY, job_id=job.id, report=True)
    assert err.value.status_code == 409 and err.value.detail == "A report was already sent for this day."


def test_add_report_to_a_manual_check_out_via_a_schedule_entry_next_day(world):
    db, _boss, sup, _other, worker, job, _t = world
    yesterday = TODAY - timedelta(days=1)
    entry = JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=yesterday, slot_number=1,
                           slot_start=time(10), slot_end=time(14), created_by_admin_id=sup.id)
    db.add(entry)
    db.flush()
    for kind in ("check_in", "check_out"):
        db.add(DailyAttendance(job_id=job.id, roster_entry_id=entry.id, ip_user_id=worker.id,
                               phone=worker.phone_number, attendance_date=yesterday, attendance_type=kind,
                               latitude=1.0, longitude=2.0, checkout_source="manual" if kind == "check_out" else None))
    db.commit()
    result = _post(db, worker, "check_out", day=TODAY, entry_id=entry.id, report=True)  # AUD-08: entry is from yesterday
    assert result["attendance"]["report_document_url"] and result["attendance"]["checkout_source"] == "manual"
    assert db.query(DailyAttendance).filter_by(attendance_type="check_out").count() == 1


def test_history_rows_carry_the_ids_report_and_checkout_source(world):
    db, _boss, _sup, _other, worker, job, _t = world
    db.add(DailyAttendance(job_id=job.id, ip_user_id=worker.id, phone=worker.phone_number, attendance_date=TODAY,
                           attendance_type="check_out", latitude=1.0, longitude=2.0, checkout_source="auto"))
    db.commit()
    [row] = get_independent_attendance(0, 50, current_user=worker, db=db)["records"]
    assert {"roster_entry_id", "job_id", "report_document_url", "checkout_source"} <= row.keys()
    assert row["checkout_source"] == "auto"


# ---- installer /me -----------------------------------------------------------------------

def test_installer_me_carries_the_supervisor_phone(world):
    db, _boss, sup, _other, worker, _job, _t = world
    assert UserResponse.model_validate(worker).supervisor_phone == "9111111111"
    db.query(IPAdminAssignment).delete()
    db.commit()
    db.refresh(worker)
    assert UserResponse.model_validate(worker).supervisor_phone is None


def test_job_response_has_supervisor_phone(world):
    db, _boss, sup, _other, _w, job, _t = world
    from app.schemas.job import JobResponse
    assert JobResponse.model_validate(job).supervisor_phone == "9111111111"


# ---- C2 start-today, C3 rejection reason, C4 counts --------------------------------------

def test_bulk_start_starts_what_it_can_and_explains_the_rest(world):
    db, boss, sup, other, worker, job, theirs = world
    job.started_on, job.status = TODAY - timedelta(days=1), "paused"
    lonely = Job(customer_id=job.customer_id, admin_assigned=sup.id, status="created", job_type="installation")
    db.add(lonely)
    db.commit()
    result = start_jobs_today(db, sup, None)
    assert [j["id"] for j in result["started"]] == [job.id]
    assert [j["id"] for j in result["skipped"]] == [lonely.id] and result["skipped"][0]["reason"]
    db.refresh(job), db.refresh(theirs)
    assert job.status == "in_progress" and job.started_on == TODAY and theirs.status == "created"
    again = start_jobs_today(db, sup, [job.id, theirs.id])
    assert again["started"] == [] and {s["id"] for s in again["skipped"]} == {job.id, theirs.id}


def test_summary_counts_are_scoped_and_leave_out_rejected(world):
    db, boss, sup, other, _w, job, theirs = world
    db.add_all([Job(admin_assigned=sup.id, status=s) for s in ("pending_approval", "creation_rejected", "completed", "paused")])
    db.commit()
    assert job_summary_counts(db, sup) == {"not_started": 0, "working": 1, "paused": 1, "done": 1,
                                           "waiting_approval": 1, "total": 4}
    assert job_summary_counts(db, boss)["not_started"] == 1


def test_supervisor_sees_own_pending_and_rejected_jobs_with_the_reason(world):
    db, boss, sup, other, _w, job, theirs = world
    pending = Job(admin_assigned=sup.id, status="pending_approval", customer_id=job.customer_id)
    rejected = Job(admin_assigned=sup.id, status="creation_rejected", customer_id=job.customer_id)
    db.add_all([pending, rejected])
    db.flush()
    db.add(JobStatusLog(job_id=rejected.id, status="creation_rejected", notes="Add the address"))
    db.commit()
    def listing(status):
        return job_routes.read_jobs(skip=0, limit=50, status=status, job_type=None, search=None, db=db, current_user=sup)
    assert [j.id for j in listing("pending_approval")] == [pending.id]
    [row] = listing("creation_rejected")
    assert row.id == rejected.id and row.rejection_reason == "Add the address"
    assert job_routes.read_jobs(skip=0, limit=50, status="pending_approval", job_type=None, search=None,
                                db=db, current_user=other) == []


# ---- C5 header ----------------------------------------------------------------------------

def test_cors_exposes_the_attached_header_and_unattached_documents_say_false(world):
    from botocore.exceptions import BotoCoreError
    from app.main import app as main_app
    from app.services.document_automation_service import GeneratedDocument
    cors = next(m for m in main_app.user_middleware if m.cls.__name__ == "CORSMiddleware")
    assert "X-Document-Attached" in cors.kwargs["expose_headers"]
    db, boss, *_ , job, _t = world
    doc = GeneratedDocument(b"%PDF", "application/pdf", "x.pdf")
    with patch("app.routes.job.upload_file_to_s3", side_effect=BotoCoreError()):
        response = job_routes._attach_generated_completion_document(job, "ncr", doc, db, boss)
    assert response.headers["X-Document-Attached"] == "false" and response.body == b"%PDF"


# ---- C7 ID rejection -----------------------------------------------------------------------

def test_reject_id_stores_reason_and_forces_a_new_upload(world):
    db, boss, sup, other, worker, *_ = world
    worker.is_id_verified = False
    db.add(MediaDocument(owner_type="ip_user", owner_id=worker.id, status="id_document_pending_review",
                         doc_link="https://x/id.jpg"))
    db.commit()
    body = approval.RejectIDRequest(reason="Photo is blurry")
    with pytest.raises(HTTPException) as err:
        approval.reject_ip_id(worker.id, body, db=db, current_user=other)
    assert err.value.status_code == 403
    out = approval.reject_ip_id(worker.id, body, db=db, current_user=sup)
    assert out["id_rejection_reason"] == "Photo is blurry"
    assert UserResponse.model_validate(worker).id_rejection_reason == "Photo is blurry"
    assert db.query(MediaDocument).filter_by(status="id_document_pending_review").count() == 0
    with pytest.raises(HTTPException) as err:
        approval.reject_ip_id(worker.id, body, db=db, current_user=sup)
    assert err.value.status_code == 409
    with pytest.raises(Exception):
        approval.RejectIDRequest(reason="x")


def test_new_id_upload_clears_the_rejection(world):
    from app.api.v1 import verification
    db, _boss, _sup, _o, worker, *_ = world
    worker.id_rejection_reason = "Blurry"
    db.commit()

    async def fake_upload(*_a, **_k):
        return "https://files.example/id"

    async def fake_read(_f, **_k):
        return type("U", (), {"content": b"x", "filename": "i.jpg", "content_type": "image/jpeg"})()

    with patch.object(verification, "async_upload_file_to_s3", fake_upload), \
         patch.object(verification, "read_validated_upload", fake_read):
        asyncio.run(verification.upload_id_document.__wrapped__(request=None, file=_photo(), current_user=worker, db=db)
                    if hasattr(verification.upload_id_document, "__wrapped__")
                    else verification.upload_id_document(request=None, file=_photo(), current_user=worker, db=db))
    assert worker.id_rejection_reason is None


# ---- C8 rates, AUD-55 -----------------------------------------------------------------------

def test_negative_numbers_are_refused_by_the_schemas():
    from pydantic import ValidationError
    from app.schemas.job import JobRateCreate, JobUpdate
    for bad in ({"rate": -1}, {"size": -1}, {"incentive": -5}):
        with pytest.raises(ValidationError):
            JobUpdate(**bad)
    with pytest.raises(ValidationError):
        JobRateCreate(job_type_name="x", base_rate=-1)


# ---- AUD-12 customers ----------------------------------------------------------------------

def test_customers_are_limited_to_the_callers_jobs(world):
    db, boss, sup, other, *_ = world
    names = lambda user: {c.name for c in job_routes.get_customers(search=None, limit=100, db=db, current_user=user)}
    assert names(sup) == {"Acme"} and names(other) == {"Elsewhere"} and names(boss) == {"Acme", "Elsewhere"}


# ---- AUD-38 delete -------------------------------------------------------------------------

def test_delete_refuses_a_job_with_ticked_checklist_items_and_cleans_the_rest(world):
    db, boss, sup, _o, _w, job, theirs = world
    job.status = "created"
    checklist = Checklist(name="C")
    db.add(checklist)
    db.flush()
    item = ChecklistItem(checklist_id=checklist.id, text="t")
    db.add(item)
    db.flush()
    db.add(JobChecklistItemStatus(job_id=job.id, checklist_item_id=item.id, checked=True))
    db.commit()
    with pytest.raises(HTTPException) as err:
        delete_job(db, job.id, admin_id=sup.id, is_superadmin=False)
    assert err.value.status_code == 409
    from app.model.admin_attendance import AdminAttendance
    from app.model.roster import RosterClearedSlot
    db.add_all([AdminAttendance(admin_id=sup.id, latitude=1, longitude=2, matched_job_id=theirs.id),
                RosterClearedSlot(job_id=theirs.id, work_date=TODAY, slot_number=1)])
    db.commit()
    delete_job(db, theirs.id, admin_id=boss.id, is_superadmin=True)
    assert db.get(Job, theirs.id) is None and db.query(AdminAttendance).one().matched_job_id is None


# ---- D4 close, D3 man-days covered in app/test_daily_start.py -------------------------------

def test_a_paused_job_can_be_closed_and_the_message_is_fixed(world):
    db, boss, sup, _o, _w, job, _t = world
    job.status = "paused"
    db.commit()
    with pytest.raises(HTTPException) as err:  # fails on the documents, not on the status
        validate_job_completion(db, job.id, boss.id, True)
    assert "Upload the" in err.value.detail
    job.status = "created"
    db.commit()
    with pytest.raises(HTTPException) as err:
        validate_job_completion(db, job.id, boss.id, True)
    assert err.value.detail == "Start this job before closing it."


# ---- D6 nearest site, D7 assign-admins ------------------------------------------------------

def test_supervisor_presence_matches_only_their_own_open_jobs(world):
    db, boss, sup, other, _w, job, theirs = world
    app_ = FastAPI()
    app_.include_router(approval.router)
    app_.dependency_overrides[get_db] = lambda: db
    app_.dependency_overrides[get_current_user] = lambda: sup
    async def fake_upload(*_a, **_k):
        return "https://files.example/x"
    theirs.latitude, theirs.longitude = 12.90001, 77.60001  # nearer to the fix than ours
    job.status = "completed"
    db.commit()
    with patch.object(approval, "async_upload_file_to_s3", fake_upload):
        client = TestClient(app_)
        post = lambda: client.post("/admin/my-attendance", data={"latitude": "12.9", "longitude": "77.6",
                                   "manual_location": "gate"}, files={"photo": ("p.jpg", b"\xff\xd8\xff x", "image/jpeg")})
        response = post()
        assert response.status_code == 200, response.text
        assert response.json()["record"]["matched_job_id"] is None  # not theirs, not ours-and-open


def test_assign_admins_rejects_inactive_unapproved_dev_and_superadmin(world):
    db, boss, sup, other, worker, *_ = world
    bad = [User(email=f"{n}@x.in", **flags) for n, flags in (
        ("off", dict(is_active=False, is_approved=True)), ("new", dict(is_active=True, is_approved=False)),
        ("dev", dict(is_active=True, is_approved=True, is_dev=True)),
        ("su", dict(is_active=True, is_approved=True, is_superadmin=True)))]
    db.add_all(bad)
    db.commit()
    for user in bad:
        with pytest.raises(HTTPException) as err:
            approval.assign_admins_to_ip(worker.id, approval.AssignAdminRequest(admin_ids=[user.id]), db=db, current_user=boss)
        assert err.value.status_code == 422
    assert [a.admin_id for a in db.query(IPAdminAssignment)] == [sup.id]
    approval.assign_admins_to_ip(worker.id, approval.AssignAdminRequest(admin_ids=[sup.id, other.id]), db=db, current_user=boss)


# ---- AUD-13 password login, API-S-17 logout --------------------------------------------------

def _auth_client(db):
    from app.routes.auth import router as admin_auth
    from app.api.v1.auth import router as ip_auth
    api = FastAPI()
    api.state.limiter = limiter
    api.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)
    api.include_router(admin_auth)
    api.include_router(ip_auth, prefix="/api/v1")
    api.dependency_overrides[get_db] = lambda: db
    return TestClient(api)


def test_google_linked_admin_cannot_use_a_password(db):
    db.add_all([User(email="g@x.in", password=hash_password("secret-pass-1"), is_active=True, is_approved=True, sso_sub="kc-1"),
                User(email="p@x.in", password=hash_password("secret-pass-1"), is_active=True, is_approved=True)])
    db.commit()
    client = _auth_client(db)
    response = client.post("/auth/login", json={"email": "g@x.in", "password": "secret-pass-1"})
    assert response.status_code == 403 and response.json()["detail"] == "Sign in with Google for this account."
    assert client.post("/auth/login", json={"email": "p@x.in", "password": "secret-pass-1"}).status_code == 200


def test_installer_logout_works_without_a_live_access_token(db):
    worker = ip(phone_number="919000000001", first_name="Raju")
    db.add(worker)
    db.commit()
    token = create_refresh_token(data={"sub": str(worker.id), "kind": "ip"})
    store_refresh_token(db, str(worker.id), token)
    client = _auth_client(db)
    client.cookies.set("ip_refresh_token", token)
    client.cookies.set("ip_access_token", "expired.token.value")
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert not consume_refresh_token(db, token)


# ---- AUD-43 OTP replies -----------------------------------------------------------------------

def test_login_replies_the_same_for_known_and_unknown_numbers_and_limits_both(db):
    db.add(ip(phone_number="919000000001", first_name="A"))
    db.commit()
    client = _auth_client(db)
    # slowapi's own per-minute limits are off here: this checks the per-(address, phone) rule.
    with patch("app.services.otp_service.OTPService.send_sms", return_value=True), \
         patch.object(limiter, "enabled", False):
        for phone in ("9000000001", "9999999999"):
            codes = [client.post("/api/v1/auth/resend-otp", json={"phone_number": phone}).status_code for _ in range(4)]
            assert codes[:3] == [200] * 3 and codes[3] in (429,)


# ---- AUD-44 KYC erase --------------------------------------------------------------------------

def test_erase_deletes_stored_files_first_and_keeps_data_if_s3_refuses(world):
    from botocore.exceptions import BotoCoreError
    from app.api.v1 import verification
    db, _b, _s, _o, worker, *_ = world
    db.add(MediaDocument(owner_type="ip_user", owner_id=worker.id, status="id_document_pending_review", doc_link="u1"))
    db.commit()
    with patch.object(verification, "delete_stored_files", side_effect=BotoCoreError()):
        with pytest.raises(HTTPException) as err:
            verification.delete_verification_data(current_user=worker, db=db)
    assert err.value.status_code == 502 and db.query(MediaDocument).count() == 1
    with patch.object(verification, "delete_stored_files") as delete:
        verification.delete_verification_data(current_user=worker, db=db)
    delete.assert_called_once_with(["u1"])
    assert db.query(MediaDocument).count() == 0


# ---- AUD-45 account removal retires the sheet --------------------------------------------------

def test_removing_an_admin_retires_their_sheet(db):
    from app.model.admin_sheet import AdminSheet
    from app.routes import dev
    dev_user = User(email="dev@x.in", is_dev=True, is_active=True, is_approved=True)
    victim = User(email="v@x.in", is_active=True, is_approved=True)
    db.add_all([dev_user, victim])
    db.flush()
    db.add(AdminSheet(user_id=victim.id, spreadsheet_id="sheet-1"))
    db.commit()
    deleted = []

    class Client:
        def delete(self, sid):
            deleted.append(sid)

    with patch.object(dev, "_sheet_client", return_value=Client()):
        dev.remove_account("admin", victim.id, dev.AccountRemoval(confirmation="v@x.in", reason="left"),
                           db=db, current_user=dev_user)
    assert deleted == ["sheet-1"] and db.get(User, victim.id) is None


# ---- AUD-62 boot guard -------------------------------------------------------------------------

def test_test_mode_refuses_a_remote_database():
    from app.config import settings
    with patch.object(settings, "DATABASE_URL", "postgresql://u:p@prod.example.com/db"):
        with pytest.raises(RuntimeError, match="ENVIRONMENT"):
            settings.check_environment_matches_database()
    for url in ("postgresql://u:p@localhost/db", "postgresql://u:p@127.0.0.1/db", "postgresql://u:p@db/x"):
        with patch.object(settings, "DATABASE_URL", url):
            settings.check_environment_matches_database()


# ---- AUD-35 notices --------------------------------------------------------------------------

def test_no_visit_notice_for_a_paused_or_paused_today_job(world):
    from app.services import visit_notifications as vn
    db, _b, sup, _o, worker, job, _t = world
    entry = JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=TODAY, slot_number=1,
                           slot_start=time(10), slot_end=time(14), created_by_admin_id=sup.id)
    db.add(entry)
    db.commit()
    with patch.object(vn, "send_ip_visit_notification", return_value=True) as send:
        job.paused_on = TODAY
        db.commit()
        assert vn.notify_assignment(db, entry) is False
        job.paused_on, job.status = None, "paused"
        db.commit()
        assert vn.notify_assignment(db, entry) is False
        assert vn.send_pending_assignments(db) == 0
    send.assert_not_called()


def test_a_supervisor_cannot_attach_another_teams_customer_to_a_job(world):
    from app.crud.job import create_job
    from app.schemas.job import JobCreate
    db, boss, sup, other, _w, job, theirs = world
    card_payload = dict(job_rate_id=None, rate=10)
    mine = JobCreate(customer_id=theirs.customer_id, type="repair", admin_assigned=sup.id, **card_payload)
    with pytest.raises(HTTPException) as err:
        create_job(db, mine, boss.id if False else sup.id, is_superadmin=False)
    assert err.value.status_code in (404, 422)
    ok = create_job(db, JobCreate(customer_id=theirs.customer_id, type="repair", admin_assigned=sup.id, rate=10),
                    boss.id, is_superadmin=True)
    assert ok.customer_id == theirs.customer_id
