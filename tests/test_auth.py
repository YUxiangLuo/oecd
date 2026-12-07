import time
import json

import pytest
from fastapi.testclient import TestClient

from gvcsim import api as api_module
from gvcsim import artifacts, auth
from gvcsim.api import app

_REAL_RELEASE_IDENTITY = artifacts.release_identity


def test_login_me_and_bad_credentials(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"})
    assert login.status_code == 200
    body = login.json()
    assert body["expires_at"] > time.time()
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {body['token']}"}).json()["role"] == "student"
    assert client.post("/api/auth/login", json={"username": "student", "password": "wrong"}).status_code == 401


def test_token_is_signed_expiring_and_role_checked(teaching_db, monkeypatch):
    user = auth.authenticate("student", "gvclab2026")
    assert user
    token, expires_at = auth.issue_token(user)
    assert auth.verify_token(token)["sub"] == "student"
    assert auth.verify_token(token + "tampered") is None
    monkeypatch.setattr(auth.time, "time", lambda: expires_at + 1)
    assert auth.verify_token(token) is None


def test_long_teaching_login_survives_multiple_days_but_still_expires(teaching_db, monkeypatch):
    user = auth.authenticate("student", "gvclab2026")
    monkeypatch.setattr(auth.config, "TOKEN_TTL_SECONDS", 30 * 24 * 60 * 60)
    issued_at = int(time.time())
    monkeypatch.setattr(auth.time, "time", lambda: issued_at)
    token, expires_at = auth.issue_token(user)
    assert expires_at == issued_at + 30 * 24 * 60 * 60
    monkeypatch.setattr(auth.time, "time", lambda: issued_at + 20 * 24 * 60 * 60)
    assert auth.verify_token(token)["sub"] == "student"
    monkeypatch.setattr(auth.time, "time", lambda: expires_at)
    assert auth.verify_token(token) is None


def test_token_is_bound_to_dataset_release(teaching_db, monkeypatch):
    user = auth.authenticate("student", "gvclab2026")
    assert user
    token, _expires_at = auth.issue_token(user)
    payload = auth.verify_token(token)
    assert payload["sub"] == "student"
    assert payload["rid"] == "a" * 32
    monkeypatch.setattr(artifacts, "release_identity", lambda _path=None: "b" * 32)
    assert auth.verify_token(token) is None


def test_token_issue_and_verification_require_release_identity(teaching_db, monkeypatch):
    user = auth.authenticate("student", "gvclab2026")
    assert user
    token, _expires_at = auth.issue_token(user)

    def invalid_release(*_args, **_kwargs):
        raise artifacts.ArtifactContractError("dataset metadata checksum mismatch")

    monkeypatch.setattr(artifacts, "release_identity", invalid_release)
    with pytest.raises(auth.AuthenticationUnavailable, match="教学服务暂时不可用"):
        auth.issue_token(user)
    with pytest.raises(auth.AuthenticationUnavailable, match="教学服务暂时不可用"):
        auth.verify_token(token)


def test_missing_release_identity_blocks_login_and_protected_api(teaching_db, monkeypatch):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"})
    assert login.status_code == 200

    def invalid_release(*_args, **_kwargs):
        raise artifacts.ArtifactContractError("dataset metadata checksum mismatch")

    monkeypatch.setattr(artifacts, "release_identity", invalid_release)
    denied_login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"})
    assert denied_login.status_code == 503
    denied_api = client.get(
        "/api/steps",
        headers={"Authorization": f"Bearer {login.json()['token']}"},
    )
    assert denied_api.status_code == 503
    assert denied_api.json()["detail"] == auth.SERVICE_UNAVAILABLE_MESSAGE  # operator detail goes to the log


def test_password_change_updates_credentials_and_revokes_existing_token(teaching_db, monkeypatch):
    # A real deployment: outside demo mode the teacher may change their own password.
    monkeypatch.setattr("gvcsim.config.DEMO_MODE", False)
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    headers = {"Authorization": f"Bearer {login['token']}"}
    changed = client.post(
        "/api/auth/password",
        headers=headers,
        json={"current_password": "gvclab2026", "new_password": "teacher-new-private-password"},
    )
    assert changed.json() == {"ok": True, "reauthenticate": True}
    assert client.get("/api/auth/me", headers=headers).status_code == 401
    assert client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).status_code == 401
    assert (
        client.post(
            "/api/auth/login", json={"username": "teacher", "password": "teacher-new-private-password"}
        ).status_code
        == 200
    )
    assert teaching_db.change_own_password("teacher", "teacher-new-private-password", "gvclab2026-reset")


