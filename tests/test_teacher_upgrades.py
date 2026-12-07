"""Tests for Teacher Portal Phase B-2 backend upgrades:
- list_students SQL provenance slimming (3-query invariant preserved)
- GET /api/classroom/students/export (UTF-8 BOM, RFC 5987 header, formula neutralization, filter parity)
- GET /api/classroom/students/{account_id}/progress (15-step authoritative drill-down)
- POST /api/classroom/students/batch-enrollment (atomic bulk assignment & concurrency)
"""

from __future__ import annotations

import csv
import io
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from urllib.parse import unquote

from fastapi.testclient import TestClient

from gvcsim import api as api_module
from gvcsim import config, quizzes
from gvcsim.classroom import db, management
from gvcsim.regression import workbench
from gvcsim.regression.teaching import VERSION as TEACHING_VERSION
from gvcsim.session import empty_session, make_record


def _client(username: str | None = "teacher", password: str = "gvclab2026") -> TestClient:
    client = TestClient(api_module.app)
    if username is not None:
        login = client.post("/api/auth/login", json={"username": username, "password": password})
        assert login.status_code == 200, login.text
        client.headers.update({"Authorization": f"Bearer {login.json()['token']}"})
    return client


def _pass_step_quiz(session: dict, step: int) -> None:
    bank = quizzes.default_bank()
    entry = bank["steps"][str(step)]
    answers = {q["id"]: q["correct"] for q in entry["questions"]}
    record = session["steps"].setdefault(str(step), make_record({}))
    record["data"]["quiz"] = {"version": entry["version"], "answers": answers}


def _save_report(username: str, markdown: str = "# report", provenance: dict | None = None) -> dict:
    row = db.get_session(username)
    if row is None:
        saved = db.save_session(username, empty_session())
        assert saved is not None
        session_updated_at = saved["updated_at"]
    else:
        session_updated_at = row["updated_at"]
    current = db.latest_report(username)
    result = db.save_generated_report(
        username,
        markdown,
        provenance or {"years": [2020], "runs": [], "quiz_revision": 0},
        session_updated_at,
        current["updated_at"] if current else None,
    )
    assert result is not None
    return result


def test_list_students_slims_provenance_and_keeps_three_queries(teaching_db, monkeypatch):
    _save_report("student", "# r", {"years": [2020], "runs": [{"huge": "x" * 1000}], "quiz_revision": 0})
    db.submit_report("student")

    original_conn = db.conn
    executed_sql: list[str] = []

    class RecordingConnection:
        def __init__(self, inner):
            self._inner = inner

        def execute(self, query, *args, **kwargs):
            executed_sql.append(str(query))
            return self._inner.execute(query, *args, **kwargs)

    @contextmanager
    def recording_conn():
        with original_conn() as inner:
            yield RecordingConnection(inner)

    monkeypatch.setattr(db, "conn", recording_conn)
    rows = db.list_students("teacher")
    assert len(rows) == 1
    assert len(executed_sql) == 4
    assert executed_sql[0] == "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
    roster_sql = executed_sql[3]
    assert "provenance->>'report_inputs_fingerprint'" in roster_sql
    assert "r.provenance AS" not in roster_sql
    assert rows[0]["report_state"] == "pending"
    assert rows[0]["report_outdated"] is False
    assert 15 in rows[0]["verified_completed_steps"]

    # Mutating the session marks the submitted report outdated using only the fingerprint.
    changed = empty_session()
    changed["steps"]["1"] = make_record({"note": "edited"})
    db.save_session("student", changed)
    refreshed = db.list_students("teacher")[0]
    assert refreshed["report_outdated"] is True
    assert 15 in refreshed["verified_completed_steps"]

    # _learning_status_in_conn also uses the slimmed fingerprint query.
    account = db.find_account("student")
    assert account is not None
    with original_conn() as conn:
        status = db._learning_status_in_conn(conn, account["id"])
    assert status["report_outdated"] is True


