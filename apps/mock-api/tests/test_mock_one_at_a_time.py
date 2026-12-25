"""TM-1493: one request at a time. A route that reads the menu while another adds a dish used to
fail with "dictionary changed size during iteration" (a sync route runs in a thread, and a browser
suite shares one mock between workers)."""

import asyncio
import threading
import time
from collections.abc import Iterator

import httpx2 as httpx
import pytest
from fastapi.routing import APIRoute

from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE


@pytest.fixture(autouse=True)
def _leave_the_demo_menu_as_it_was() -> Iterator[None]:
    menu, categories = dict(STATE.menu), list(STATE.new_categories)
    yield
    STATE.menu.clear()
    STATE.menu.update(menu)
    STATE.new_categories[:] = categories


def test_two_requests_never_run_together() -> None:
    inside = 0
    most = 0
    guard = threading.Lock()

    def slow() -> dict[str, int]:
        nonlocal inside, most
        with guard:
            inside += 1
            most = max(most, inside)
        time.sleep(0.05)
        with guard:
            inside -= 1
        return {"ok": 1}

    app.add_api_route("/v1/mock-test-slow", slow)
    try:

        async def run() -> None:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://mock") as api:
                got = await asyncio.gather(*(api.get("/v1/mock-test-slow") for _ in range(6)))
            assert [g.status_code for g in got] == [200] * 6

        asyncio.run(run())
    finally:
        app.router.routes[:] = [
            r
            for r in app.router.routes
            if not (isinstance(r, APIRoute) and r.path == "/v1/mock-test-slow")
        ]
    assert most == 1


def test_alerts_read_while_dishes_are_added() -> None:
    category = demo.CATEGORIES[0].id
    headers = {"X-Mock-Role": "owner"}

    async def run() -> list[int]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://mock", headers=headers
        ) as api:
            calls = []
            for i in range(60):
                calls.append(api.get("/v1/alerts", params={"limit": "200"}))
                body = {"name": f"Carrera {i}", "category_id": str(category), "price": 9500}
                calls.append(api.post("/v1/menu/items", json=body))
            got = await asyncio.gather(*calls)
        return [g.status_code for g in got]

    codes = asyncio.run(run())
    assert [c for c in codes if c not in (200, 201)] == []
