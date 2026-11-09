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


def test_create_defaults_start_date_to_today_ist(client, db):
    from app.utils.attendance_policy import now_ist

    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json=BASE)
    assert r.status_code == 201, r.text
    assert r.json()["start_date"] == now_ist().date().isoformat()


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


def test_odoo_lookup_crm_lead_parses_stage_tuple():
    from app.services.odoo_service import OdooService

    row = {"id": 5, "name": "Lead", "contact_name": "A", "phone": "", "street": "", "street2": "",
           "city": "", "state_id": [7, "Maharashtra"], "zip": "400001", "stage_id": [20, "Installation"]}
    with patch.object(OdooService, "_execute_kw", return_value=[row]):
        lead = OdooService.lookup_crm_lead(5)
    assert lead["stage_id"] == 20 and lead["state"] == "Maharashtra" and lead["pincode"] == 400001
    with patch.object(OdooService, "_execute_kw", return_value=[{**row, "stage_id": False}]):
        assert OdooService.lookup_crm_lead(5)["stage_id"] is None


def _own_job(db, sup, **kw):
    c = Customer(name="Own", phone_number="919333333333")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, status="created", **kw)
    db.add(j)
    db.commit()
    return j


def test_junk_customer_phone_does_not_500(client, db):
    sup = make_supervisor(db)
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "customer_phone": "12345"})
    assert r.status_code == 201, r.text


def test_put_updates_location_and_hides_other_supervisors_job(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    mine, theirs = _own_job(db, sup), _own_job(db, other)
    as_user(client, admin_cookie(sup.email))
    r = client.put(f"/field/jobs/{mine.id}", json={"latitude": 12.5, "longitude": 77.5})
    assert r.status_code == 200, r.text
    assert r.json()["latitude"] == 12.5 and r.json()["longitude"] == 77.5
    assert client.put(f"/field/jobs/{theirs.id}", json={"latitude": 1, "longitude": 1}).status_code == 404


def test_start_pause_finish_transitions(client, db):
    from app.model.job import Checklist, JobChecklist
    from app.model.media_document import MediaDocument

    sup = make_supervisor(db)
    w = make_ip(db, supervisor=sup)
    j = _own_job(db, sup, job_type="measurement", assigned_ip_id=w.id)
    cl = Checklist(name="c")
    db.add(cl)
    db.flush()
    db.add(JobChecklist(job_id=j.id, checklist_id=cl.id))
    link = "https://files.example.com/report.pdf"
    db.add(MediaDocument(owner_type="job_completion", owner_id=j.id, status="measurement_report", doc_link=link))
    db.commit()
    as_user(client, admin_cookie(sup.email))
    r = client.post(f"/field/jobs/{j.id}/start")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_progress"
    r = client.post(f"/field/jobs/{j.id}/pause")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "paused"
    assert client.post(f"/field/jobs/{j.id}/start").json()["status"] == "in_progress"
    r = client.post(f"/field/jobs/{j.id}/finish", json={"site_report_document_link": link})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "completed"


def test_manager_supervisor_filter_and_city_ops_scope(client, db):
    from app.model.user import CityOpsSupervisor

    a, b = make_supervisor(db, "a@example.com"), make_supervisor(db, "b@example.com")
    ja, _jb = _own_job(db, a), _own_job(db, b)
    boss = make_manager(db)
    as_user(client, admin_cookie(boss.email))
    ids = [x["id"] for x in client.get(f"/field/jobs?supervisor_id={a.id}").json()]
    assert ids == [ja.id]
    ops = make_supervisor(db, "ops@example.com", is_city_ops=True)
    db.add(CityOpsSupervisor(city_ops_id=ops.id, supervisor_id=a.id))
    db.commit()
    as_user(client, admin_cookie(ops.email))
    assert client.get(f"/field/jobs?supervisor_id={a.id}").status_code == 200
    assert client.get(f"/field/jobs?supervisor_id={b.id}").status_code == 403


def test_city_ops_cannot_move_job_to_supervisor_outside_mapping(client, db):
    from app.model.user import CityOpsSupervisor

    mapped, outside = make_supervisor(db, "a@example.com"), make_supervisor(db, "b@example.com")
    ops = make_supervisor(db, "ops@example.com", is_city_ops=True)
    db.add(CityOpsSupervisor(city_ops_id=ops.id, supervisor_id=mapped.id))
    db.commit()
    j = _own_job(db, mapped)
    as_user(client, admin_cookie(ops.email))
    r = client.put(f"/field/jobs/{j.id}", json={"admin_assigned": outside.id})
    assert r.status_code == 403, r.text
    db.expire_all()
    assert db.get(Job, j.id).admin_assigned == mapped.id


def test_duplicate_crm_lead_returns_409(client, db):
    sup = make_supervisor(db)
    _own_job(db, sup, crm_lead_id=77)
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "customer_phone": "9444444444", "crm_lead_id": 77})
    assert r.status_code == 409
    assert len(r.json()["matches"]) == 1


def test_external_ip_with_internal_number_returns_409(client, db):
    sup = make_supervisor(db)
    make_ip(db, "919555555555", is_internal=True)
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "external_ip": {"name": "Sam Lee", "phone_number": "9555555555"}})
    assert r.status_code == 409, r.text


# --- C1: external IP reuse must not bypass ID approval or manager mapping ----

def test_external_ip_number_mapped_to_another_supervisor_is_409_and_untouched(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    partner = make_ip(db, "919666666666", supervisor=other)
    partner.is_id_verified = False
    partner.first_name, partner.last_name = "Self", "Registered"
    db.commit()
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "external_ip": {"name": "Someone Else", "phone_number": "9666666666"}})
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "This number is already registered. Ask a manager to map them to you."
    db.expire_all()
    row = db.get(IP, partner.id)
    assert row.is_id_verified is False
    assert (row.first_name, row.last_name) == ("Self", "Registered")
    assert db.query(IPAdminAssignment).filter_by(ip_id=partner.id, admin_id=sup.id).count() == 0
    assert db.query(Job).count() == 0


def test_external_ip_number_unmapped_self_registered_is_409(client, db):
    sup = make_supervisor(db)
    partner = make_ip(db, "919777777777")
    partner.is_id_verified = False
    db.commit()
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "external_ip": {"name": "Any Name", "phone_number": "9777777777"}})
    assert r.status_code == 409, r.text
    db.expire_all()
    assert db.get(IP, partner.id).is_id_verified is False
    assert db.query(IPAdminAssignment).filter_by(ip_id=partner.id).count() == 0


def test_external_ip_already_mapped_to_caller_is_reused_unchanged(client, db):
    sup = make_supervisor(db)
    mine = make_ip(db, "919888888888", supervisor=sup)
    mine.first_name, mine.last_name = "Original", "Name"
    db.commit()
    as_user(client, admin_cookie(sup.email))
    with patch("app.crud.job.OdooService"):
        r = client.post("/field/jobs", json={**BASE, "external_ip": {"name": "Typed Differently", "phone_number": "9888888888"}})
    assert r.status_code == 201, r.text
    assert r.json()["assigned_ip_id"] == mine.id
    db.expire_all()
    row = db.get(IP, mine.id)
    assert (row.first_name, row.last_name) == ("Original", "Name")
    assert db.query(IPAdminAssignment).filter_by(ip_id=mine.id, admin_id=sup.id).count() == 1
    assert db.query(IP).filter(IP.phone_number == "919888888888").count() == 1