def test_neutralize_csv_text_covers_ascii_fullwidth_and_leading_control_chars():
    cases = [
        ("=SUM(A1)", "'=SUM(A1)"),
        ("+1+1", "'+1+1"),
        ("-2026", "'-2026"),
        ("@cmd", "'@cmd"),
        ("＝SUM(A1)", "'＝SUM(A1)"),
        ("＋1", "'＋1"),
        ("－1", "'－1"),
        ("＠cmd", "'＠cmd"),
        ("   =HYPERLINK()", "'   =HYPERLINK()"),
        ("\u3000＝CMD()", "'\u3000＝CMD()"),
        ("\t正常", "'\t正常"),
        ("\r=1+1", "'\r=1+1"),
        ("\n普通", "'\n普通"),
        ("\u200b=SUM(A1)", "'\u200b=SUM(A1)"),
        ("\ufeff+1", "'\ufeff+1"),
        ("\u200c\u200d @cmd", "'\u200c\u200d @cmd"),
        ("  \u200b＝SUM(1)", "'  \u200b＝SUM(1)"),
        ("\u200b正常文本", "\u200b正常文本"),
        ("张三", "张三"),
        ("0012345", "0012345"),
        ("", ""),
        (None, ""),
    ]
    for raw, expected in cases:
        assert management.neutralize_csv_text(raw) == expected


