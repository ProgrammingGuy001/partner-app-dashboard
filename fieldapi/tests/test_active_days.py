from app.model.field import JobActiveDay
from app.model.job import Customer, Job
from app.model.user import CityOpsSupervisor
from fieldapi.tests.conftest import admin_cookie, as_user, make_manager, make_supervisor


def _job(db, sup, lat=19.0, lon=72.0, status="created"):
    c = Customer(name="Acme", city="Mumbai", phone_number="919111111111")
    db.add(c)
    db.flush()
    j = Job(customer_id=c.id, admin_assigned=sup.id, job_type="installation", status=status, latitude=lat, longitude=lon)
    db.add(j)
    db.commit()
    return j


def test_get_lists_open_jobs_and_is_not_done(client, db):
    sup = make_supervisor(db)
    j = _job(db, sup)
    _job(db, sup, status="completed")
    as_user(client, admin_cookie(sup.email))
    r = client.get("/field/active-days?date=2026-11-06").json()
    assert r["done"] is False
    assert [x["job_id"] for x in r["jobs"]] == [j.id]
    assert r["jobs"][0]["has_location"] is True and r["jobs"][0]["active"] is False


def test_post_is_idempotent_and_removes_unticked(client, db):
    sup = make_supervisor(db)
    a, b = _job(db, sup), _job(db, sup)
    body = {"work_date": "2026-11-06", "job_ids": [a.id, b.id]}
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/active-days", json=body).status_code == 200
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/active-days", json=body).status_code == 200
    assert db.query(JobActiveDay).count() == 2
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [a.id]}).json()
    assert r["done"] is True
    assert [x["job_id"] for x in r["jobs"] if x["active"]] == [a.id]
    assert db.query(JobActiveDay).count() == 1


def test_post_rejects_job_without_location(client, db):
    sup = make_supervisor(db)
    j = _job(db, sup, lat=None, lon=None)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [j.id]})
    assert r.status_code == 422
    assert "location" in r.json()["detail"].lower()


def test_post_rejects_other_supervisors_job(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "other@example.com")
    j = _job(db, other)
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [j.id]})
    assert r.status_code == 403


def test_manager_can_filter_by_supervisor(client, db):
    boss = make_manager(db)
    sup = make_supervisor(db)
    j = _job(db, sup)
    as_user(client, admin_cookie(boss.email))
    r = client.get(f"/field/active-days?date=2026-11-06&supervisor_id={sup.id}").json()
    assert [x["job_id"] for x in r["jobs"]] == [j.id]


def test_resave_keeps_man_day_for_job_closed_during_the_day(client, db):
    sup = make_supervisor(db)
    a = _job(db, sup)
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [a.id]}).status_code == 200
    a.status = "completed"
    db.commit()
    as_user(client, admin_cookie(sup.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": []})
    assert r.status_code == 200
    assert db.query(JobActiveDay).filter(JobActiveDay.job_id == a.id).count() == 1
    assert r.json()["done"] is True


def test_reassigned_job_keeps_existing_row_and_no_duplicate(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "other@example.com")
    x = _job(db, sup)
    as_user(client, admin_cookie(sup.email))
    assert client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [x.id]}).status_code == 200
    x.admin_assigned = other.id
    db.commit()
    as_user(client, admin_cookie(other.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [x.id]})
    assert r.status_code == 200
    assert db.query(JobActiveDay).filter(JobActiveDay.job_id == x.id).count() == 1
    assert [row.supervisor_id for row in db.query(JobActiveDay).all()] == [sup.id]
    assert [j["active"] for j in r.json()["jobs"]] == [True]


def test_post_by_manager_is_forbidden(client, db):
    boss = make_manager(db)
    sup = make_supervisor(db)
    j = _job(db, sup)
    as_user(client, admin_cookie(boss.email))
    r = client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [j.id]})
    assert r.status_code == 403


def test_manager_get_outside_mapped_scope_is_forbidden(client, db):
    ops = make_supervisor(db, "ops@example.com", is_city_ops=True)
    mapped = make_supervisor(db)
    outside = make_supervisor(db, "other@example.com")
    db.add(CityOpsSupervisor(city_ops_id=ops.id, supervisor_id=mapped.id))
    db.commit()
    as_user(client, admin_cookie(ops.email))
    assert client.get(f"/field/active-days?date=2026-11-06&supervisor_id={mapped.id}").status_code == 200
    as_user(client, admin_cookie(ops.email))
    assert client.get(f"/field/active-days?date=2026-11-06&supervisor_id={outside.id}").status_code == 403


def test_get_is_isolated_per_supervisor(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "other@example.com")
    a = _job(db, sup)
    b = _job(db, other)
    as_user(client, admin_cookie(sup.email))
    client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [a.id]})
    as_user(client, admin_cookie(other.email))
    client.post("/field/active-days", json={"work_date": "2026-11-06", "job_ids": [b.id]})

    as_user(client, admin_cookie(sup.email))
    mine = client.get("/field/active-days?date=2026-11-06").json()
    assert [x["job_id"] for x in mine["jobs"]] == [a.id]
    assert [x["job_id"] for x in mine["jobs"] if x["active"]] == [a.id]
    assert mine["done"] is True

    as_user(client, admin_cookie(other.email))
    theirs = client.get("/field/active-days?date=2026-11-06").json()
    assert [x["job_id"] for x in theirs["jobs"]] == [b.id]
    assert [x["job_id"] for x in theirs["jobs"] if x["active"]] == [b.id]
