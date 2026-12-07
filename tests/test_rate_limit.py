from gvcsim.regression import service as regression_service
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from gvcsim import auth_routes, regression_routes
from gvcsim.api import app
from gvcsim.rate_limit import RateLimitExceeded, SlidingWindowRateLimiter
from gvcsim.regression.contracts import RegressionRequest
from gvcsim.singleflight import AsyncSingleFlightCache


@pytest.mark.parametrize(
    "kwargs",
    [
        {"limit": 0},
        {"limit": True},
        {"limit": 1, "window_seconds": 0},
        {"limit": 1, "max_keys": 0},
    ],
)
def test_rate_limit_configuration_rejects_nonpositive_or_boolean_values(kwargs):
    with pytest.raises(ValueError, match="positive"):
        SlidingWindowRateLimiter(**kwargs)


def test_sliding_window_is_exact_per_key_and_reports_retry_after():
    now = [100.0]
    limiter = SlidingWindowRateLimiter(2, 10.0, clock=lambda: now[0])

    limiter.check("student")
    limiter.check("student")
    limiter.check("another-student")
    with pytest.raises(RateLimitExceeded) as exc_info:
        limiter.check("student")

    assert exc_info.value.retry_after_header == "10"
    now[0] = 110.001
    limiter.check("student")


def test_sliding_window_bounds_retained_keys_and_can_be_cleared():
    limiter = SlidingWindowRateLimiter(1, max_keys=2)
    limiter.check("first")
    limiter.check("second")
    limiter.check("third")
    assert list(limiter._events) == ["second", "third"]
    limiter.clear()
    assert not limiter._events


def test_login_limit_is_scoped_by_source_and_username(teaching_db, monkeypatch):
    monkeypatch.setattr(auth_routes, "_LOGIN_ACCOUNT_LIMITER", SlidingWindowRateLimiter(2))
    monkeypatch.setattr(auth_routes, "_LOGIN_SOURCE_LIMITER", SlidingWindowRateLimiter(20))
    client = TestClient(app)

    for _ in range(2):
        response = client.post("/api/auth/login", json={"username": "student", "password": "wrong"})
        assert response.status_code == 401
    limited = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"})

    assert limited.status_code == 429
    assert limited.headers["retry-after"] == "60"
    assert limited.json()["detail"] == "尝试次数过多，请约 60 秒后再试。"
    assert client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).status_code == 200