def test_export_students_csv_auth_headers_formula_protection_and_filter_parity(teaching_db):
    anon = _client(None)
    student_client = _client("student")
    teacher = _client("teacher")

    assert anon.get("/api/classroom/students/export").status_code == 401
    assert student_client.get("/api/classroom/students/export").status_code == 403

    # Validation errors match list_reports rules.
    assert teacher.get("/api/classroom/students/export", params={"class_id": 1}).status_code == 422
    assert teacher.get("/api/classroom/students/export", params={"term_id": 1, "class_id": 0}).status_code == 422
    assert teacher.get("/api/classroom/students/export", params={"status": "bogus"}).status_code == 422
    assert teacher.get("/api/classroom/students/export", params={"step_missing": 0}).status_code == 422
    assert teacher.get("/api/classroom/students/export", params={"step_missing": 16}).status_code == 422

    term = db.create_term("2026 秋季学期", "teacher")
    cls_a = db.create_class_group(term["id"], "国贸 1 班", "teacher")
    cls_b = db.create_class_group(term["id"], "国贸 2 班", "teacher")
    assert cls_a is not None and cls_b is not None

    # Create 5 additional students alongside seed "student" so all 6 operational states exist:
    # 1. student (seed): not_started (only auto-viewed step 1)
    s_auto = empty_session()
    s_auto["steps"]["1"] = make_record({"observation": {"auto": True, "row": "CHN_C26"}})
    db.save_session("student", s_auto)
    db.set_student_enrollment(db.find_account("student")["id"], term["id"], cls_a["id"], "teacher")

    # 2. s_prog: in_progress (step 1 quiz passed, no report), unassigned
    s_prog = db.create_student("s_prog", "=进行中同学", "password-123456", "00123", "teacher")
    sess_prog = empty_session()
    _pass_step_quiz(sess_prog, 1)
    db.save_session("s_prog", sess_prog)

    # 3. s_draft: draft report (counts in both in_progress and draft), class A
    s_draft = db.create_student("s_draft", "＋草稿同学", "password-123456", "-002", "teacher", cls_a["id"])
    _save_report("s_draft", "# draft")

    # 4. s_pend: pending report (not outdated), class A
    s_pend = db.create_student("s_pend", "  @待评同学", "password-123456", "003", "teacher", cls_a["id"])
    _save_report("s_pend", "# pending")
    db.submit_report("s_pend")

    # 5. s_grad: graded report with formula-like feedback, class B (later archived to verify label)
    s_grad = db.create_student("s_grad", "已评同学", "password-123456", "＝004", "teacher", cls_b["id"])
    sess_grad = empty_session()
    _pass_step_quiz(sess_grad, 1)
    db.save_session("s_grad", sess_grad)
    _save_report("s_grad", "# graded")
    submitted_grad = db.submit_report("s_grad")
    assert submitted_grad is not None
    db.grade_report(s_grad["id"], 93, '＝HYPERLINK("http://evil")\n很好', "teacher", submitted_grad["updated_at"])

    # 6. s_out: submitted then edited -> pending + outdated, class A
    s_out = db.create_student("s_out", "更新未重交", "password-123456", "005", "teacher", cls_a["id"])
    _save_report("s_out", "# outdated")
    db.submit_report("s_out")
    edited = empty_session()
    edited["steps"]["2"] = make_record({"note": "changed"})
    db.save_session("s_out", edited)

    db.update_class_group(cls_b["id"], {"is_active": False}, "teacher")

    # Full export with Chinese semester/class scope checks RFC 5987 ASCII-safe header + UTF-8 BOM + CRLF.
    resp_all = teacher.get("/api/classroom/students/export")
    assert resp_all.status_code == 200
    assert resp_all.headers["content-type"].startswith("text/csv; charset=utf-8")
    assert resp_all.headers["cache-control"] == "no-store"
    cd = resp_all.headers["content-disposition"]
    cd.encode("latin-1")  # Must be pure ASCII/Latin-1 safe for ASGI.
    assert 'filename="gvcsim-students-' in cd
    assert "filename*=UTF-8''" in cd
    utf8_name = unquote(cd.split("filename*=UTF-8''", 1)[1])
    assert utf8_name.startswith("学生进度与成绩-全部学生-") and utf8_name.endswith(".csv")

    raw_bytes = resp_all.content
    assert raw_bytes.startswith(b"\xef\xbb\xbf")
    assert b"\r\n" in raw_bytes
    assert b"pw_hash" not in raw_bytes and b"pw_salt" not in raw_bytes and b"auth_version" not in raw_bytes

    decoded = raw_bytes.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(decoded)))
    assert len(rows) == 6
    by_user = {row["用户名"]: row for row in rows}

    # Check formula neutralization + numeric columns + archived class label.
    assert by_user["s_prog"]["姓名"] == "'=进行中同学"
    assert by_user["s_prog"]["学号"] == "00123"  # leading zeros kept without formula wrapping
    assert by_user["s_prog"]["分数"] == ""  # numeric empty, never "—"
    assert by_user["s_prog"]["已完成步骤数(共15步)"] == "1"

    assert by_user["s_draft"]["姓名"] == "'＋草稿同学"
    assert by_user["s_draft"]["学号"] == "'-002"
    assert by_user["s_draft"]["报告状态"] == "草稿（未提交）"

    assert by_user["s_pend"]["姓名"] == "'  @待评同学"
    assert by_user["s_pend"]["记录更新未重交"] == "否"

    assert by_user["s_grad"]["学号"] == "'＝004"
    assert by_user["s_grad"]["分数"] == "93"
    assert by_user["s_grad"]["教师评语"] == '\'＝HYPERLINK("http://evil")\n很好'
    assert by_user["s_grad"]["评阅人"] == "老师"
    assert "（已归档）" in by_user["s_grad"]["学期与班级"]

    assert by_user["s_out"]["记录更新未重交"] == "是"

    def exported_usernames(**params) -> set[str]:
        res = teacher.get("/api/classroom/students/export", params=params)
        assert res.status_code == 200
        res.headers["content-disposition"].encode("latin-1")
        parsed = list(csv.DictReader(io.StringIO(res.content.decode("utf-8-sig"))))
        return {item["用户名"] for item in parsed}

    # Status filter exact parity with StudentsTab M5 buckets.
    s_not_started = exported_usernames(status="not_started")
    s_in_progress = exported_usernames(status="in_progress")
    s_pending = exported_usernames(status="pending")
    s_graded = exported_usernames(status="graded")
    assert s_not_started == {"student"}
    assert s_in_progress == {"s_prog", "s_draft"}
    assert s_pending == {"s_pend", "s_out"}
    assert s_graded == {"s_grad"}
    # Disjoint partition of all 6 students:
    assert len(s_not_started | s_in_progress | s_pending | s_graded) == 6
    assert not (s_not_started & s_in_progress)
    assert not (s_in_progress & s_pending)

    assert exported_usernames(status="draft") == {"s_draft"}
    assert exported_usernames(status="outdated") == {"s_out"}

    # Academic filters + Chinese filename in RFC 5987 header.
    resp_cls = teacher.get("/api/classroom/students/export", params={"term_id": term["id"], "class_id": cls_a["id"]})
    assert resp_cls.status_code == 200
    utf8_cls_name = unquote(resp_cls.headers["content-disposition"].split("filename*=UTF-8''", 1)[1])
    assert "2026 秋季学期" in utf8_cls_name and "国贸 1 班" in utf8_cls_name
    assert exported_usernames(term_id=term["id"], class_id=cls_a["id"]) == {"student", "s_draft", "s_pend", "s_out"}
    assert exported_usernames(term_id=term["id"], class_id=-1) == {"s_prog"}
    assert exported_usernames(term_id=term["id"]) == {"student", "s_draft", "s_pend", "s_grad", "s_out"}

    # Search q (Unicode/space normalization) & step_missing.
    assert exported_usernames(q="已 评 同 学") == {"s_grad"}
    assert exported_usernames(step_missing=1) == {"student", "s_draft", "s_pend", "s_out"}
    assert exported_usernames(step_missing=15) == {"student", "s_prog", "s_draft"}
    assert s_prog["id"] > 0 and s_draft["id"] > 0 and s_pend["id"] > 0 and s_out["id"] > 0


