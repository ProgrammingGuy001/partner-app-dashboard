from datetime import date
from unittest.mock import patch

from app.model.field import JobActiveDay
from app.model.ip import IPAdminAssignment, ip as IP
from app.model.job import Customer, Job
from fieldapi.tests.conftest import admin_cookie, as_user, ip_cookie, make_ip, make_manager, make_supervisor

BASE = {
    "customer_name": "Acme Kitchens",
    "customer_phone": "9111111111",
    "address_line_1": "1 Main Rd",
    "city": "Mumbai",
    "state": "MH",
    "pincode": 400001,
    "type": "measurement",
    "latitude": 19.07,
    "longitude": 72.87,
    "slot_start": "10:00:00",
    "slot_end": "12:00:00",
}


def test_ip_cannot_list_jobs(client, db):
    w = make_ip(db)
    as_user(client, ip_cookie(w.id))
    assert client.get("/field/jobs").status_code == 403


def test_create_requires_location(client, db):
    sup = make_supervisor(db)
    body = {**BASE}
    body.pop("latitude")
    body.pop("longitude")
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/jobs", json=body).status_code == 422


def test_supervisor_creates_job_with_external_ip(client, db):
    sup = make_supervisor(db)
    body = {**BASE, "external_ip": {"name": "Ravi Kumar", "phone_number": "9222222222"}}
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json=body)
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["status"] == "pending_approval"
    ext = db.query(IP).filter(IP.phone_number == "919222222222").one()
    assert ext.is_internal is False and ext.is_id_verified is True
    assert db.query(IPAdminAssignment).filter_by(ip_id=ext.id, admin_id=sup.id).count() == 1
    assert j["assigned_ip_id"] == ext.id


def test_duplicate_customer_phone_returns_409_then_manager_force(client, db):
    sup = make_supervisor(db)
    boss = make_manager(db)
    with patch("app.crud.job.OdooService"):
        as_user(client, admin_cookie(sup.email))
        assert client.post("/field/jobs", json=BASE).status_code == 201
        r = client.post("/field/jobs", json=BASE)
        assert r.status_code == 409
        assert len(r.json()["matches"]) == 1
        assert client.post("/field/jobs", json={**BASE, "force": True}).status_code == 403
        as_user(client, admin_cookie(boss.email))
        r = client.post("/field/jobs", json={**BASE, "force": True, "admin_assigned": sup.id})
        assert r.status_code == 201, r.text


def test_list_marks_active_today_and_man_days(client, db):
    sup = make_supervisor(db)
    c = Customer(name="Acme", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status="in_progress", latitude=1, longitude=1)
    db.add(j)
    db.flush()
    db.add_all([
        JobActiveDay(job_id=j.id, work_date=date(2026, 11, 5), supervisor_id=sup.id),
        JobActiveDay(job_id=j.id, work_date=date(2026, 11, 6), supervisor_id=sup.id),
    ])
    db.commit()
    as_user(client, admin_cookie(sup.email))
    r = client.get("/field/jobs?date=2026-11-06").json()
    assert r[0]["id"] == j.id and r[0]["active_today"] is True and r[0]["man_days"] == 2
    r = client.get("/field/jobs?date=2026-11-07").json()
    assert r[0]["active_today"] is False


def test_supervisor_cannot_read_other_supervisors_job(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    c = Customer(name="X")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=other.id, status="created")
    db.add(j)
    db.commit()
    as_user(client, admin_cookie(sup.email))
    assert client.get(f"/field/jobs/{j.id}").status_code == 404


def test_lookup_lead_suggests_type_from_stage(client, db):
    sup = make_supervisor(db)
    lead = {"crm_lead_id": 5, "customer_name": "A", "phone": "", "address_line_1": "", "address_line_2": "", "city": "", "state": "", "pincode": None, "stage_id": 20}
    as_user(client, admin_cookie(sup.email))
    with patch("fieldapi.routers.jobs.OdooService.lookup_crm_lead", return_value=lead):
        r = client.get("/field/jobs/lookup-lead/5").json()
    assert r["suggested_type"] == "installation"
