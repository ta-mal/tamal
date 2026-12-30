"""TM-305: the mock refuses a pairing QR for a restaurant whose settings were never saved."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_mock_api.app import app
from tamal_mock_api.devices import UNSAVED_MANAGER_TOKEN, UNSAVED_SETTINGS_TOKEN
from tamal_mock_api.state import STATE

client = TestClient(app)
FORM = {"tip_presets_pct": ["10", "15", "20"]}
BODY = {"location_id": str(uuid4()), "device_name": "Caja 2"}
UNSAVED = {"Authorization": f"Bearer {UNSAVED_SETTINGS_TOKEN}"}


def test_unsaved_settings_refuse_a_pairing_qr_until_they_are_saved() -> None:
    STATE.unsaved_settings_saved = False
    refused = client.post("/v1/devices/pairing-codes", json=BODY, headers=UNSAVED)
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "settings_not_saved"
    assert refused.json()["error"]["message_es"].startswith("Antes de vincular una tablet")

    empty = client.patch("/v1/settings", json={}, headers=UNSAVED)
    assert (empty.status_code, empty.json()["error"]["code"]) == (422, "validation_error")
    assert client.post("/v1/devices/pairing-codes", json=BODY, headers=UNSAVED).status_code == 422
    form = {"tip_presets_pct": ["10", "15", "20"]}
    assert client.patch("/v1/settings", json=form, headers=UNSAVED).status_code == 200
    assert client.post("/v1/devices/pairing-codes", json=BODY, headers=UNSAVED).status_code == 201


def test_a_manager_who_cannot_save_is_told_who_can() -> None:
    STATE.unsaved_settings_saved = False
    manager = {"Authorization": f"Bearer {UNSAVED_MANAGER_TOKEN}"}
    refused = client.post("/v1/devices/pairing-codes", json=BODY, headers=manager)
    assert refused.status_code == 422
    error = refused.json()["error"]
    assert error["code"] == "settings_not_saved"
    assert error["message_es"] == (
        "Antes de vincular una tablet, el dueño o un administrador debe guardar los ajustes "
        "del restaurante (IVA, motivos y propinas)."
    )
    owner = client.post("/v1/devices/pairing-codes", json=BODY, headers=UNSAVED)
    assert owner.json()["error"]["message_es"].startswith("Antes de vincular una tablet, guarda")
    assert client.patch("/v1/settings", json=FORM, headers=UNSAVED).status_code == 200
    assert client.post("/v1/devices/pairing-codes", json=BODY, headers=manager).status_code == 201


def test_other_tokens_pair_as_before() -> None:
    assert client.post("/v1/devices/pairing-codes", json=BODY).status_code == 201


def test_a_null_leaves_a_setting_alone_and_a_stale_version_is_409() -> None:
    before = client.get("/v1/settings").json()
    body = {"card_fee_pct": None, "tip_presets_pct": ["10", "15", "20"]}
    done = client.patch("/v1/settings", json=body)
    assert done.status_code == 200 and done.json()["card_fee_pct"] == before["card_fee_pct"]
    stale = client.patch(
        "/v1/settings", json={"tip_presets_pct": ["5"], "version": done.json()["version"] - 1}
    )
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")
    assert client.get("/v1/settings").json()["tip_presets_pct"] == ["10", "15", "20"]


def test_the_default_tax_rate_is_16_or_8_only() -> None:
    assert client.patch("/v1/settings", json={"default_tax_rate": "0.08"}).status_code == 200
    assert client.patch("/v1/settings", json={"default_tax_rate": "0.5"}).status_code == 422
    client.patch("/v1/settings", json={"default_tax_rate": "0.16"})


def test_chart_colors_are_remembered_and_only_the_palettes_are_taken() -> None:
    before = client.get("/v1/settings").json()["chart_colors"]
    mine = {**before, "payroll": "gris"}
    done = client.patch("/v1/settings", json={"chart_colors": mine})
    assert (done.status_code, done.json()["chart_colors"]) == (200, mine)
    assert client.get("/v1/settings").json()["chart_colors"] == mine
    bad = client.patch("/v1/settings", json={"chart_colors": {**mine, "payroll": "verde"}})
    assert bad.status_code == 422
    client.patch("/v1/settings", json={"chart_colors": before})


def test_a_category_is_remembered_with_the_first_free_color() -> None:
    mine = TestClient(app, headers={"X-Mock-Scope": str(uuid4())})
    url = "/v1/finance/expense-categories"
    used = [c["color"] for c in mine.get(url).json()["items"]]
    assert used == ["naranja", "lila", "celeste", "rosa"]
    key = {"Idempotency-Key": str(uuid4())}
    made = mine.post(url, json={"name": "Publicidad"}, headers=key).json()
    assert made["color"] == "amarillo"
    assert mine.post(url, json={"name": "Publicidad"}, headers=key).json() == made
    assert mine.post(url, json={"name": "Local", "color": "rosa"}).json()["color"] == "rosa"
    again = mine.post(url, json={"name": "Publicidad"})
    assert (again.status_code, again.json()["error"]["code"]) == (409, "conflict")

    one = f"{url}/{made['id']}"
    off = mine.patch(one, json={"is_active": False, "version": 1})
    assert (off.status_code, off.json()["version"]) == (200, 2)
    stale = mine.patch(one, json={"name": "Anuncios", "version": 1})
    assert stale.json()["error"]["code"] == "version_conflict"
    assert mine.patch(one, json={"name": "Local"}).json()["error"]["code"] == "conflict"
    names = [c["name"] for c in mine.get(url).json()["items"]]
    assert "Local" in names and "Publicidad" not in names
    assert off.json() in mine.get(url, params={"include_inactive": True}).json()["items"]


def test_an_expense_does_not_take_an_inactive_category() -> None:
    mine = TestClient(app, headers={"X-Mock-Scope": str(uuid4())})
    url = "/v1/finance/expenses"
    kinds = {c["name"]: c["id"] for c in _items(mine, "/v1/finance/expense-categories")}
    off = kinds["Mantenimiento"]
    mine.patch(f"/v1/finance/expense-categories/{off}", json={"is_active": False})
    kept = next(e for e in _items(mine, url) if e["category_id"] == off)
    other = next(e for e in _items(mine, url) if e["category_id"] != off)
    new = {k: kept[k] for k in ("location_id", "category_id", "amount", "payment_method")}
    for refused in (
        mine.post(url, json=new),
        mine.patch(f"{url}/{other['id']}", json={"category_id": off}),
        mine.post(url, json={**new, "category_id": str(uuid4())}),
    ):
        error = refused.json()["error"]
        assert (refused.status_code, error["code"]) == (422, "validation_error")
        assert error["details"][0]["field"] == "category_id"
    # the one that has it keeps it
    same = {"category_id": off, "description": "Fuga"}
    assert mine.patch(f"{url}/{kept['id']}", json=same).status_code == 200
    assert mine.post(url, json={**new, "category_id": kinds["Renta"]}).status_code == 201


def _items(of: TestClient, url: str) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = of.get(url).json()["items"]
    return rows