def test_student_progress_drilldown_pre_and_post_submission(teaching_db):
    anon = _client(None)
    student_client = _client("student")
    teacher = _client("teacher")

    student_account = db.find_account("student")
    teacher_account = db.find_account("teacher")
    assert student_account is not None and teacher_account is not None
    sid = student_account["id"]

    assert anon.get(f"/api/classroom/students/{sid}/progress").status_code == 401
    assert student_client.get(f"/api/classroom/students/{sid}/progress").status_code == 403
    assert teacher.get("/api/classroom/students/999999/progress").status_code == 404
    assert teacher.get(f"/api/classroom/students/{teacher_account['id']}/progress").status_code == 404

    # 1. Student with no session yet: graceful 0/15 breakdown.
    empty_resp = teacher.get(f"/api/classroom/students/{sid}/progress")
    assert empty_resp.status_code == 200
    empty_data = empty_resp.json()
    assert empty_data["summary"] == {
        "verified_completed_count": 0,
        "verified_total_steps": 15,
        "quiz_passed_count": 0,
        "quiz_total_steps": 14,
        "material_ready_count": 0,
        "material_total_steps": 14,
        "analysis_ready_count": 0,
        "analysis_total_fields": 3,
        "report_ready": False,
    }
    assert len(empty_data["steps"]) == 15
    assert empty_data["steps"][0]["quiz_passed"] is False
    assert empty_data["steps"][0]["material_ready"] is False
    assert empty_data["steps"][14]["quiz_passed"] is None
    assert empty_data["steps"][14]["complete"] is False

    # 2. Pre-submission partial progress across quizzes, materials, step 10, step 11 custom model, and step 15 draft.
    session = empty_session()
    _pass_step_quiz(session, 1)
    session["steps"]["1"]["data"]["observation"] = {
        "row": "CHN_C26",
        "column": "USA_C26",
        "value": 1234.5,
        "year": 2020,
        "table": "z",
    }
    # Step 2: quiz passed, valid table material.
    _pass_step_quiz(session, 2)
    session["steps"]["2"]["data"].update(
        {
            "metric": "FVA_share",
            "compared": ["CHN"],
            "observations": [
                {
                    "entity": "CHN",
                    "country": "CHN",
                    "year": 2020,
                    "value": 0.18,
                    "metric": "FVA_share",
                    "unit": "%",
                    "release": "a" * 32,
                    "scope": "country",
                    "source": "auto-indicator-comparison",
                }
            ],
        }
    )
    # Step 3: quiz passed, material missing.
    _pass_step_quiz(session, 3)
    # Step 6: quiz NOT passed, valid trend material with raw observations (must NOT leak raw observations!).
    session["steps"]["6"] = make_record(
        {
            "compared": ["CHN", "USA"],
            "observations": [
                {
                    "entity": c,
                    "country": c,
                    "year": y,
                    "value": 0.25,
                    "metric": "FVA_share",
                    "unit": "%",
                    "release": "a" * 32,
                    "scope": "country",
                    "source": "explicit-indicator-trend",
                }
                for c in ("CHN", "USA")
                for y in (2016, 2020)
            ],
        }
    )
    # Step 9: valid network ranking material.
    session["steps"]["9"] = make_record(
        {
            "compared": ["CHN", "DEU"],
            "observations": [
                {
                    "entity": c,
                    "country": c,
                    "industry": "C26",
                    "year": 2020,
                    "value": 5000.0,
                    "metric": "weighted degree",
                    "unit": "百万美元",
                    "release": "a" * 32,
                    "scope": "country-industry",
                    "source": "explicit-network-ranking",
                }
                for c in ("CHN", "DEU")
            ],
        }
    )
    # Step 10: valid teaching panel observation.
    session["steps"]["10"] = make_record(
        {
            "compared": ["CAN", "AUS"],
            "teaching_country": "CAN",
            "teaching_industry": "C29",
            "teaching_year": 2019,
            "viewed_teaching_panel": True,
            "teaching_panel_version": TEACHING_VERSION,
            "teaching_observation": {
                "country": "CAN",
                "year": 2019,
                "version": TEACHING_VERSION,
                "teaching_export_share_w": 0.4,
                "teaching_tariff_rate_tau": 0.25,
                "teaching_tariff_exposure": 0.1,
            },
        }
    )
    # Step 11: optional workbench model recorded (without default run yet).
    session["steps"]["11"] = make_record(
        {
            "experiment": {
                "spec": workbench.PRESETS[0][4].to_dict(),
                "saved_at": "2026-10-18T00:00:00Z",
                "snapshot": {"depvar_label": "外国增加值项占比", "depvar_kind": "share", "result": {}},
            }
        }
    )
    # Step 15: 1 valid reflection (with bidi control), 1 too short, 1 empty.
    session["steps"]["15"] = make_record(
        {
            "research_question": "\u202e中美制造业关税冲击对外国增加值占比的影响分析研究",
            "evidence_interpretation": "太短了",
            "limitations": "",
        }
    )
    db.save_session("student", session)

    resp = teacher.get(f"/api/classroom/students/{sid}/progress")
    assert resp.status_code == 200
    payload = resp.json()
    raw_text = json.dumps(payload, ensure_ascii=False)
    assert "pw_hash" not in raw_text and "pw_salt" not in raw_text and "auth_version" not in raw_text
    assert '"observations"' not in raw_text
    assert '"answers"' not in raw_text
    assert "\u202e" not in raw_text  # bidi control stripped from preview

    by_step = {item["step"]: item for item in payload["steps"]}
    assert payload["summary"]["quiz_passed_count"] == 3
    assert payload["summary"]["material_ready_count"] == 5  # steps 1, 2, 6, 9, 10
    assert payload["summary"]["analysis_ready_count"] == 1
    assert payload["summary"]["report_ready"] is False

    assert by_step[1]["quiz_passed"] is True and by_step[1]["material_ready"] is True
    assert by_step[1]["countries"] == ["CHN", "USA"]
    assert "CHN 中国" in (by_step[1]["material_summary"] or "")

    assert by_step[2]["quiz_passed"] is True and by_step[2]["material_ready"] is True
    assert "CHN 中国" in (by_step[2]["material_summary"] or "")

    assert by_step[3]["quiz_passed"] is True and by_step[3]["material_ready"] is False
    assert by_step[3]["material_missing"]

    assert by_step[6]["quiz_passed"] is False and by_step[6]["material_ready"] is True
    assert "历年变化" in (by_step[6]["material_summary"] or "")
    assert "4 条读数" in (by_step[6]["material_summary"] or "")
    assert by_step[6]["countries"] == ["CHN", "USA"]

    assert by_step[9]["material_ready"] is True
    assert "行业排名" in (by_step[9]["material_summary"] or "")
    assert "C26 计算机电子光学" in (by_step[9]["material_summary"] or "")

    assert by_step[10]["material_ready"] is True
    assert "CAN 加拿大" in (by_step[10]["material_summary"] or "")
    assert "C29 汽车及零部件" in (by_step[10]["material_summary"] or "")

    assert by_step[11]["material_ready"] is False
    assert by_step[11]["custom_model"] is not None
    assert by_step[11]["custom_model"]["name"] == "去掉汇率变动"
    assert by_step[11]["custom_model"]["baseline_label"] == "外国增加值项占比"

    ref_by_key = {item["key"]: item for item in payload["reflection"]}
    assert ref_by_key["research_question"]["ready"] is True
    assert ref_by_key["evidence_interpretation"]["ready"] is False
    assert ref_by_key["evidence_interpretation"]["length"] == 3
    assert ref_by_key["limitations"]["ready"] is False

    # 3. Step 15 report_handed_in parity: draft -> False, pending -> True, graded -> True, outdated -> True.
    _save_report("student", "# draft")
    draft_progress = teacher.get(f"/api/classroom/students/{sid}/progress").json()
    assert draft_progress["report"]["state"] == "draft"
    assert draft_progress["steps"][14]["complete"] is False
    assert draft_progress["summary"]["verified_completed_count"] == 3

    submitted = db.submit_report("student")
    assert submitted is not None
    pending_progress = teacher.get(f"/api/classroom/students/{sid}/progress").json()
    assert pending_progress["report"]["state"] == "pending"
    assert pending_progress["report"]["report_outdated"] is False
    assert pending_progress["steps"][14]["complete"] is True
    assert pending_progress["summary"]["verified_completed_count"] == 4

    db.grade_report(sid, 91, "条理清晰", "teacher", submitted["updated_at"])
    graded_progress = teacher.get(f"/api/classroom/students/{sid}/progress").json()
    assert graded_progress["report"]["state"] == "graded"
    assert graded_progress["report"]["score"] == 91
    assert graded_progress["report"]["feedback"] == "条理清晰"
    assert graded_progress["report"]["grader_name"] == "老师"
    assert graded_progress["steps"][14]["complete"] is True

    # Edit session after grading -> still handed in (step 15 complete), report_outdated=True.
    session["steps"]["15"]["data"]["limitations"] = "补充一段后续修改的研究局限"
    db.save_session("student", session)
    outdated_progress = teacher.get(f"/api/classroom/students/{sid}/progress").json()
    assert outdated_progress["steps"][14]["complete"] is True
    assert outdated_progress["report"]["report_outdated"] is True