def test_teacher_on_the_initial_password_is_reminded_until_it_changes(teaching_db, monkeypatch):
    """classroom-init asks the first teacher to replace the password the deployment set: login and /me say whether
    the teacher still uses it, so the workspace can remind them."""
    monkeypatch.setattr("gvcsim.config.DEMO_MODE", False)
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    assert login["user"]["initial_password"] is True
    headers = {"Authorization": f"Bearer {login['token']}"}
    assert client.get("/api/auth/me", headers=headers).json()["initial_password"] is True
    # A student on the password the teacher gave (here the bootstrap's) is reminded too.
    student = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    assert student["user"]["initial_password"] is True
    client.post(
        "/api/auth/password",
        headers=headers,
        json={"current_password": "gvclab2026", "new_password": "teacher-own-private-password"},
    )
    relogin = client.post(
        "/api/auth/login", json={"username": "teacher", "password": "teacher-own-private-password"}
    ).json()
    assert relogin["user"]["initial_password"] is False
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {relogin['token']}"}).json()
    assert me["initial_password"] is False
    assert teaching_db.change_own_password("teacher", "teacher-own-private-password", "gvclab2026-reset")


def test_demo_teacher_is_not_reminded_to_change_the_shared_password(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    assert login["user"]["initial_password"] is False


def test_teacher_password_reset_revokes_student_token(teaching_db):
    client = TestClient(app)
    teacher_login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    teaching_db.create_student("reset-target", "改密目标", "reset-target-password", teacher_username="teacher")
    student_login = client.post(
        "/api/auth/login", json={"username": "reset-target", "password": "reset-target-password"}
    ).json()
    account_id = teaching_db.find_account("reset-target")["id"]
    response = client.post(
        f"/api/classroom/students/{account_id}",
        headers={"Authorization": f"Bearer {teacher_login['token']}"},
        json={"password": "student-reset-private-password"},
    )
    assert response.status_code == 200
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {student_login['token']}"}).status_code == 401


def test_demo_seed_password_cannot_be_changed_by_teacher(teaching_db):
    client = TestClient(app)
    teacher_login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    account_id = teaching_db.find_account("student")["id"]
    response = client.post(
        f"/api/classroom/students/{account_id}",
        headers={"Authorization": f"Bearer {teacher_login['token']}"},
        json={"password": "student-reset-private-password"},
    )
    assert response.status_code == 409
    assert "演示账号不能修改密码" in response.json()["detail"]
    assert client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).status_code == 200


def test_demo_seed_student_cannot_change_own_password(teaching_db):
    client = TestClient(app)
    student_login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    response = client.post(
        "/api/auth/password",
        headers={"Authorization": f"Bearer {student_login['token']}"},
        json={"current_password": "gvclab2026", "new_password": "student-new-private-password"},
    )
    assert response.status_code == 400
    assert "演示账号不能修改密码" in response.json()["detail"]
    assert client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).status_code == 200


def test_demo_teacher_cannot_change_own_password(teaching_db):
    # The login page's 教师身份 chip fills in this password; changing it would lock everyone out of the demo.
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).json()
    response = client.post(
        "/api/auth/password",
        headers={"Authorization": f"Bearer {login['token']}"},
        json={"current_password": "gvclab2026", "new_password": "teacher-new-private-password"},
    )
    assert response.status_code == 400
    assert "演示账号不能修改密码" in response.json()["detail"]
    assert client.post("/api/auth/login", json={"username": "teacher", "password": "gvclab2026"}).status_code == 200


