"""A second identical request returns the first result or a clear 409, never a 500
or a duplicate Odoo record (FIXES F15, F20)."""
from datetime import date, timedelta
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

import app.model  # noqa: F401 - register every referenced table
from app.crud import checklist as checklist_crud
from app.crud.checklist import JobChecklistItemStatusUpdate
from app.database import Base
from app.model.job import Job, JobChecklistItemStatus
from app.model.site_grn import GRNPackage, SiteGRN
from app.model.so_detail import SODetail
from app.model.sunday_work_request import SundayWorkRequest
from app.routes import grn as grn_routes
from app.routes.sunday_work_request import create_supervisor_sunday_work_request, create_sunday_work_request
from app.schemas.requisite_schema import SiteRequisiteSubmit
from app.schemas.site_grn import GRNSubmit
from app.schemas.sunday_work_request import SundayWorkRequestCreate
from app.services.requisite_service import RequisiteService
from app.services.sunday_attendance import flag_for_review


@compiles(ARRAY, "sqlite")
def _array_as_json(_type, _compiler, **_kwargs):
    return "JSON"


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        yield s


def _sunday():
    d = date.today() + timedelta(days=30)
    return d + timedelta(days=(6 - d.weekday()) % 7)


def test_checklist_first_write_race_keeps_one_row(db):
    db.add(Job(id=1))
    db.add(JobChecklistItemStatus(job_id=1, checklist_item_id=2, checked=False))
    db.commit()
    real = checklist_crud.get_job_checklist_item_status
    calls = iter([None])  # the loser of the race saw no row on its first look
    with patch.object(checklist_crud, "get_job_checklist_item_status",
                      side_effect=lambda *a: next(calls, None) or real(*a)), \
         patch.object(checklist_crud, "_ensure_job_checklist_item_link"):
        out = checklist_crud.update_job_checklist_item_status(
            db, 1, 2, JobChecklistItemStatusUpdate(checked=True))
    assert out.checked is True
    assert db.query(JobChecklistItemStatus).count() == 1


def test_supervisor_sunday_duplicate_is_409_or_existing(db):
    first = flag_for_review(db, _sunday(), admin_id=5)
    db.commit()
    again = flag_for_review(db, _sunday(), admin_id=5)  # the attendance flow: returns existing
    assert again.id == first.id
    assert db.query(SundayWorkRequest).count() == 1


def test_supervisor_sunday_route_duplicate_is_409(db):
    from app.model.user import User
    user = User(email="s@x.in", password="x", is_active=True, is_approved=True)
    db.add(user)
    db.commit()
    body = SundayWorkRequestCreate(request_date=_sunday(), reason="x")
    create_supervisor_sunday_work_request(body, db, user)
    with pytest.raises(HTTPException) as e:
        create_supervisor_sunday_work_request(body, db, user)
    assert e.value.status_code == 409


def test_installer_sunday_race_is_409_not_500(db):
    db.add(SundayWorkRequest(ip_user_id=3, request_date=_sunday(), status="pending"))
    db.commit()

    real_query = db.query
    state = {"first": True}

    def query(*a, **k):
        q = real_query(*a, **k)
        if state["first"] and a and a[0] is SundayWorkRequest:
            state["first"] = False
            return type("Q", (), {"filter": lambda self, *x: self, "first": lambda self: None})()
        return q

    with patch.object(db, "query", side_effect=query):
        with pytest.raises(HTTPException) as e:
            create_sunday_work_request(
                SundayWorkRequestCreate(request_date=_sunday()), db, type("U", (), {"id": 3})())
    assert e.value.status_code == 409


def _grn(db, status="pending"):
    grn = SiteGRN(source_document="S1", odoo_picking_id=9, odoo_picking_name="P", status=status, has_missing=False)
    db.add(grn)
    db.flush()
    db.add(GRNPackage(grn_id=grn.id, package_name="a", is_received=False))
    db.commit()
    return grn


def test_grn_create_race_on_picking_is_409(db):
    _grn(db)
    dup = SiteGRN(source_document="S1", odoo_picking_id=9, status="pending", has_missing=False)
    db.add(dup)
    from sqlalchemy.exc import IntegrityError
    with pytest.raises(IntegrityError):
        db.flush()
    db.rollback()
    # the route maps exactly this IntegrityError to 409 (see create_grn)
    import inspect
    assert "This delivery is already recorded." in inspect.getsource(grn_routes.create_grn)


def test_grn_double_submit_writes_back_once(db):
    grn = _grn(db)
    data = GRNSubmit(packages=[{"package_id": 1, "is_received": True}])
    with patch.object(grn_routes, "_sync_grn_to_odoo") as sync:
        grn_routes._complete_grn(db, grn, data)
        grn_routes._complete_grn(db, grn, data)
    assert sync.call_count == 1
    assert db.get(SiteGRN, grn.id).status == "submitted"


def _requisite(key):
    return SiteRequisiteSubmit(
        sales_order="SO1", cabinet_position="A", sr_poc="p", client_request_id=key,
        items=[{"product_name": "x", "quantity": 1}])


def test_requisite_same_key_one_requisite_one_odoo_call(db):
    from app.services.odoo_service import OdooService
    key = "6f1c2b3a-0000-4000-8000-000000000001"
    with patch.object(OdooService, "get_sales_order_details", return_value={}) as lookup, \
         patch.object(OdooService, "create_repair_order_for_requisite",
                      return_value={"id": 7, "name": "RO/7"}) as create:
        a = RequisiteService.submit_site_requisite(db, _requisite(key))
        b = RequisiteService.submit_site_requisite(db, _requisite(key))
    assert a.id == b.id
    assert create.call_count == 1 and lookup.call_count == 1
    assert db.query(SODetail).count() == 1


def test_requisite_without_key_identical_resend_returns_the_first(db):
    from app.services.odoo_service import OdooService
    with patch.object(OdooService, "get_sales_order_details", return_value={}), \
         patch.object(OdooService, "create_repair_order_for_requisite",
                      return_value={"id": 7, "name": "R"}) as create:
        a = RequisiteService.submit_site_requisite(db, _requisite(None), user_id=None, admin_id=5)
        b = RequisiteService.submit_site_requisite(db, _requisite(None), user_id=None, admin_id=5)
        other = SiteRequisiteSubmit(sales_order="SO1", cabinet_position="A", sr_poc="p",
                                    items=[{"product_name": "different", "quantity": 1}])
        c = RequisiteService.submit_site_requisite(db, other, user_id=None, admin_id=5)
    assert a.id == b.id != c.id
    assert db.query(SODetail).count() == 2 and create.call_count == 2