def test_batch_enrollment_validation_atomicity_and_archive_rules(teaching_db):
    anon = _client(None)
    student_client = _client("student")
    teacher = _client("teacher")

    term1 = db.create_term("2026 秋", "teacher")
    term2 = db.create_term("2027 春", "teacher")
    cls1 = db.create_class_group(term1["id"], "一班", "teacher")
    cls2 = db.create_class_group(term1["id"], "二班", "teacher")
    cls_other = db.create_class_group(term2["id"], "春一班", "teacher")
    assert cls1 is not None and cls2 is not None and cls_other is not None

    s1 = db.find_account("student")
    teacher_acc = db.find_account("teacher")
    assert s1 is not None and teacher_acc is not None
    s2 = db.create_student("batch_s2", "学生二", "password-123456", "B02", "teacher")
    s3 = db.create_student("batch_s3", "学生三", "password-123456", "B03", "teacher")
    ids = [s1["id"], s2["id"], s3["id"]]

    # Auth checks & route not shadowed by /students/{account_id}.
    assert (
        anon.post(
            "/api/classroom/students/batch-enrollment",
            json={"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"]},
        ).status_code
        == 401
    )
    assert (
        student_client.post(
            "/api/classroom/students/batch-enrollment",
            json={"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"]},
        ).status_code
        == 403
    )

    # Pydantic validation (422): empty, duplicate, >200, bool, missing class_id, class_id=0, extra key.
    bad_payloads = [
        {"account_ids": [], "term_id": term1["id"], "class_id": cls1["id"]},
        {"account_ids": [s1["id"], s1["id"]], "term_id": term1["id"], "class_id": cls1["id"]},
        {"account_ids": list(range(1, 202)), "term_id": term1["id"], "class_id": cls1["id"]},
        {"account_ids": [True], "term_id": term1["id"], "class_id": cls1["id"]},
        {"account_ids": [0], "term_id": term1["id"], "class_id": cls1["id"]},
        {"account_ids": ids, "term_id": term1["id"]},  # missing class_id
        {"account_ids": ids, "term_id": term1["id"], "class_id": 0},
        {"account_ids": ids, "term_id": True, "class_id": cls1["id"]},
        {"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"], "extra": 1},
    ]
    for bad in bad_payloads:
        assert teacher.post("/api/classroom/students/batch-enrollment", json=bad).status_code == 422

    # Missing term -> 404; mismatched class/term -> 400.
    assert (
        teacher.post(
            "/api/classroom/students/batch-enrollment",
            json={"account_ids": ids, "term_id": 999_999, "class_id": cls1["id"]},
        ).status_code
        == 404
    )
    assert (
        teacher.post(
            "/api/classroom/students/batch-enrollment",
            json={"account_ids": ids, "term_id": term1["id"], "class_id": cls_other["id"]},
        ).status_code
        == 400
    )

    # Atomic rollback if any ID is nonexistent or a teacher account: zero partial writes.
    for bad_ids in ([s1["id"], 999_999], [s1["id"], teacher_acc["id"]]):
        res = teacher.post(
            "/api/classroom/students/batch-enrollment",
            json={"account_ids": bad_ids, "term_id": term1["id"], "class_id": cls1["id"]},
        )
        assert res.status_code == 404
    assert all(not row["enrollments"] for row in db.list_students("teacher"))

    # Assign 3 students -> updated=3, unchanged=0; repeat -> updated=0, unchanged=3.
    first = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"]},
    )
    assert first.status_code == 200
    assert first.json() == {
        "term_id": term1["id"],
        "class_id": cls1["id"],
        "requested": 3,
        "updated": 3,
        "unchanged": 0,
    }

    repeat = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"]},
    )
    assert repeat.status_code == 200
    assert repeat.json() == {
        "term_id": term1["id"],
        "class_id": cls1["id"],
        "requested": 3,
        "updated": 0,
        "unchanged": 3,
    }

    # Also enroll s1 in term2 to confirm clearing term1 keeps term2 intact.
    db.set_student_enrollment(s1["id"], term2["id"], cls_other["id"], "teacher")

    # Move s2 and s3 to cls2; then bulk-assign all 3 to cls2 -> 1 updated (s1), 2 unchanged.
    move_two = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": [s2["id"], s3["id"]], "term_id": term1["id"], "class_id": cls2["id"]},
    )
    assert move_two.status_code == 200 and move_two.json()["updated"] == 2

    move_all = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": ids, "term_id": term1["id"], "class_id": cls2["id"]},
    )
    assert move_all.status_code == 200
    assert move_all.json()["updated"] == 1 and move_all.json()["unchanged"] == 2

    # Archive cls1 -> assigning into archived class returns 409 and changes nothing.
    db.update_class_group(cls1["id"], {"is_active": False}, "teacher")
    archived_cls = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": ids, "term_id": term1["id"], "class_id": cls1["id"]},
    )
    assert archived_cls.status_code == 409

    # Archive term1 -> assigning into cls2 returns 409, but clearing (class_id=None) is allowed.
    db.update_term(term1["id"], {"is_active": False}, "teacher")
    archived_term = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": ids, "term_id": term1["id"], "class_id": cls2["id"]},
    )
    assert archived_term.status_code == 409

    cleared = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": [s1["id"], s2["id"]], "term_id": term1["id"], "class_id": None},
    )
    assert cleared.status_code == 200
    assert cleared.json() == {"term_id": term1["id"], "class_id": None, "requested": 2, "updated": 2, "unchanged": 0}

    # Re-clearing s1 alongside s3 -> 1 updated (s3), 1 unchanged (s1), and s1 keeps term2!
    cleared_again = teacher.post(
        "/api/classroom/students/batch-enrollment",
        json={"account_ids": [s1["id"], s3["id"]], "term_id": term1["id"], "class_id": None},
    )
    assert cleared_again.status_code == 200
    assert cleared_again.json() == {
        "term_id": term1["id"],
        "class_id": None,
        "requested": 2,
        "updated": 1,
        "unchanged": 1,
    }

    by_id = {row["id"]: row for row in db.list_students("teacher")}
    assert [e["term_id"] for e in by_id[s1["id"]]["enrollments"]] == [term2["id"]]
    assert by_id[s2["id"]]["enrollments"] == []
    assert by_id[s3["id"]]["enrollments"] == []


