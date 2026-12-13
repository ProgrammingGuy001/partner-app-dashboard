"""F16 Sunday labels, F31 no report cutoffs, F40 invoice routes gone, F39 own PO not counted."""

from datetime import date, datetime, time, timezone

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register all models
from app.api.v1 import jobs as ip_jobs
from app.api.v1.attendance import _report_status
from app.database import Base
from app.model.attendance import DailyAttendance
from app.model.invoice_request import InvoiceRequest
from app.model.ip import ip
from app.model.job import Customer, Job
from app.model.purchase_order_request import PurchaseOrderRequest
from app.model.roster import JobRosterEntry
from app.model.sunday_work_request import SundayWorkRequest
from app.model.user import CityOpsSupervisor, User
from app.routes import analytics, job as admin_jobs, job_rate
from app.routes.approval import get_all_attendance, get_waiting_counts
from app.services.attendance_export import deployment_rows

SUNDAY = date(2026, 8, 23)


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


def _db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    return Session(engine)


def _sunday_world(request_status):
    db = _db()
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    worker = ip(phone_number="9000000001", first_name="Asha", is_id_verified=True)
    customer = Customer(name="Acme")
    db.add_all([boss, worker, customer])
    db.flush()
    job = Job(customer_id=customer.id, admin_assigned=boss.id, status="in_progress", assigned_ip_id=worker.id)
    db.add(job)
    db.flush()
    db.add_all([
        JobRosterEntry(job_id=job.id, ip_user_id=worker.id, work_date=SUNDAY, slot_number=1,
                       slot_start=time(10), slot_end=time(14), created_by_admin_id=boss.id),
        DailyAttendance(job_id=job.id, ip_user_id=worker.id, attendance_date=SUNDAY, phone=worker.phone_number,
                        attendance_type="check_in", latitude=1.0, longitude=2.0, manual_location="x",
                        recorded_at=datetime(2026, 8, 23, 5, 0, tzinfo=timezone.utc)),
        SundayWorkRequest(ip_user_id=worker.id, request_date=SUNDAY, status=request_status),
    ])
    db.commit()
    return db, boss


def test_export_and_attendance_list_label_rejected_and_pending_sunday():
    for status, label in (("rejected", "Sunday: not approved"), ("pending", "Sunday: pending")):
        db, boss = _sunday_world(status)
        rows = deployment_rows(db, date_from=SUNDAY, date_to=SUNDAY, ip_ids=None,
                               include_supervisors=False, supervisor_scope=None, today=SUNDAY)
        assert len(rows) == 1 and label in rows[0][7]
        listing = get_all_attendance(job_id=None, phone=None, date_from=SUNDAY, date_to=SUNDAY, time_from=None,
                                     time_to=None, skip=0, limit=100, current_user=boss, db=db)
        assert [r["sunday_label"] for r in listing["records"]] == [label]


def test_approved_sunday_has_no_label():
    db, _boss = _sunday_world("approved")
    rows = deployment_rows(db, date_from=SUNDAY, date_to=SUNDAY, ip_ids=None,
                           include_supervisors=False, supervisor_scope=None, today=SUNDAY)
    assert "Sunday" not in rows[0][7]


def test_late_checkout_with_report_is_just_submitted_and_nothing_is_overdue():
    db = _db()
    worker = ip(phone_number="9000000002", is_id_verified=True)
    db.add(worker)
    db.flush()
    day = date(2026, 8, 19)
    out = DailyAttendance(ip_user_id=worker.id, attendance_date=day, phone=worker.phone_number,
                          attendance_type="check_out", latitude=1.0, longitude=2.0, manual_location="x",
                          report_document_url="http://r", recorded_at=datetime(2026, 8, 19, 17, 30, tzinfo=timezone.utc))  # 23:00 IST
    assert _report_status(out) == "submitted"
    out.report_document_url = None
    assert _report_status(out) is None
    # A past check-in with no report is "missing", never "overdue".
    boss = User(email="boss@example.com", is_active=True, is_approved=True, is_superadmin=True)
    db.add_all([boss, DailyAttendance(ip_user_id=worker.id, attendance_date=day, phone=worker.phone_number,
                                      attendance_type="check_in", latitude=1.0, longitude=2.0, manual_location="x")])
    db.commit()
    listing = get_all_attendance(job_id=None, phone=None, date_from=day, date_to=day, time_from=None,
                                 time_to=None, skip=0, limit=100, current_user=boss, db=db)
    assert [m["status"] for m in listing["missing_reports"]] == ["missing"]


def _paths(*routers):
    return {route.path for router in routers for route in router.routes}


def test_invoice_routes_are_gone_but_rates_and_payout_remain():
    gone = [p for p in _paths(admin_jobs.router, ip_jobs.router) if "invoice" in p or "billing" in p]
    assert gone == []
    assert any(p.endswith("/payout") for p in _paths(analytics.router))
    assert _paths(job_rate.router)
    assert InvoiceRequest.__tablename__ == "invoice_requests"  # table and data are kept


def test_city_ops_waiting_count_excludes_own_purchase_orders_and_bills():
    db = _db()
    city = User(email="city@example.com", is_city_ops=True)
    sup = User(email="sup@example.com")
    db.add_all([city, sup])
    db.flush()
    db.add(CityOpsSupervisor(city_ops_id=city.id, supervisor_id=sup.id))

    def order(by, key):
        return PurchaseOrderRequest(requested_by_id=by, vendor_id=1, vendor_name="V", service_type="b2b", product_name="P",
                                    quantity=1, unit_price=1, odoo_sync_key=key, status="pending", bill_status="pending")

    db.add_all([order(city.id, "own"), order(sup.id, "theirs")])
    db.commit()
    counts = get_waiting_counts(db=db, current_user=city)
    assert counts["purchase_orders"] == 1 and counts["vendor_bills"] == 1
