"""The list in the account's own order: what is kept, whom it belongs to, and what happens to connections that come
later or go away."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import Account, ConnectionPlace
from app.routers.connections import ORDER_LIMIT

from .conftest import UI, invite_member


def _add(client: TestClient, name: str, group: str = "") -> int:
    made = client.post(
        "/api/connections", json={"name": name, "group": group, "host": "192.0.2.10", "auth": "ask"}, headers=UI
    )
    assert made.status_code == 201, made.text
    return made.json()["id"]


def _names(client: TestClient) -> list[str]:
    return [row["name"] for row in client.get("/api/connections").json()]


def _manual(client: TestClient) -> bool:
    return client.get("/api/connections/order").json()["manual"]


def _stored(name: str = "admin") -> list[int]:
    """The connections an account has given a place, first to last."""
    with SessionLocal() as db:
        account = db.scalar(select(Account).where(Account.name == name))
        places = select(ConnectionPlace.connection_id).where(ConnectionPlace.account_id == account.id)
        return list(db.scalars(places.order_by(ConnectionPlace.position)))


def _share(client: TestClient, connection_id: int, member: TestClient, expires_at: str | None = None) -> None:
    member_id = member.get("/api/auth/me").json()["id"]
    shared = client.put(
        f"/api/connections/{connection_id}/share",
        json={"shares": [{"account_id": member_id, "expires_at": expires_at}]},
        headers=UI,
    )
    assert shared.status_code == 200, shared.text


def test_without_an_own_order_the_list_is_sorted_by_group_and_name(client: TestClient, operator: dict) -> None:
    _add(client, "web", "Lab")
    _add(client, "db", "Lab")
    _add(client, "nas")
    _add(client, "app", "Cloud")
    assert _names(client) == ["nas", "app", "db", "web"]
    assert _manual(client) is False
    assert _stored() == []


def test_a_saved_order_is_the_order_of_the_list(client: TestClient, operator: dict) -> None:
    web, db, nas = _add(client, "web", "Lab"), _add(client, "db", "Lab"), _add(client, "nas")
    saved = client.put("/api/connections/order", json={"ids": [web, db, nas]}, headers=UI)
    assert saved.status_code == 200, saved.text
    assert [row["name"] for row in saved.json()] == ["web", "db", "nas"], "the answer is the list in its new order"
    assert _names(client) == ["web", "db", "nas"]
    assert _manual(client) is True
    # Saving again replaces the order, it does not add to it.
    client.put("/api/connections/order", json={"ids": [nas, db, web]}, headers=UI)
    assert _names(client) == ["nas", "db", "web"]
    assert _stored() == [nas, db, web]


def test_a_group_stays_in_one_piece_where_its_first_connection_stands(client: TestClient, operator: dict) -> None:
    web, db = _add(client, "web", "Lab"), _add(client, "db", "Lab")
    app_, nas = _add(client, "app", "Cloud"), _add(client, "nas")
    # The ids arrive with the groups mixed: Lab, Cloud, none, Lab.
    client.put("/api/connections/order", json={"ids": [web, app_, nas, db]}, headers=UI)
    listed = client.get("/api/connections").json()
    assert [(row["group"], row["name"]) for row in listed] == [("Lab", "web"), ("Lab", "db"), ("Cloud", "app"), ("", "nas")]


def test_a_connection_that_comes_later_goes_to_the_end_of_its_group(client: TestClient, operator: dict) -> None:
    web, db, nas = _add(client, "web", "Lab"), _add(client, "db", "Lab"), _add(client, "nas")
    client.put("/api/connections/order", json={"ids": [web, db, nas]}, headers=UI)
    _add(client, "aaa", "Lab")
    _add(client, "zzz", "New")
    _add(client, "bbb", "New")
    # Lab keeps its place and its order with the new one last; the new group follows, by name.
    assert _names(client) == ["web", "db", "aaa", "nas", "bbb", "zzz"]


def test_a_renamed_group_keeps_its_place(client: TestClient, operator: dict) -> None:
    web, nas, app_ = _add(client, "web", "Lab"), _add(client, "nas"), _add(client, "app", "Cloud")
    client.put("/api/connections/order", json={"ids": [web, nas, app_]}, headers=UI)
    renamed = client.put(
        f"/api/connections/{web}", json={"name": "web", "group": "Zoo", "host": "192.0.2.10", "auth": "ask"}, headers=UI
    )
    assert renamed.status_code == 200
    assert _names(client) == ["web", "nas", "app"]


def test_sorting_by_name_again_forgets_the_own_order(client: TestClient, operator: dict) -> None:
    web, db = _add(client, "web"), _add(client, "db")
    client.put("/api/connections/order", json={"ids": [web, db]}, headers=UI)
    assert _names(client) == ["web", "db"]
    back = client.delete("/api/connections/order", headers=UI)
    assert back.status_code == 200 and [row["name"] for row in back.json()] == ["db", "web"]
    assert _manual(client) is False and _stored() == []
    # Without an own order there is nothing to forget, and that is no error.
    assert client.delete("/api/connections/order", headers=UI).status_code == 200


def test_an_empty_order_is_no_order(client: TestClient, operator: dict) -> None:
    web, db = _add(client, "web"), _add(client, "db")
    client.put("/api/connections/order", json={"ids": [web, db]}, headers=UI)
    cleared = client.put("/api/connections/order", json={"ids": []}, headers=UI)
    assert cleared.status_code == 200
    assert _names(client) == ["db", "web"] and _manual(client) is False and _stored() == []


def test_every_account_has_its_own_order(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    web, db = _add(client, "web", "Lab"), _add(client, "db", "Cloud")
    own = _add(member, "own", "Lab")
    _share(client, web, member)
    _share(client, db, member)
    assert _names(member) == ["db", "own", "web"]
    saved = member.put("/api/connections/order", json={"ids": [web, own, db]}, headers=UI)
    assert saved.status_code == 200
    # For the member what is shared stands under one heading, whatever groups the owner keeps it in: "web" does
    # not join the member's own group of the same name, and "db" follows it.
    assert _names(member) == ["web", "db", "own"]
    assert _manual(member) is True
    # The owner's list is untouched.
    assert _names(client) == ["db", "web"] and _manual(client) is False
    # And neither saving nor giving up an order reaches into the other account's.
    client.put("/api/connections/order", json={"ids": [web, db]}, headers=UI)
    member.put("/api/connections/order", json={"ids": [db, web, own]}, headers=UI)
    assert _names(client) == ["web", "db"] and _names(member) == ["db", "web", "own"]
    member.delete("/api/connections/order", headers=UI)
    assert _names(client) == ["web", "db"] and _manual(client) is True
    assert _names(member) == ["db", "own", "web"] and _manual(member) is False


def test_only_what_the_account_sees_gets_a_place(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    hidden = _add(client, "hidden")
    one, two = _add(member, "one"), _add(member, "two")
    saved = member.put("/api/connections/order", json={"ids": [two, hidden, 999_999, two, one]}, headers=UI)
    assert saved.status_code == 200
    assert [row["name"] for row in saved.json()] == ["two", "one"]
    assert _stored("alex") == [two, one], "foreign and unknown ids are dropped, a repeated one counts once"
    # Nothing but foreign ids leaves the list as it was.
    other = invite_member(client, "sam")
    assert other.put("/api/connections/order", json={"ids": [hidden, one]}, headers=UI).json() == []
    assert _stored("sam") == [] and _manual(other) is False


def test_a_place_goes_with_its_connection(client: TestClient, operator: dict) -> None:
    web, db = _add(client, "web"), _add(client, "db")
    client.put("/api/connections/order", json={"ids": [web, db]}, headers=UI)
    client.delete(f"/api/connections/{web}", headers=UI)
    assert _names(client) == ["db"] and _manual(client) is True and _stored() == [db]
    client.delete(f"/api/connections/{db}", headers=UI)
    assert _stored() == []
    # SQLite hands the freed ids out again. The new connections must not inherit the places of the old ones.
    again = [_add(client, "new-b"), _add(client, "new-a")]
    assert sorted(again) == sorted([web, db]), "this test needs the ids to be reused"
    assert _names(client) == ["new-a", "new-b"]
    assert _manual(client) is False, "nothing in the list has a place of its own any more"


def test_a_place_in_another_account_goes_with_the_connection_too(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    web = _add(client, "web")
    own = _add(member, "own")
    _share(client, web, member)
    member.put("/api/connections/order", json={"ids": [web, own]}, headers=UI)
    assert _stored("alex") == [web, own]
    client.delete(f"/api/connections/{web}", headers=UI)
    assert _stored("alex") == [own] and _names(member) == ["own"]


def test_a_share_that_ran_out_loses_its_place_in_the_view(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    web = _add(client, "web")
    own = _add(member, "own")
    _share(client, web, member)
    member.put("/api/connections/order", json={"ids": [web, own]}, headers=UI)
    assert _names(member) == ["web", "own"]
    _share(client, web, member, (datetime.now(UTC) - timedelta(minutes=1)).isoformat())
    assert _names(member) == ["own"]
    # Extended, it is back where the member had put it.
    _share(client, web, member, None)
    assert _names(member) == ["web", "own"]


def test_a_list_whose_only_places_are_out_of_sight_counts_as_sorted_by_name(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    web = _add(client, "web")
    _share(client, web, member)
    member.put("/api/connections/order", json={"ids": [web]}, headers=UI)
    _add(member, "own-b")
    _add(member, "own-a")
    assert _names(member) == ["web", "own-a", "own-b"] and _manual(member) is True
    _share(client, web, member, (datetime.now(UTC) - timedelta(minutes=1)).isoformat())
    assert _names(member) == ["own-a", "own-b"]
    assert _manual(member) is False, "nothing the member sees has a place of its own"
    _share(client, web, member, None)
    assert _manual(member) is True


def test_the_order_goes_with_the_account(client: TestClient, operator: dict) -> None:
    member = invite_member(client, "alex")
    one = _add(member, "one")
    # A connection of somebody else stays when the account goes; the member's place for it must not.
    web = _add(client, "web")
    _share(client, web, member)
    member.put("/api/connections/order", json={"ids": [web, one]}, headers=UI)
    assert _stored("alex") == [web, one]
    alex = member.get("/api/auth/me").json()["id"]
    assert client.delete(f"/api/accounts/{alex}", headers=UI).status_code in (200, 204)
    with SessionLocal() as db:
        assert list(db.scalars(select(ConnectionPlace).where(ConnectionPlace.account_id == alex))) == []


def test_the_order_needs_a_sign_in_and_the_header(client: TestClient, operator: dict) -> None:
    web, db = _add(client, "web"), _add(client, "db")
    without_header = client.put("/api/connections/order", json={"ids": [web, db]})
    assert without_header.status_code == 403 and without_header.json()["detail"]["code"] == "missing_header"
    assert client.delete("/api/connections/order").status_code == 403
    stranger = TestClient(app, base_url="http://testserver")
    assert stranger.get("/api/connections/order").status_code == 401
    assert stranger.put("/api/connections/order", json={"ids": [web, db]}, headers=UI).status_code == 401
    assert stranger.delete("/api/connections/order", headers=UI).status_code == 401
    assert _names(client) == ["db", "web"] and _stored() == []


def test_an_order_must_be_a_list_of_ids_of_a_sane_length(client: TestClient, operator: dict) -> None:
    web = _add(client, "web")
    for body in ({}, {"ids": "1,2"}, {"ids": ["web"]}, {"ids": [web, None]}, {"ids": list(range(1, ORDER_LIMIT + 2))}):
        refused = client.put("/api/connections/order", json=body, headers=UI)
        assert refused.status_code == 422, body if len(str(body)) < 80 else "too long"
    assert _stored() == []
    assert client.put("/api/connections/order", json={"ids": [web] * ORDER_LIMIT}, headers=UI).status_code == 200
    assert _stored() == [web]


def test_the_api_for_dashboards_lists_in_the_same_order(client: TestClient, operator: dict) -> None:
    assert client.put("/api/settings", json={"api_keys_allowed": True}, headers=UI).status_code == 200
    key = client.post("/api/api-keys", json={"name": "dashboard"}, headers=UI).json()["key"]
    web, db = _add(client, "web"), _add(client, "db")
    client.put("/api/connections/order", json={"ids": [web, db]}, headers=UI)
    outside = TestClient(app, base_url="http://testserver")
    listed = outside.get("/api/v1/connections", headers={"Authorization": f"Bearer {key}"})
    assert listed.status_code == 200 and [row["name"] for row in listed.json()] == ["web", "db"]