def test_batch_enrollment_concurrent_with_class_archive_stays_consistent(teaching_db):
    term = db.create_term("并发学期", "teacher")
    cls = db.create_class_group(term["id"], "并发班", "teacher")
    assert cls is not None
    s1 = db.find_account("student")
    assert s1 is not None
    s2 = db.create_student("conc_s2", "并发学生", "password-123456", "C02", "teacher")
    ids = [s1["id"], s2["id"]]

    def assign():
        try:
            return ("assigned", db.set_students_enrollment_batch(ids, term["id"], cls["id"], "teacher"))
        except management.ArchivedAcademicGroup:
            return ("rejected", None)

    def archive():
        return ("archived", db.update_class_group(cls["id"], {"is_active": False}, "teacher"))

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_assign = pool.submit(assign)
        f_archive = pool.submit(archive)
        outcome_assign, _ = f_assign.result()
        outcome_archive, _ = f_archive.result()

    assert outcome_archive == "archived"
    assert outcome_assign in ("assigned", "rejected")
    enrolled_counts = [len(row["enrollments"]) for row in db.list_students("teacher")]
    if outcome_assign == "assigned":
        assert enrolled_counts == [1, 1]
    else:
        assert enrolled_counts == [0, 0]
    assert config.DEMO_MODE is True