def test_existing_token_uses_current_display_name_after_teacher_rename(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    account_id = teaching_db.find_account("student")["id"]

    updated = teaching_db.update_student(
        account_id,
        {"display_name": "改名后的同学"},
        teacher_username="teacher",
    )

    assert updated is not None
    assert updated["display_name"] == "改名后的同学"
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {login['token']}"})
    assert response.status_code == 200
    assert response.json()["name"] == "改名后的同学"
    assert auth.verify_token(login["token"])["name"] == "改名后的同学"


def test_role_authorization_uses_signed_claim(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    response = client.get("/api/classroom/students", headers={"Authorization": f"Bearer {login['token']}"})
    assert response.status_code == 403


def test_authenticated_middleware_offloads_database_check(teaching_db, monkeypatch):
    original = api_module.anyio.to_thread.run_sync
    calls = []

    async def recording_run_sync(function, *args, **kwargs):
        calls.append(function)
        return await original(function, *args, **kwargs)

    monkeypatch.setattr(api_module.anyio.to_thread, "run_sync", recording_run_sync)
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    response = client.get("/api/steps", headers={"Authorization": f"Bearer {login['token']}"})

    assert response.status_code == 200
    assert auth.verify_token in calls


def test_workspace_reports_the_authenticated_release_for_draft_recovery(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    workspace = client.get("/api/classroom/session", headers={"Authorization": f"Bearer {login['token']}"})
    assert workspace.status_code == 200
    assert workspace.json()["release_id"] == "a" * 32
    assert workspace.json()["updated_at"] is None


def test_corrupt_artifacts_block_valid_tokens_and_new_logins(teaching_db, monkeypatch):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"})
    token = login.json()["token"]

    def corrupted(*_args, **_kwargs):
        raise artifacts.ArtifactContractError("artifact checksum mismatch")

    monkeypatch.setattr(artifacts, "validate_release_cached", corrupted)
    response = client.get("/api/classroom/session", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 503
    assert client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).status_code == 503
    monkeypatch.setattr(artifacts, "validate_release_cached", lambda: {"release_id": "a" * 32})
    assert client.get("/api/classroom/session", headers={"Authorization": f"Bearer {token}"}).status_code == 200


@pytest.mark.parametrize(
    "payload", [b"\xff", json.dumps({"release_id": "a" * 32, "metadata_sha256": "0" * 64, "note": "\ud800"}).encode()]
)
def test_malformed_metadata_is_dependency_failure_not_invalid_token(teaching_db, monkeypatch, tmp_path, payload):
    client = TestClient(app, raise_server_exceptions=False)
    credentials = {"username": "student", "password": "gvclab2026"}
    login = client.post("/api/auth/login", json=credentials).json()
    (tmp_path / "dataset.json").write_bytes(payload)
    monkeypatch.setattr(artifacts, "release_identity", lambda: _REAL_RELEASE_IDENTITY(tmp_path))
    headers = {"Authorization": f"Bearer {login['token']}"}
    assert client.get("/api/auth/me", headers=headers).status_code == 503
    assert client.post("/api/auth/login", json=credentials).status_code == 503


def test_demo_student_suggestion_prefers_unused_accounts_and_spreads_concurrent_loads(teaching_db, monkeypatch):
    from fastapi.testclient import TestClient

    from gvcsim import auth_routes
    from gvcsim.api import app

    monkeypatch.setattr(auth_routes, "_recent_demo_suggestions", {})
    for username in ("student02", "student03", "student04"):
        teaching_db.create_student(username, username, "valid-password-2026", "", "teacher")
    client = TestClient(app)
    # "student" has just logged in, so it is in use and never suggested; the idle accounts go one per page load.
    assert client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).status_code == 200
    first = client.get("/api/auth/demo-student").json()["username"]
    second = client.get("/api/auth/demo-student").json()["username"]
    assert {first, second} <= {"student02", "student03", "student04"} and first != second
    # A reload of the first tab gets its account back instead of holding another one.
    assert client.get("/api/auth/demo-student", params={"keep": first}).json()["username"] == first
    third = client.get("/api/auth/demo-student").json()["username"]
    assert third not in {first, second, "student"}
    # With every idle account just suggested, the oldest suggestion nobody logged into comes back (the reload
    # renewed the first tab's hold, so that is the second one).
    assert client.get("/api/auth/demo-student").json()["username"] == second
    # Once it is logged into, it is in use and is no longer handed out, not even to the tab that kept it.
    assert (
        client.post("/api/auth/login", json={"username": second, "password": "valid-password-2026"}).status_code == 200
    )
    assert client.get("/api/auth/demo-student", params={"keep": second}).json()["username"] == first


def test_demo_student_suggestion_is_empty_when_every_account_is_in_use(teaching_db, monkeypatch):
    from fastapi.testclient import TestClient

    from gvcsim import auth_routes
    from gvcsim.api import app

    monkeypatch.setattr(auth_routes, "_recent_demo_suggestions", {})
    client = TestClient(app)
    assert client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).status_code == 200
    assert client.get("/api/auth/demo-student").json() == {"username": None}


def test_demo_student_suggestion_is_rate_limited_per_source(teaching_db, monkeypatch):
    from fastapi.testclient import TestClient

    from gvcsim import auth_routes
    from gvcsim.api import app
    from gvcsim.rate_limit import SlidingWindowRateLimiter

    monkeypatch.setattr(auth_routes, "_DEMO_SUGGESTION_LIMITER", SlidingWindowRateLimiter(2))
    client = TestClient(app)
    assert client.get("/api/auth/demo-student").status_code == 200
    assert client.get("/api/auth/demo-student").status_code == 200
    limited = client.get("/api/auth/demo-student")
    assert limited.status_code == 429 and "Retry-After" in limited.headers


def test_demo_student_suggestion_does_not_exist_outside_demo_mode(teaching_db, monkeypatch):
    from fastapi.testclient import TestClient

    from gvcsim import config
    from gvcsim.api import app

    monkeypatch.setattr(config, "DEMO_MODE", False)
    assert TestClient(app).get("/api/auth/demo-student").status_code == 404


def test_login_reads_a_full_width_username_as_ascii(teaching_db):
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": "　ｓｔｕｄｅｎｔ ", "password": "gvclab2026"})
    assert login.status_code == 200


def test_student_on_the_teachers_password_is_reminded_until_they_change_it(teaching_db):
    client = TestClient(app)
    teaching_db.create_student("imported01", "导入学生", "imported01-initial", teacher_username="teacher")
    login = client.post("/api/auth/login", json={"username": "imported01", "password": "imported01-initial"}).json()
    assert login["user"]["initial_password"] is True
    headers = {"Authorization": f"Bearer {login['token']}"}
    assert client.get("/api/auth/me", headers=headers).json()["initial_password"] is True
    client.post(
        "/api/auth/password",
        headers=headers,
        json={"current_password": "imported01-initial", "new_password": "imported01-own-password"},
    )
    relogin = client.post(
        "/api/auth/login", json={"username": "imported01", "password": "imported01-own-password"}
    ).json()
    assert relogin["user"]["initial_password"] is False
    # Demo students share a password on purpose: no reminder.
    demo = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()
    assert demo["user"]["initial_password"] is False


def test_password_change_precomputes_hash_outside_conn_and_guards_concurrent_reset(teaching_db, monkeypatch):
    from contextlib import contextmanager

    monkeypatch.setattr("gvcsim.config.DEMO_MODE", False)
    student = teaching_db.create_student("pw_race_s1", "并发改密", "initial-race-pass", teacher_username="teacher")

    events: list[str] = []
    executed_sql: list[str] = []
    original_hash = teaching_db.hash_password
    original_conn = teaching_db.conn
    in_conn = False

    def tracking_hash(password: str, salt_hex: str) -> str:
        events.append("hash_in_conn" if in_conn else "hash_outside_conn")
        return original_hash(password, salt_hex)

    class RecordingConn:
        def __init__(self, inner):
            self._inner = inner

        def execute(self, query, *args, **kwargs):
            executed_sql.append(str(query))
            return self._inner.execute(query, *args, **kwargs)

    @contextmanager
    def tracking_conn():
        nonlocal in_conn
        in_conn = True
        try:
            with original_conn() as inner:
                yield RecordingConn(inner)
        finally:
            in_conn = False

    monkeypatch.setattr(teaching_db, "hash_password", tracking_hash)
    monkeypatch.setattr(teaching_db, "conn", tracking_conn)

    assert teaching_db.change_own_password("pw_race_s1", "initial-race-pass", "student-chosen-pass-1") is True
    assert events == ["hash_outside_conn", "hash_in_conn"]
    assert any("FOR UPDATE" in q and "auth_version" in q for q in executed_sql)
    assert any("UPDATE accounts" in q and "AND auth_version=%s" in q for q in executed_sql)

    # Simulate a concurrent teacher reset landing right before the student's transaction acquires FOR UPDATE
    # (and also simulate auth_version mismatch on UPDATE).
    monkeypatch.setattr(teaching_db, "hash_password", original_hash)
    monkeypatch.setattr(teaching_db, "conn", original_conn)
    teaching_db.update_student(student["id"], {"password": "teacher-reset-pass-2"}, teacher_username="teacher")
    assert teaching_db.change_own_password("pw_race_s1", "student-chosen-pass-1", "student-chosen-pass-3") is False
    assert auth.authenticate("pw_race_s1", "teacher-reset-pass-2") is not None

    # Also verify explicit auth_version guard on UPDATE when auth_version advances mid-check.
    @contextmanager
    def stale_version_conn():
        with original_conn() as inner:

            class StaleVersionConn:
                def execute(self, query, params=None, **kwargs):
                    result = inner.execute(query, params, **kwargs)
                    if "SELECT id,pw_salt,pw_hash,auth_version" in str(query):
                        row = result.fetchone()

                        class FakeResult:
                            def fetchone(self_inner):
                                return {**row, "auth_version": row["auth_version"] - 1} if row else None

                        return FakeResult()
                    return result

            yield StaleVersionConn()

    monkeypatch.setattr(teaching_db, "conn", stale_version_conn)
    assert teaching_db.change_own_password("pw_race_s1", "teacher-reset-pass-2", "student-chosen-pass-4") is False
    monkeypatch.setattr(teaching_db, "conn", original_conn)
    assert auth.authenticate("pw_race_s1", "teacher-reset-pass-2") is not None
