from fieldapi.tests.conftest import admin_cookie, as_user, make_ip, make_manager, make_supervisor


def test_supervisor_sees_only_mapped_ips(client, db):
    sup, other = make_supervisor(db), make_supervisor(db, "o@example.com")
    mine = make_ip(db, "919000000001", supervisor=sup)
    make_ip(db, "919000000002", supervisor=other)
    as_user(client, admin_cookie(sup.email))
    r = client.get("/field/ips").json()
    assert [x["id"] for x in r] == [mine.id]


def test_manager_filters_by_supervisor(client, db):
    boss = make_manager(db)
    sup = make_supervisor(db)
    mine = make_ip(db, "919000000001", supervisor=sup)
    make_ip(db, "919000000002")
    as_user(client, admin_cookie(boss.email))
    assert len(client.get("/field/ips").json()) == 2
    r = client.get(f"/field/ips?supervisor_id={sup.id}").json()
    assert [x["id"] for x in r] == [mine.id]


def test_city_ops_supervisor_filter_outside_mapping_is_403(client, db):
    from app.model.user import CityOpsSupervisor

    mapped, outside = make_supervisor(db), make_supervisor(db, "x@example.com")
    ops = make_supervisor(db, "ops@example.com", is_city_ops=True)
    db.add(CityOpsSupervisor(city_ops_id=ops.id, supervisor_id=mapped.id))
    db.commit()
    as_user(client, admin_cookie(ops.email))
    assert client.get(f"/field/ips?supervisor_id={mapped.id}").status_code == 200
    assert client.get(f"/field/ips?supervisor_id={outside.id}").status_code == 403