def test_single_student_enrollment_route_matches_batch_validation_and_archive_409(teaching_db):
    teacher = _client("teacher")
    term = db.create_term("单人分班学期", "teacher")
    cls_a = db.create_class_group(term["id"], "单人一班", "teacher")
    cls_b = db.create_class_group(term["id"], "单人二班", "teacher")
    assert cls_a is not None and cls_b is not None
    student = db.find_account("student")
    assert student is not None
    sid = student["id"]

    bad_payloads = [
        {"term_id": True, "class_id": cls_a["id"]},
        {"term_id": False, "class_id": cls_a["id"]},
        {"term_id": term["id"], "class_id": True},
        {"term_id": term["id"], "class_id": False},
        {"term_id": term["id"], "class_id": 0},
        {"term_id": term["id"], "class_id": -1},
        {"term_id": term["id"]},  # missing class_id
        {"term_id": term["id"], "class_id": cls_a["id"], "extra": 1},
    ]
    for bad in bad_payloads:
        assert teacher.post(f"/api/classroom/students/{sid}/enrollment", json=bad).status_code == 422, bad

    ok = teacher.post(
        f"/api/classroom/students/{sid}/enrollment", json={"term_id": term["id"], "class_id": cls_a["id"]}
    )
    assert ok.status_code == 200
    assert ok.json()["enrollments"][0]["class_id"] == cls_a["id"]

    # Archiving cls_b blocks moving into cls_b with 409, while keeping existing cls_a enrollment idempotent (200).
    db.update_class_group(cls_b["id"], {"is_active": False}, "teacher")
    archived_cls = teacher.post(
        f"/api/classroom/students/{sid}/enrollment", json={"term_id": term["id"], "class_id": cls_b["id"]}
    )
    assert archived_cls.status_code == 409

    db.update_term(term["id"], {"is_active": False}, "teacher")
    same_cls = teacher.post(
        f"/api/classroom/students/{sid}/enrollment", json={"term_id": term["id"], "class_id": cls_a["id"]}
    )
    assert same_cls.status_code == 200
    cleared = teacher.post(f"/api/classroom/students/{sid}/enrollment", json={"term_id": term["id"], "class_id": None})
    assert cleared.status_code == 200 and cleared.json()["enrollments"] == []
    archived_term = teacher.post(
        f"/api/classroom/students/{sid}/enrollment", json={"term_id": term["id"], "class_id": cls_a["id"]}
    )
    assert archived_term.status_code == 409