@pytest.mark.parametrize(
    ("route", "request_payload", "limiter_name"),
    [
        (regression_routes.regression_run, RegressionRequest(outcome="network"), "_RUN_LIMITER"),
    ],
)
def test_expensive_regression_routes_limit_each_account_before_repeating_work(
    monkeypatch,
    route,
    request_payload,
    limiter_name,
):
    class Uncached:
        async def get_or_compute(self, _key, factory, *, admit, owner, **_kwargs):
            admit()
            return await factory()

    class Result:
        def to_dict(self):
            return {"status": "ok", "support": {}}

    async def fake_cpu(function, *_args, **_kwargs):
        if function is regression_service.run_design_with_benchmark:
            return Result(), {"benchmark_passed": True}
        return {"draws": []}

    monkeypatch.setattr(regression_service, limiter_name, SlidingWindowRateLimiter(1))
    monkeypatch.setattr(regression_service, "_RESULT_CACHE", Uncached())
    # Neither cache keeps the result, so the second request repeats the work.
    monkeypatch.setattr(regression_service, "_store_payload", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(regression_service.artifacts, "release_identity", lambda: "a" * 32)
    monkeypatch.setattr(regression_service, "read_teaching_panel", lambda: ("a" * 32, object()))
    monkeypatch.setattr(regression_service.concurrency, "run_cpu_bound", fake_cpu)
    request = SimpleNamespace(state=SimpleNamespace(user={"role": "student", "sub": "student", "aid": 2}))

    assert isinstance(asyncio.run(route(request_payload, request)), dict)
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(route(request_payload, request))

    assert exc_info.value.status_code == 429
    assert exc_info.value.headers == {"Retry-After": "60"}


def test_a_run_already_computed_does_not_count_against_the_limit(monkeypatch):
    """The report (or another student) computed this model on the same panel: answering it is not a calculation."""

    class Uncached:
        async def get_or_compute(self, _key, factory, *, admit, owner, **_kwargs):
            admit()
            return await factory()

        def clear(self):
            pass

    computations = []

    async def fake_cpu(function, *_args, **_kwargs):
        computations.append(function)
        return SimpleNamespace(to_dict=lambda: {"status": "ok", "support": {}}), {"benchmark_passed": True}

    panel = object()
    monkeypatch.setattr(regression_service, "_RUN_LIMITER", SlidingWindowRateLimiter(1))
    monkeypatch.setattr(regression_service, "_RESULT_CACHE", Uncached())
    monkeypatch.setattr(regression_service.artifacts, "release_identity", lambda: "a" * 32)
    monkeypatch.setattr(regression_service, "read_teaching_panel", lambda: ("a" * 32, panel))
    monkeypatch.setattr(regression_service.concurrency, "run_cpu_bound", fake_cpu)
    regression_service.clear_result_cache()
    request = SimpleNamespace(state=SimpleNamespace(user={"role": "student", "sub": "student", "aid": 2}))
    payload = RegressionRequest(outcome="trade")

    first = asyncio.run(regression_routes.regression_run(payload, request))
    for _ in range(3):
        assert asyncio.run(regression_routes.regression_run(payload, request)) is first
    assert len(computations) == 1
    # A model not computed yet is a calculation, and this account has used its one.
    other = RegressionRequest(outcome="trade", spec={"x_lags": [0], "controls": [], "fixed_effects": ["year"]})
    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(regression_routes.regression_run(other, request))
    assert exc_info.value.status_code == 429
    regression_service.clear_result_cache()


def test_regression_limit_requires_stable_account_identity():
    request = SimpleNamespace(state=SimpleNamespace(user={"role": "student", "sub": "student"}))
    with pytest.raises(HTTPException) as exc_info:
        regression_routes._require_regression_student(request)
    assert exc_info.value.status_code == 401


@pytest.mark.parametrize("operation", ["run"])
def test_exhausted_initiator_does_not_publish_429_to_49_other_students(monkeypatch, operation):
    async def scenario():
        limit = 12
        limiter = SlidingWindowRateLimiter(limit)
        for _ in range(limit):
            limiter.check(1)
        monkeypatch.setattr(regression_service, "_RUN_LIMITER", limiter)
        monkeypatch.setattr(regression_service, "_RESULT_CACHE", AsyncSingleFlightCache())
        monkeypatch.setattr(regression_service.artifacts, "release_identity", lambda: "a" * 32)
        monkeypatch.setattr(regression_service, "read_teaching_panel", lambda: ("a" * 32, object()))
        computations = []

        async def compute(function, *_args, **_kwargs):
            computations.append(function)
            await asyncio.sleep(0.01)
            if operation == "run":
                return SimpleNamespace(to_dict=lambda: {"status": "ok", "support": {}}), {}
            return {"draws": []}

        monkeypatch.setattr(regression_service.concurrency, "run_cpu_bound", compute)
        route = regression_routes.regression_run
        payload = RegressionRequest(outcome="trade")

        async def call(account_id):
            request = SimpleNamespace(state=SimpleNamespace(user={"role": "student", "aid": account_id}))
            try:
                return await route(payload, request)
            except HTTPException as error:
                return error.status_code

        results = await asyncio.gather(*(call(i) for i in range(1, 51)))
        assert results[0] == 429
        assert all(isinstance(result, dict) for result in results[1:])
        assert len(computations) == 1
        # Even the exhausted student may consume the now-cached result for free.
        assert isinstance(await call(1), dict)

    asyncio.run(scenario())


def test_several_events_are_recorded_together_or_not_at_all():
    now = [100.0]
    limiter = SlidingWindowRateLimiter(4, 10.0, clock=lambda: now[0])
    limiter.check("student", 3)
    now[0] = 101.0
    with pytest.raises(RateLimitExceeded) as exc_info:
        limiter.check("student", 2)
    # One of the three must leave the window first: at 110, nine seconds from now.
    assert exc_info.value.retry_after_header == "9"
    limiter.check("student")  # the refused two were not recorded
    with pytest.raises(ValueError):
        limiter.check("student", 5)


def test_report_generation_charges_the_runs_it_has_to_compute(monkeypatch):
    from gvcsim.regression.design import RegressionDesign
    from gvcsim.regression.spec import ModelSpec

    release = ["a" * 32]
    monkeypatch.setattr(regression_service.artifacts, "release_identity", lambda: release[0])
    monkeypatch.setattr(regression_service, "_RUN_LIMITER", SlidingWindowRateLimiter(3))
    regression_service.clear_result_cache()
    own = ModelSpec((0,), (), ("country_industry", "year"))
    other = ModelSpec((0, 2), (), ("country_industry", "year"))
    designs = [
        RegressionDesign("trade", teaching=True, baseline="FVA_share"),
        RegressionDesign("trade", teaching=True, baseline="FVA_share", spec=own),
    ]
    # The default model was computed on the page: only the student's own model is a new calculation.
    regression_service._store_payload(regression_service._run_key(designs[0]), {"cached": True})
    regression_service.charge_report_runs(7, designs + designs)
    regression_service.charge_report_runs(7, designs[:1])  # all cached: free
    regression_service.charge_report_runs(7, [RegressionDesign("trade", teaching=True, spec=other), designs[1]])
    with pytest.raises(regression_service.RegressionRateLimited) as exc_info:
        regression_service.charge_report_runs(7, designs)
    assert "生成报告要重新计算" in str(exc_info.value) and exc_info.value.retry_after
    # A run cached before the release changed is computed again, so it counts again.
    release[0] = "b" * 32
    assert not regression_service._run_cached(regression_service._run_key(designs[0]))
    # A run on the older panel that ends after the swap keeps the release its panel was read under: it never makes
    # the new release's run look computed (and free).
    regression_service._store_payload(regression_service._run_key(designs[0]), {"late": True}, "a" * 32)
    assert not regression_service._run_cached(regression_service._run_key(designs[0]))
    regression_service.clear_result_cache()


def test_a_new_dataframe_for_the_same_release_reads_the_cached_runs(monkeypatch):
    # The shared CSV cache (32 entries) may hand out a new DataFrame for the same release's panel: a run the limiter
    # let through as cached must then come from the cache, and the other students' runs must stay cached.
    from gvcsim.regression.design import RegressionDesign

    computed = []

    def compute(panel, design):
        computed.append(design.outcome)
        return "result", {"benchmark_passed": True}

    monkeypatch.setattr(regression_service, "run_design_with_benchmark", compute)
    monkeypatch.setattr(
        regression_service, "_run_payload", lambda design, result, benchmark: {"outcome": design.outcome}
    )
    monkeypatch.setattr(regression_service, "_require_y", lambda *_args: None)
    regression_service.clear_result_cache()
    trade, production = (RegressionDesign(outcome, teaching=True) for outcome in ("trade", "production"))
    release = "a" * 32
    regression_service.cached_run(object(), trade, release)
    regression_service.cached_run(object(), production, release)
    assert regression_service._run_cached(regression_service._run_key(trade), release)
    assert regression_service.cached_run(object(), trade, release) == {"outcome": "trade"}
    assert computed == ["trade", "production"]
    assert regression_service._run_cached(regression_service._run_key(production), release)
    # Another release starts over.
    regression_service.cached_run(object(), trade, "b" * 32)
    assert computed == ["trade", "production", "trade"]
    assert not regression_service._run_cached(regression_service._run_key(production), "b" * 32)
    regression_service.clear_result_cache()


def test_reserve_computes_multi_slot_retry_after_matching_check():
    now = [100.0]
    limiter = SlidingWindowRateLimiter(4, 60.0, clock=lambda: now[0])
    limiter.check("student")
    now[0] = 110.0
    limiter.check("student")
    now[0] = 120.0
    limiter.check("student")

    now[0] = 130.0
    with pytest.raises(RateLimitExceeded) as reserve_exc:
        limiter.reserve("student", 3)
    with pytest.raises(RateLimitExceeded) as check_exc:
        limiter.check("student", 3)
    # 3 existing + 3 requested - 4 limit = 2 events must expire; events[1]=110 expires at 170 (40s wait, not 30s).
    assert reserve_exc.value.retry_after_seconds == pytest.approx(40.0)
    assert reserve_exc.value.retry_after_header == "40"
    assert reserve_exc.value.retry_after_seconds == pytest.approx(check_exc.value.retry_after_seconds)

    # Also verify pending + events combination and empty-events pending-only fallback.
    now[0] = 200.0
    limiter.clear()
    limiter.check("student")
    now[0] = 215.0
    limiter.check("student")
    now[0] = 220.0
    token = limiter.reserve("student", 2)
    with pytest.raises(RateLimitExceeded) as pending_exc:
        limiter.reserve("student", 2)
    # 2 events + 2 pending + 2 requested - 4 limit = 2 -> events[1]=215 + 60 - 220 = 55s.
    assert pending_exc.value.retry_after_seconds == pytest.approx(55.0)
    assert pending_exc.value.retry_after_header == "55"
    limiter.finish(token, success=False)

    limiter.clear()
    full_token = limiter.reserve("student", 4)
    with pytest.raises(RateLimitExceeded) as empty_events_exc:
        limiter.reserve("student", 1)
    assert empty_events_exc.value.retry_after_seconds == pytest.approx(60.0)
    limiter.finish(full_token, success=False)


def test_password_change_is_rate_limited_by_account_and_source_and_cleared(teaching_db, monkeypatch):
    monkeypatch.setattr("gvcsim.config.DEMO_MODE", False)
    monkeypatch.setattr(auth_routes, "_PASSWORD_ACCOUNT_LIMITER", SlidingWindowRateLimiter(2))
    monkeypatch.setattr(auth_routes, "_PASSWORD_SOURCE_LIMITER", SlidingWindowRateLimiter(4))
    teaching_db.create_student("pw_limit_s1", "限流一", "initial-pass-001", teacher_username="teacher")
    teaching_db.create_student("pw_limit_s2", "限流二", "initial-pass-002", teacher_username="teacher")
    client = TestClient(app)
    s1_token = client.post("/api/auth/login", json={"username": "pw_limit_s1", "password": "initial-pass-001"}).json()[
        "token"
    ]
    s2_token = client.post("/api/auth/login", json={"username": "pw_limit_s2", "password": "initial-pass-002"}).json()[
        "token"
    ]
    s1_headers = {"Authorization": f"Bearer {s1_token}"}
    s2_headers = {"Authorization": f"Bearer {s2_token}"}

    for _ in range(2):
        bad = client.post(
            "/api/auth/password",
            headers=s1_headers,
            json={"current_password": "wrong-password", "new_password": "new-private-pass-123"},
        )
        assert bad.status_code == 400
    limited_account = client.post(
        "/api/auth/password",
        headers=s1_headers,
        json={"current_password": "initial-pass-001", "new_password": "new-private-pass-123"},
    )
    assert limited_account.status_code == 429
    assert limited_account.headers["retry-after"] == "60"

    # Another student on the same IP still has account budget until source budget (4) is reached.
    ok_other = client.post(
        "/api/auth/password",
        headers=s2_headers,
        json={"current_password": "wrong-password", "new_password": "new-private-pass-123"},
    )
    assert ok_other.status_code == 400
    limited_source = client.post(
        "/api/auth/password",
        headers=s2_headers,
        json={"current_password": "wrong-password", "new_password": "new-private-pass-123"},
    )
    assert limited_source.status_code == 429
    assert limited_source.headers["retry-after"] == "60"

    # Clearing rate limits resets both password limiters.
    auth_routes.clear_rate_limits()
    changed = client.post(
        "/api/auth/password",
        headers=s1_headers,
        json={"current_password": "initial-pass-001", "new_password": "new-private-pass-123"},
    )
    assert changed.status_code == 200