def test_management_locking_and_learning_status_outside_db_conn(teaching_db, monkeypatch):
    term = db.create_term("锁与连接池测试学期", "teacher")
    student = db.find_account("student")
    assert student is not None

    original_conn = db.conn
    in_conn = False
    executed_sql: list[str] = []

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

    monkeypatch.setattr(db, "conn", tracking_conn)
    cls = db.create_class_group(term["id"], "锁测试班", "teacher")
    assert cls is not None
    assert any("FROM academic_terms WHERE id=%s FOR SHARE" in q for q in executed_sql)

    executed_sql.clear()
    db.set_student_enrollment(student["id"], term["id"], cls["id"], "teacher")
    assert any("FROM academic_terms WHERE id=%s FOR SHARE" in q for q in executed_sql)
    assert any("FOR SHARE OF cg,t" in q for q in executed_sql)

    executed_sql.clear()
    s2 = db.create_student("lock_s2", "锁测试二", "password-123456", "L02", "teacher", cls["id"])
    assert any("FOR SHARE OF cg,t" in q for q in executed_sql)

    executed_sql.clear()
    db.set_students_enrollment_batch([s2["id"], student["id"]], term["id"], None, "teacher")
    prelock_idx = next(
        i for i, q in enumerate(executed_sql) if "FROM class_enrollments" in q and "ORDER BY account_id FOR UPDATE" in q
    )
    delete_idx = next(i for i, q in enumerate(executed_sql) if q.startswith("DELETE FROM class_enrollments"))
    assert prelock_idx < delete_idx

    # Verify _learning_status runs outside `with database.conn() as c:` in both list_students and export_students_csv.
    original_learning_status = management._learning_status
    in_conn_during_learning_status: list[bool] = []

    def check_outside_conn(*args, **kwargs):
        in_conn_during_learning_status.append(in_conn)
        return original_learning_status(*args, **kwargs)

    monkeypatch.setattr(management, "_learning_status", check_outside_conn)
    assert len(db.list_students("teacher")) == 2
    assert in_conn_during_learning_status == [False, False]

    in_conn_during_learning_status.clear()
    csv_bytes, _ = db.export_students_csv("teacher")
    assert csv_bytes.startswith(b"\xef\xbb\xbf")
    assert in_conn_during_learning_status == [False, False]

    # Concurrent batch assign + batch clear in opposite input orders must never deadlock.
    monkeypatch.setattr(db, "conn", original_conn)
    monkeypatch.setattr(management, "_learning_status", original_learning_status)
    ids = [student["id"], s2["id"]]

    def worker(index: int) -> None:
        for step in range(8):
            target_cls = cls["id"] if (index + step) % 2 == 0 else None
            batch_ids = ids if index % 2 == 0 else list(reversed(ids))
            db.set_students_enrollment_batch(batch_ids, term["id"], target_cls, "teacher")

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(worker, range(4)))
