"""Minimal teacher administration for students and verified learning status."""

from __future__ import annotations

import csv
import io
import re
import secrets
from datetime import datetime
from typing import Any, cast

import psycopg

from gvcsim import config, demo_accounts
from gvcsim.classroom import quiz_config, records
from gvcsim.name_keys import name_key, required_name_key, username_key


class _DatabaseProxy:
    def __getattr__(self, name: str) -> Any:
        from gvcsim.classroom import db

        return getattr(db, name)


database = _DatabaseProxy()
_ASCII_CASE_TABLE = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
_USERNAME_KEY_SQL = "translate(username,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')"
_STUDENT_NO_KEY_SQL = "translate(student_no,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')"
_STUDENT_COLS = "a.id,a.username,a.display_name,a.student_no,a.last_login_at,a.created_at"
_ENROLLMENTS_SQL = (
    "SELECT ce.term_id,t.name AS term_name,ce.class_id,cg.name AS class_name "
    "FROM class_enrollments ce JOIN academic_terms t ON t.id=ce.term_id "
    "JOIN class_groups cg ON cg.id=ce.class_id WHERE ce.account_id=%s "
    "ORDER BY t.created_at DESC,t.id DESC,cg.name"
)


def _teacher_exists(c: psycopg.Connection[dict[str, Any]], username: str) -> bool:
    return c.execute("SELECT 1 FROM accounts WHERE username=%s AND role='teacher'", (username,)).fetchone() is not None


def _student_enrollments(c: psycopg.Connection[dict[str, Any]], account_id: int) -> list[dict[str, Any]]:
    return c.execute(_ENROLLMENTS_SQL, (account_id,)).fetchall()


def list_academic_structure(teacher_username: str) -> list[dict[str, Any]]:
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            return []
        terms = c.execute(
            "SELECT t.id,t.name,t.is_active,t.created_at,count(DISTINCT ce.account_id) AS student_count "
            "FROM academic_terms t LEFT JOIN class_enrollments ce ON ce.term_id=t.id "
            "GROUP BY t.id ORDER BY t.created_at DESC,t.id DESC"
        ).fetchall()
        classes = c.execute(
            "SELECT cg.id,cg.term_id,cg.name,cg.is_active,cg.created_at,count(ce.account_id) AS student_count "
            "FROM class_groups cg LEFT JOIN class_enrollments ce ON ce.class_id=cg.id "
            "GROUP BY cg.id ORDER BY cg.name,cg.id"
        ).fetchall()
    by_term: dict[int, list[dict[str, Any]]] = {term["id"]: [] for term in terms}
    for row in classes:
        by_term[row["term_id"]].append(row)
    for term in terms:
        term["classes"] = by_term[term["id"]]
    return terms


def create_term(name: str, teacher_username: str) -> dict[str, Any]:
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            raise PermissionError("教师账号无效")
        return database._required(
            c.execute(
                "INSERT INTO academic_terms(name,name_key) VALUES (%s,%s) RETURNING id,name,is_active,created_at",
                (name, required_name_key(name)),
            ).fetchone(),
            "create term",
        )


def update_term(term_id: int, fields: dict[str, Any], teacher_username: str) -> dict[str, Any] | None:
    sets: list[str] = []
    params: list[Any] = []
    for key in ("name", "is_active"):
        if key in fields:
            sets.append(f"{key}=%s")
            params.append(fields[key])
    if "name" in fields:
        sets.append("name_key=%s")
        params.append(required_name_key(fields["name"]))
    if not sets:
        return None
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            return None
        return c.execute(
            f"UPDATE academic_terms SET {','.join(sets)} WHERE id=%s RETURNING id,name,is_active,created_at",
            (*params, term_id),
        ).fetchone()


def create_class_group(term_id: int, name: str, teacher_username: str) -> dict[str, Any] | None:
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            raise PermissionError("教师账号无效")
        term = c.execute("SELECT is_active FROM academic_terms WHERE id=%s FOR SHARE", (term_id,)).fetchone()
        if term is None:
            return None
        if not term["is_active"]:
            raise ValueError("已归档学期不能新建班级，请先恢复学期")
        return c.execute(
            "INSERT INTO class_groups(term_id,name,name_key) VALUES (%s,%s,%s) RETURNING id,term_id,name,is_active,created_at",
            (term_id, name, required_name_key(name)),
        ).fetchone()


def update_class_group(class_id: int, fields: dict[str, Any], teacher_username: str) -> dict[str, Any] | None:
    sets: list[str] = []
    params: list[Any] = []
    for key in ("name", "is_active"):
        if key in fields:
            sets.append(f"{key}=%s")
            params.append(fields[key])
    if "name" in fields:
        sets.append("name_key=%s")
        params.append(required_name_key(fields["name"]))
    if not sets:
        return None
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            return None
        return c.execute(
            f"UPDATE class_groups SET {','.join(sets)} WHERE id=%s RETURNING id,term_id,name,is_active,created_at",
            (*params, class_id),
        ).fetchone()


def set_student_enrollment(
    account_id: int,
    term_id: int,
    class_id: int | None,
    teacher_username: str,
) -> list[dict[str, Any]] | None:
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            return None
        student = c.execute("SELECT 1 FROM accounts WHERE id=%s AND role='student'", (account_id,)).fetchone()
        if student is None:
            return None
        term = c.execute("SELECT is_active FROM academic_terms WHERE id=%s FOR SHARE", (term_id,)).fetchone()
        if term is None:
            raise LookupError("学期不存在")
        if class_id is None:
            c.execute("DELETE FROM class_enrollments WHERE term_id=%s AND account_id=%s", (term_id, account_id))
        else:
            class_group = c.execute(
                "SELECT cg.is_active,t.is_active AS term_is_active "
                "FROM class_groups cg JOIN academic_terms t ON t.id=cg.term_id "
                "WHERE cg.id=%s AND cg.term_id=%s FOR SHARE OF cg,t",
                (class_id, term_id),
            ).fetchone()
            if class_group is None:
                raise ValueError("班级不属于所选学期")
            current = c.execute(
                "SELECT class_id FROM class_enrollments WHERE term_id=%s AND account_id=%s FOR UPDATE",
                (term_id, account_id),
            ).fetchone()
            if (not class_group["term_is_active"] or not class_group["is_active"]) and (
                current is None or current["class_id"] != class_id
            ):
                raise ArchivedAcademicGroup("这个学期或班级已归档，请先在“学期与班级”里恢复")
            c.execute(
                "INSERT INTO class_enrollments(term_id,class_id,account_id) VALUES (%s,%s,%s) "
                "ON CONFLICT (term_id,account_id) DO UPDATE SET class_id=EXCLUDED.class_id,created_at=now()",
                (term_id, class_id, account_id),
            )
        return _student_enrollments(c, account_id)


class StudentNumberTaken(ValueError):
    """A non-empty 学号 already belongs to another student (学号 identifies one student)."""


class ArchivedAcademicGroup(ValueError):
    """An archived semester or class cannot receive new student enrollments."""


def set_students_enrollment_batch(
    account_ids: list[int],
    term_id: int,
    class_id: int | None,
    teacher_username: str,
) -> dict[str, Any]:
    """Atomically assign or clear enrollments for 1–200 students in one term."""
    ordered_ids = sorted(set(account_ids))
    if not ordered_ids or len(ordered_ids) != len(account_ids):
        raise ValueError("学生名单无效或包含重复账号")
    if len(ordered_ids) > 200:
        raise ValueError("每次最多批量调整 200 名学生的分班")
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            raise PermissionError("教师账号无效")
        term = c.execute(
            "SELECT id,is_active FROM academic_terms WHERE id=%s FOR SHARE",
            (term_id,),
        ).fetchone()
        if term is None:
            raise LookupError("学期不存在")
        if class_id is not None:
            class_group = c.execute(
                "SELECT cg.is_active,t.is_active AS term_is_active "
                "FROM class_groups cg JOIN academic_terms t ON t.id=cg.term_id "
                "WHERE cg.id=%s AND cg.term_id=%s FOR SHARE OF cg,t",
                (class_id, term_id),
            ).fetchone()
            if class_group is None:
                raise ValueError("班级不属于所选学期")
            if not class_group["is_active"] or not class_group["term_is_active"]:
                raise ArchivedAcademicGroup("这个学期或班级已归档，请先在“学期与班级”里恢复")
        found = c.execute(
            "SELECT id FROM accounts WHERE id=ANY(%s) AND role='student' ORDER BY id FOR SHARE",
            (ordered_ids,),
        ).fetchall()
        if len(found) != len(ordered_ids):
            raise LookupError("部分学生账号不存在，本次没有修改任何分班")
        if class_id is None:
            c.execute(
                "SELECT account_id FROM class_enrollments WHERE term_id=%s AND account_id=ANY(%s)"
                " ORDER BY account_id FOR UPDATE",
                (term_id, ordered_ids),
            ).fetchall()
            changed = c.execute(
                "DELETE FROM class_enrollments WHERE term_id=%s AND account_id=ANY(%s) RETURNING account_id",
                (term_id, ordered_ids),
            ).fetchall()
        else:
            changed = c.execute(
                "INSERT INTO class_enrollments(term_id,class_id,account_id)"
                " SELECT %s,%s,unnest(%s::bigint[])"
                " ON CONFLICT (term_id,account_id) DO UPDATE"
                " SET class_id=EXCLUDED.class_id,created_at=now()"
                " WHERE class_enrollments.class_id IS DISTINCT FROM EXCLUDED.class_id"
                " RETURNING account_id",
                (term_id, class_id, ordered_ids),
            ).fetchall()
        updated = len(changed)
        return {
            "term_id": term_id,
            "class_id": class_id,
            "requested": len(ordered_ids),
            "updated": updated,
            "unchanged": len(ordered_ids) - updated,
        }


def _ensure_student_no_free(c: Any, student_no: str, exclude_id: int | None = None) -> None:
    key = student_no.strip().translate(_ASCII_CASE_TABLE)
    if not key:
        return
    owner = c.execute(
        "SELECT username,display_name FROM accounts"
        f" WHERE role='student' AND {_STUDENT_NO_KEY_SQL}=%s AND id IS DISTINCT FROM %s LIMIT 1",
        (key, exclude_id),
    ).fetchone()
    if owner is not None:
        raise StudentNumberTaken(f"学号 {student_no} 已被 {owner['display_name']}（{owner['username']}）使用")
    # Same rule as the batch import (学号 doubles as the login name there): a 学号 may not be another account's
    # username. A student's own username may equal its 学号.
    account = c.execute(
        f"SELECT username FROM accounts WHERE {_USERNAME_KEY_SQL}=%s AND id IS DISTINCT FROM %s LIMIT 1",
        (key, exclude_id),
    ).fetchone()
    if account is not None:
        raise StudentNumberTaken(f"学号 {student_no} 和已有账号 {account['username']} 的用户名重复，请换一个学号")


def _ensure_username_not_student_no(c: Any, username: str, exclude_id: int | None = None) -> None:
    owner = c.execute(
        "SELECT username,display_name FROM accounts"
        f" WHERE role='student' AND {_STUDENT_NO_KEY_SQL}=%s AND id IS DISTINCT FROM %s LIMIT 1",
        (username_key(username), exclude_id),
    ).fetchone()
    if owner is not None:
        raise StudentNumberTaken(
            f"用户名 {username} 已是 {owner['display_name']}（{owner['username']}）的学号，请换一个用户名"
        )


def create_student(
    username: str,
    display_name: str,
    password: str,
    student_no: str = "",
    teacher_username: str | None = None,
    class_id: int | None = None,
) -> dict[str, Any]:
    username = username_key(username)
    database._validate_managed_password(password)
    salt = secrets.token_hex(16)
    password_hash = database.hash_password(password, salt)
    with database.conn() as c:
        if teacher_username and not _teacher_exists(c, teacher_username):
            raise PermissionError("教师账号无效")
        database._lock_account_identities(c)
        _ensure_student_no_free(c, student_no)
        # Same rule as the batch import: a username must not be another student's 学号 either.
        _ensure_username_not_student_no(c, username)
        row = database._required(
            c.execute(
                "INSERT INTO accounts(username,display_name,role,student_no,pw_salt,pw_hash)"
                " VALUES (%s,%s,'student',%s,%s,%s)"
                " RETURNING id,username,display_name,student_no,last_login_at,created_at",
                (username, display_name, student_no, salt, password_hash),
            ).fetchone(),
            "create student",
        )
        if class_id is not None:
            class_group = c.execute(
                "SELECT cg.term_id,cg.is_active,t.is_active AS term_is_active "
                "FROM class_groups cg JOIN academic_terms t ON t.id=cg.term_id WHERE cg.id=%s FOR SHARE OF cg,t",
                (class_id,),
            ).fetchone()
            if class_group is None:
                raise ValueError("班级不存在")
            if not class_group["is_active"] or not class_group["term_is_active"]:
                raise ValueError("这个学期或班级已归档，请先在“学期与班级”里恢复")
            c.execute(
                "INSERT INTO class_enrollments(term_id,class_id,account_id) VALUES (%s,%s,%s)",
                (class_group["term_id"], class_id, row["id"]),
            )
        row["enrollments"] = _student_enrollments(c, row["id"])
        return row


def create_student_batch(
    students: list[dict[str, Any]], class_id: int, teacher_username: str, preview: bool
) -> dict[str, Any]:
    """Validate again at commit and create the entire roster in one transaction."""
    students = [{**student, "username": username_key(student["username"])} for student in students]
    if len({student["username"] for student in students}) != len(students):
        raise ValueError("用户名不能重复")
    # Password derivation is deliberately outside the identity lock, even for a full 200-row class.
    if not preview:
        for student in students:
            database._validate_managed_password(student["password"])
            student["pw_salt"] = secrets.token_hex(16)
            student["pw_hash"] = database.hash_password(student["password"], student["pw_salt"])
    with database.conn() as c:
        if not _teacher_exists(c, teacher_username):
            raise PermissionError("教师账号无效")
        database._lock_account_identities(c)
        group = c.execute(
            "SELECT cg.term_id,cg.is_active,t.is_active AS term_is_active "
            "FROM class_groups cg JOIN academic_terms t ON t.id=cg.term_id WHERE cg.id=%s FOR SHARE OF cg,t",
            (class_id,),
        ).fetchone()
        if group is None or not group["is_active"] or not group["term_is_active"]:
            raise ValueError("这个学期或班级已归档，请选择使用中的班级")
        # Each roster 学号 becomes both the username and the 学号, so it conflicts with an
        # existing username or with another student's 学号.
        names = [student["username"] for student in students]
        existing = c.execute(
            f"SELECT {_USERNAME_KEY_SQL} AS username,{_STUDENT_NO_KEY_SQL} AS student_no FROM accounts"
            f" WHERE {_USERNAME_KEY_SQL}=ANY(%s) OR (role='student' AND {_STUDENT_NO_KEY_SQL}=ANY(%s))",
            (names, names),
        ).fetchall()
        taken = {row["username"] for row in existing} | {row["student_no"] for row in existing}
        conflicts = [name for name in names if name in taken]
        if preview:
            return {"existing": conflicts, "created": 0}
        if conflicts:
            raise ValueError("部分学号已有账号，本次没有创建任何学生")
        for student in sorted(students, key=lambda row: row["username"]):
            row = database._required(
                c.execute(
                    "INSERT INTO accounts(username,display_name,role,student_no,pw_salt,pw_hash) "
                    "VALUES (%s,%s,'student',%s,%s,%s) RETURNING id",
                    (
                        student["username"],
                        student["display_name"],
                        student["username"],
                        student["pw_salt"],
                        student["pw_hash"],
                    ),
                ).fetchone(),
                "batch student",
            )
            c.execute(
                "INSERT INTO class_enrollments(term_id,class_id,account_id) VALUES (%s,%s,%s)",
                (group["term_id"], class_id, row["id"]),
            )
        return {"existing": [], "created": len(students)}


def update_student(
    account_id: int, fields: dict[str, Any], teacher_username: str | None = None
) -> dict[str, Any] | None:
    sets: list[str] = []
    params: list[Any] = []
    for key in ("display_name", "student_no"):
        if key in fields:
            sets.append(f"{key}=%s")
            params.append(fields[key])
    if fields.get("password"):
        database._validate_managed_password(fields["password"])
        salt = secrets.token_hex(16)
        sets.extend(("pw_salt=%s", "pw_hash=%s", "auth_version=auth_version+1"))
        params.extend((salt, database.hash_password(fields["password"], salt)))
    if not sets:
        return None
    with database.conn() as c:
        if teacher_username and not _teacher_exists(c, teacher_username):
            return None
        if "student_no" in fields:
            database._lock_account_identities(c)
        target = c.execute(
            "SELECT username FROM accounts WHERE id=%s AND role='student'",
            (account_id,),
        ).fetchone()
        if target is None:
            return None
        if "student_no" in fields:
            _ensure_student_no_free(c, fields["student_no"], account_id)
        if fields.get("password") and config.DEMO_MODE and demo_accounts.is_demo_student_username(target["username"]):
            raise demo_accounts.DemoSeedPasswordProtected("演示账号不能修改密码；要演示改密码，请新建一个学生账号")
        row = c.execute(
            f"UPDATE accounts SET {','.join(sets)} WHERE id=%s AND role='student'"
            " RETURNING id,username,display_name,student_no,last_login_at,created_at",
            (*params, account_id),
        ).fetchone()
        if row is not None:
            row["enrollments"] = _student_enrollments(c, account_id)
        return row


def _learning_status(
    session: dict[str, Any] | None,
    report: dict[str, Any] | None,
    quiz_bank: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from gvcsim import evidence

    if quiz_bank is None:
        quiz_bank = quiz_config.load_bank()
    session_payload = session["session"] if session else {"steps": {}}
    # Step 15 counts once the report is handed in, as in the student's own progress count (records.report_handed_in);
    # a record changed since then is said separately (report_outdated), the teacher still holding the submitted one.
    handed_in = records.report_handed_in(report)
    summary = evidence.completion_summary(session_payload, report_exists=handed_in, quiz_bank=quiz_bank)
    # Only the student's own actions count; grading also bumps reports.updated_at, and viewing a page saves default
    # records (step 1's largest cell on the first login) that are not the student's work.
    timestamps = [
        value
        for value in (
            session and records.has_student_work(session_payload) and session["updated_at"],
            report and report["generated_at"],
            report and report["submitted_at"],
        )
        if value
    ]
    return {
        "verified_completed_count": len(summary["completed"]),
        "verified_total_steps": summary["total"],
        "verified_completed_steps": summary["completed"],
        "completion_missing": [item["step"] for item in summary["steps"] if not item["complete"]],
        "last_valid_activity": max(timestamps) if timestamps else None,
        "report_state": report["state"] if report else None,
        "report_outdated": handed_in and not records.report_matches_session(session_payload, report),
        "score": report["score"] if report else None,
        "generated_at": report["generated_at"] if report else None,
        "submitted_at": report["submitted_at"] if report else None,
        "graded_at": report["graded_at"] if report else None,
    }


def _report_with_fingerprint(row: dict[str, Any], fingerprint_key: str = "report_inputs_fingerprint") -> dict[str, Any]:
    fp = row.pop(fingerprint_key, None)
    row["provenance"] = {"report_inputs_fingerprint": fp} if fp is not None else {}
    return row


def _learning_status_in_conn(c: psycopg.Connection[dict[str, Any]], account_id: int) -> dict[str, Any]:
    release_id = database.current_release_id()
    session = c.execute(
        "SELECT session,updated_at FROM experiment_sessions WHERE account_id=%s AND release_id=%s",
        (account_id, release_id),
    ).fetchone()
    report = c.execute(
        "SELECT state,score,provenance->>'report_inputs_fingerprint' AS report_inputs_fingerprint,"
        "generated_at,submitted_at,graded_at,updated_at FROM reports"
        " WHERE account_id=%s AND release_id=%s",
        (account_id, release_id),
    ).fetchone()
    if report is not None:
        _report_with_fingerprint(report)
    return _learning_status(session, report, quiz_config.load_bank(c))


def list_students(teacher_username: str | None = None) -> list[dict[str, Any]]:
    release_id = database.current_release_id()
    with database.conn() as c:
        c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        if teacher_username and not _teacher_exists(c, teacher_username):
            return []
        quiz_bank = quiz_config.load_bank(c)
        rows = c.execute(
            f"SELECT {_STUDENT_COLS},s.session AS learning_session,s.updated_at AS session_updated_at,"
            "r.state AS learning_report_state,r.score AS report_score,r.generated_at AS report_generated_at,"
            "r.submitted_at AS report_submitted_at,r.graded_at AS report_graded_at,"
            "r.updated_at AS report_updated_at,"
            "r.provenance->>'report_inputs_fingerprint' AS report_inputs_fingerprint,"
            "COALESCE((SELECT jsonb_agg(jsonb_build_object('term_id',ce.term_id,'term_name',t.name,"
            "'class_id',ce.class_id,'class_name',cg.name) ORDER BY t.created_at DESC,t.id DESC) "
            "FROM class_enrollments ce JOIN academic_terms t ON t.id=ce.term_id "
            "JOIN class_groups cg ON cg.id=ce.class_id WHERE ce.account_id=a.id),'[]'::jsonb) AS enrollments "
            "FROM accounts a"
            " LEFT JOIN experiment_sessions s ON s.account_id=a.id AND s.release_id=%s"
            " LEFT JOIN reports r ON r.account_id=a.id AND r.release_id=%s"
            " WHERE a.role='student' ORDER BY a.student_no,a.username",
            (release_id, release_id),
        ).fetchall()
    for row in rows:
        row["demo_seed"] = config.DEMO_MODE and demo_accounts.is_demo_student_username(row["username"])
        session_payload = row.pop("learning_session")
        session_updated_at = row.pop("session_updated_at")
        report_state = row.pop("learning_report_state")
        report_fp = row.pop("report_inputs_fingerprint")
        report = {
            "state": report_state,
            "score": row.pop("report_score"),
            "provenance": {"report_inputs_fingerprint": report_fp} if report_fp is not None else {},
            "generated_at": row.pop("report_generated_at"),
            "submitted_at": row.pop("report_submitted_at"),
            "graded_at": row.pop("report_graded_at"),
            "updated_at": row.pop("report_updated_at"),
        }
        session = {"session": session_payload, "updated_at": session_updated_at}
        row.update(
            _learning_status(
                session if session_payload is not None else None, report if report_state else None, quiz_bank
            )
        )
    return rows


STUDENT_STATUS_FILTERS = frozenset({"all", "not_started", "in_progress", "draft", "pending", "graded", "outdated"})
_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "＝", "＋", "－", "＠")
_CSV_LEADING_STRIP = re.compile(r"^[\s\u200b\u200c\u200d\ufeff]+")
_UNSAFE_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\u0000-\u001f]+')
_REPORT_STATE_LABELS = {
    "graded": "已评阅",
    "pending": "待评阅",
    "draft": "草稿（未提交）",
    None: "未生成",
}
_VIZ_SOURCE_LABELS = {
    "explicit-indicator-trend": "历年变化",
    "explicit-indicator-comparison": "国家对比",
    "explicit-indicator-composition": "构成比较",
    "explicit-network-trend": "行业历年变化",
    "explicit-network-ranking": "行业排名",
}
_EXPORT_HEADERS = (
    "学号",
    "姓名",
    "用户名",
    "学期与班级",
    "已完成步骤数(共15步)",
    "已完成步骤明细",
    "未完成步骤",
    "报告状态",
    "记录更新未重交",
    "分数",
    "教师评语",
    "评阅人",
    "提交时间",
    "评阅时间",
    "最近操作时间",
    "最近登录时间",
)


def neutralize_csv_text(value: Any) -> str:
    """Neutralize spreadsheet formula prefixes (ASCII and fullwidth) on user/text CSV cells."""
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    if text[0] in ("\t", "\r", "\n"):
        return "'" + text
    stripped = _CSV_LEADING_STRIP.sub("", text)
    if stripped and stripped[0] in _CSV_FORMULA_PREFIXES:
        return "'" + text
    return text


def matches_student_filters(
    student: dict[str, Any],
    *,
    term_id: int | None = None,
    class_id: int | None = None,
    q: str = "",
    status: str = "all",
    step_missing: int | None = None,
) -> bool:
    """Apply the exact same academic, search, progress-status, and missing-step filters as the Students UI."""
    if term_id is not None:
        enrollments = student.get("enrollments") or []
        in_term = next((item for item in enrollments if item.get("term_id") == term_id), None)
        if class_id is None:
            if in_term is None:
                return False
        elif class_id == -1:
            if in_term is not None:
                return False
        elif in_term is None or in_term.get("class_id") != class_id:
            return False

    needle = name_key(q).replace(" ", "")
    if needle and not any(
        needle in name_key(str(student.get(field) or "")).replace(" ", "")
        for field in ("display_name", "username", "student_no")
    ):
        return False

    state = student.get("report_state")
    completed_count = int(student.get("verified_completed_count") or 0)
    last_activity = student.get("last_valid_activity")
    if status == "graded" and state != "graded":
        return False
    if status == "pending" and state != "pending":
        return False
    if status == "draft" and state != "draft":
        return False
    if status == "in_progress":
        started = state not in ("pending", "graded") and (
            completed_count > 0 or state == "draft" or last_activity is not None
        )
        if not started:
            return False
    if status == "not_started":
        not_started = state not in ("pending", "graded", "draft") and completed_count == 0 and last_activity is None
        if not not_started:
            return False
    if status == "outdated" and not (student.get("report_outdated") and state in ("pending", "graded")):
        return False

    if step_missing is not None:
        missing = student.get("completion_missing") or []
        if step_missing not in missing:
            return False
    return True


def _format_csv_time(value: Any) -> str:
    if not isinstance(value, datetime):
        return ""
    return value.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def _safe_filename_part(value: str) -> str:
    cleaned = _UNSAFE_FILENAME_CHARS.sub("_", value).strip()
    return cleaned or "未命名"


def _format_enrollment_for_export(item: dict[str, Any]) -> str:
    term_name = str(item.get("term_name") or "")
    class_name = str(item.get("class_name") or "")
    archived = item.get("term_is_active") is False or item.get("class_is_active") is False
    return f"{term_name} · {class_name}{'（已归档）' if archived else ''}"


def export_students_csv(
    teacher_username: str,
    *,
    term_id: int | None = None,
    class_id: int | None = None,
    q: str = "",
    status: str = "all",
    step_missing: int | None = None,
) -> tuple[bytes, str]:
    """Build a UTF-8 BOM CSV snapshot of filtered student progress, scores, and feedback."""
    if status not in STUDENT_STATUS_FILTERS:
        raise ValueError("学生状态筛选参数无效")
    if class_id is not None and (term_id is None or class_id == 0 or class_id < -1):
        raise ValueError("班级筛选必须指定学期，班级须为正整数或 -1（未分班）")
    if step_missing is not None and not 1 <= step_missing <= 15:
        raise ValueError("步骤编号须在 1–15 之间")

    release_id = database.current_release_id()
    today = datetime.now().strftime("%Y%m%d")
    scope_parts: list[str] = []
    rows: list[dict[str, Any]] = []
    quiz_bank: dict[str, Any] | None = None
    with database.conn() as c:
        c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        if _teacher_exists(c, teacher_username):
            if term_id is not None:
                term_row = c.execute("SELECT name FROM academic_terms WHERE id=%s", (term_id,)).fetchone()
                if term_row:
                    scope_parts.append(_safe_filename_part(str(term_row["name"])))
                if class_id == -1:
                    scope_parts.append("未分班")
                elif class_id is not None:
                    class_row = c.execute(
                        "SELECT name FROM class_groups WHERE id=%s AND term_id=%s",
                        (class_id, term_id),
                    ).fetchone()
                    if class_row:
                        scope_parts.append(_safe_filename_part(str(class_row["name"])))
            quiz_bank = quiz_config.load_bank(c)
            rows = c.execute(
                f"SELECT {_STUDENT_COLS},s.session AS learning_session,s.updated_at AS session_updated_at,"
                "r.state AS learning_report_state,r.score AS report_score,r.feedback AS report_feedback,"
                "r.graded_by AS report_graded_by,g.display_name AS grader_display_name,"
                "r.generated_at AS report_generated_at,r.submitted_at AS report_submitted_at,"
                "r.graded_at AS report_graded_at,r.updated_at AS report_updated_at,"
                "r.provenance->>'report_inputs_fingerprint' AS report_inputs_fingerprint,"
                "COALESCE((SELECT jsonb_agg(jsonb_build_object('term_id',ce.term_id,'term_name',t.name,"
                "'term_is_active',t.is_active,'class_id',ce.class_id,'class_name',cg.name,"
                "'class_is_active',cg.is_active) ORDER BY t.created_at DESC,t.id DESC) "
                "FROM class_enrollments ce JOIN academic_terms t ON t.id=ce.term_id "
                "JOIN class_groups cg ON cg.id=ce.class_id WHERE ce.account_id=a.id),'[]'::jsonb) AS enrollments "
                "FROM accounts a"
                " LEFT JOIN experiment_sessions s ON s.account_id=a.id AND s.release_id=%s"
                " LEFT JOIN reports r ON r.account_id=a.id AND r.release_id=%s"
                " LEFT JOIN accounts g ON g.username=r.graded_by"
                " WHERE a.role='student' ORDER BY a.student_no,a.username",
                (release_id, release_id),
            ).fetchall()

    filtered_rows: list[dict[str, Any]] = []
    if quiz_bank is not None:
        for row in rows:
            session_payload = row.pop("learning_session")
            session_updated_at = row.pop("session_updated_at")
            report_state = row.pop("learning_report_state")
            report_fp = row.pop("report_inputs_fingerprint")
            report_feedback = row.pop("report_feedback") or ""
            report_graded_by = row.pop("report_graded_by")
            grader_display_name = row.pop("grader_display_name")
            report = {
                "state": report_state,
                "score": row.pop("report_score"),
                "provenance": {"report_inputs_fingerprint": report_fp} if report_fp is not None else {},
                "generated_at": row.pop("report_generated_at"),
                "submitted_at": row.pop("report_submitted_at"),
                "graded_at": row.pop("report_graded_at"),
                "updated_at": row.pop("report_updated_at"),
            }
            session = {"session": session_payload, "updated_at": session_updated_at}
            row.update(
                _learning_status(
                    session if session_payload is not None else None,
                    report if report_state else None,
                    quiz_bank,
                )
            )
            row["feedback"] = report_feedback if report_state in ("pending", "graded") else ""
            row["grader_label"] = (grader_display_name or report_graded_by or "") if report_state == "graded" else ""
            if matches_student_filters(
                row,
                term_id=term_id,
                class_id=class_id,
                q=q,
                status=status,
                step_missing=step_missing,
            ):
                filtered_rows.append(row)

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(_EXPORT_HEADERS)
    for row in filtered_rows:
        enrollments = row.get("enrollments") or []
        enrollment_text = "；".join(_format_enrollment_for_export(item) for item in enrollments) or "未分班"
        completed_steps = [str(step) for step in row.get("verified_completed_steps") or []]
        missing_steps = [str(step) for step in row.get("completion_missing") or []]
        state = row.get("report_state")
        score = row.get("score")
        writer.writerow(
            [
                neutralize_csv_text(row.get("student_no") or ""),
                neutralize_csv_text(row.get("display_name") or ""),
                neutralize_csv_text(row.get("username") or ""),
                neutralize_csv_text(enrollment_text),
                str(int(row.get("verified_completed_count") or 0)),
                "、".join(completed_steps),
                "、".join(missing_steps),
                _REPORT_STATE_LABELS.get(state, "未生成"),
                "是" if row.get("report_outdated") else "否",
                "" if score is None else str(int(score)),
                neutralize_csv_text(row.get("feedback") or ""),
                neutralize_csv_text(row.get("grader_label") or ""),
                _format_csv_time(row.get("submitted_at")),
                _format_csv_time(row.get("graded_at")),
                _format_csv_time(row.get("last_valid_activity")),
                _format_csv_time(row.get("last_login_at")),
            ]
        )
    scope_label = "-".join(scope_parts) if scope_parts else "全部学生"
    utf8_filename = f"学生进度与成绩-{scope_label}-{today}.csv"
    return ("\ufeff" + buf.getvalue()).encode("utf-8"), utf8_filename


def _valid_country_codes(raw: Any) -> list[str]:
    from gvcsim.report_labels import COUNTRY_NAMES

    if not isinstance(raw, list):
        return []
    seen: list[str] = []
    for item in raw:
        if isinstance(item, str):
            code = item.strip()
            if code in COUNTRY_NAMES and code != "ROW" and code not in seen:
                seen.append(code)
    return seen


def _step_year_span(years: list[int]) -> str:
    unique = sorted(set(years))
    if not unique:
        return ""
    if len(unique) == 1:
        return f"{unique[0]} 年"
    return f"{unique[0]}–{unique[-1]} 年"


def _canonical_step_summary(
    step: int,
    session_payload: dict[str, Any],
    *,
    material_ready: bool,
    saved_runs_by_step: dict[int, dict[str, Any]],
    reported_by_step: dict[int, dict[str, Any]],
    reflection_ready_count: int,
    report_state: str | None,
) -> tuple[str | None, list[str], dict[str, Any] | None]:
    from gvcsim import report_common, report_gate, report_labels
    from gvcsim.regression.spec import ModelSpec
    from gvcsim.regression.teaching import baseline as teaching_baseline

    data = report_gate._step_data(session_payload, step)
    countries = _valid_country_codes(data.get("compared"))
    custom_model: dict[str, Any] | None = None

    if step == 1:
        obs = data.get("observation")
        if isinstance(obs, dict):
            extracted: list[str] = []
            for key in ("row", "column"):
                token = str(obs.get(key) or "")
                prefix = token.partition("_")[0]
                if prefix in report_labels.COUNTRY_NAMES and prefix != "ROW" and prefix not in extracted:
                    extracted.append(prefix)
            countries = extracted
            if material_ready:
                table_name = report_labels.DB_TABLE_NAMES.get(str(obs.get("table")), str(obs.get("table") or ""))
                return (
                    f"{obs.get('year')} 年 · {table_name} · {report_common._observation_reading(obs)}",
                    countries,
                    None,
                )
        return None, countries, None

    if step in (2, 3, 4, 5):
        if material_ready:
            obs_list = data.get("observations")
            if isinstance(obs_list, list) and obs_list and isinstance(obs_list[0], dict):
                first = obs_list[0]
                metric = str(first.get("metric") or "")
                metric_label = report_common._STUDENT_METRIC_LABELS.get(metric, metric)
                country_code = str(first.get("country") or "")
                return (
                    f"{first.get('year')} 年 · {report_labels.country_label(country_code)} · {metric_label}",
                    countries,
                    None,
                )
        return None, countries, None

    if step in (6, 7, 8, 9):
        if material_ready:
            raw_obs = (
                report_gate._valid_indicator_observations(data)
                if step in (6, 7, 8)
                else [item for item in report_common._list_values(data.get("observations")) if isinstance(item, dict)]
            )
            if raw_obs:
                source = str(raw_obs[0].get("source") or "")
                view_label = _VIZ_SOURCE_LABELS.get(source, "已保存图表")
                metrics = list(dict.fromkeys(str(item.get("metric") or "") for item in raw_obs if item.get("metric")))
                metric_labels = [report_common._STUDENT_METRIC_LABELS.get(m, m) for m in metrics[:2]]
                metric_text = "、".join(metric_labels) + (" 等" if len(metrics) > 2 else "")
                years = [int(item["year"]) for item in raw_obs if isinstance(item.get("year"), int)]
                industries = list(dict.fromkeys(str(item.get("industry")) for item in raw_obs if item.get("industry")))
                scope = (
                    "国家整体"
                    if not industries
                    else report_labels.sector_label(industries[0])
                    if len(industries) == 1
                    else f"{len(industries)} 个行业"
                )
                parts = [view_label, metric_text, scope, _step_year_span(years), f"{len(raw_obs)} 条读数"]
                return " · ".join(part for part in parts if part), countries, None
        return None, countries, None

    if step == 10:
        teaching_country = data.get("teaching_country")
        if (
            isinstance(teaching_country, str)
            and teaching_country in report_labels.COUNTRY_NAMES
            and teaching_country != "ROW"
            and teaching_country not in countries
        ):
            countries = [teaching_country, *countries]
        if material_ready and isinstance(teaching_country, str):
            year = data.get("teaching_year")
            industry = data.get("teaching_industry")
            parts = [f"{year} 年", report_labels.country_label(teaching_country)]
            if isinstance(industry, str) and industry:
                parts.append(report_labels.sector_label(industry))
            others = [code for code in countries if code != teaching_country]
            if others:
                parts.append(f"对照：{'、'.join(report_labels.country_label(code) for code in others[:2])}")
            return " · ".join(parts), countries, None
        return None, countries, None

    if step in (11, 12, 13, 14):
        if step in reported_by_step:
            reported = reported_by_step[step]
            spec_obj = ModelSpec.from_dict(reported["spec"])
            base_info = teaching_baseline(reported["outcome"], reported["baseline"])
            custom_model = {
                "name": str(reported["name"]),
                "baseline": str(reported["baseline"]),
                "baseline_label": report_common.y_display(base_info.label),
                "specification": spec_obj.summary(),
            }
        run = saved_runs_by_step.get(step)
        if run is not None:
            depvar_label = report_common._y_label(run["outcome"], run["design"])
            status_code = report_common._effective_status(run["result"])
            status_label = report_common._STATUS_LABELS.get(status_code, status_code)
            return f"默认模型已计算 · Y：{depvar_label}（{status_label}）", [], custom_model
        return None, [], custom_model

    # Step 15: report submission + 3 reflection answers.
    state_label = _REPORT_STATE_LABELS.get(report_state, "未生成")
    return f"三项分析达标 {reflection_ready_count}/3 · 报告：{state_label}", [], None


def get_student_progress(account_id: int, teacher_username: str) -> dict[str, Any] | None:
    """Return a single student's authoritative 15-step quiz + material breakdown in one read-only snapshot."""
    from gvcsim import (
        evidence,
        report_common,
        report_gate,
        report_labels,
        report_observed,
        report_saved_run,
        report_workbench,
    )
    from gvcsim.steps import STAGE_NAMES, STEPS

    release_id = database.current_release_id()
    with database.conn() as c:
        c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        if not _teacher_exists(c, teacher_username):
            return None
        account = c.execute(
            f"SELECT {_STUDENT_COLS} FROM accounts a WHERE a.id=%s AND a.role='student'",
            (account_id,),
        ).fetchone()
        if account is None:
            return None
        enrollments = _student_enrollments(c, account_id)
        session_row = c.execute(
            "SELECT session,updated_at FROM experiment_sessions WHERE account_id=%s AND release_id=%s",
            (account_id, release_id),
        ).fetchone()
        report_row = c.execute(
            "SELECT r.state,r.score,r.feedback,r.graded_by,g.display_name AS grader_name,"
            "r.provenance->>'report_inputs_fingerprint' AS report_inputs_fingerprint,"
            "r.generated_at,r.submitted_at,r.graded_at,r.updated_at "
            "FROM reports r LEFT JOIN accounts g ON g.username=r.graded_by "
            "WHERE r.account_id=%s AND r.release_id=%s",
            (account_id, release_id),
        ).fetchone()
        quiz_bank = quiz_config.load_bank(c)

    session_payload: dict[str, Any] = session_row["session"] if session_row is not None else {"steps": {}}
    report_for_status = _report_with_fingerprint(dict(report_row)) if report_row is not None else None
    handed_in = records.report_handed_in(report_for_status)
    learning = _learning_status(session_row, report_for_status, quiz_bank)

    step_evals = {
        item.step: item for item in evidence.evaluate(session_payload, report_exists=handed_in, quiz_bank=quiz_bank)
    }
    material_blocks = {
        int(item["step"]): list(item["missing"]) for item in report_gate.check_material_gate(session_payload)
    }
    reported_by_step = {int(item["step"]): item for item in report_workbench.reported_models(session_payload)}
    saved_runs_by_step = {int(item["step"]): item for item in report_saved_run._saved_runs(session_payload)}

    reflection_data = report_gate._step_data(session_payload, 15)
    reflection_items: list[dict[str, Any]] = []
    for key, label in (
        ("research_question", "研究问题"),
        ("evidence_interpretation", "结果解释"),
        ("limitations", "研究局限与后续方向"),
    ):
        raw_value = reflection_data.get(key)
        text = raw_value if isinstance(raw_value, str) else ""
        visible_len = report_gate.reflection_length(text) if text else 0
        minimum = report_common._REFLECTION_MIN_LENGTHS[key]
        ready = bool(text) and visible_len >= minimum and len(text) <= report_common.REFLECTION_TEXT_LIMIT
        preview = report_observed._reflection_text(text).strip()[:200] if text else ""
        reflection_items.append(
            {
                "key": key,
                "label": label,
                "length": visible_len,
                "min_length": minimum,
                "max_length": report_common.REFLECTION_TEXT_LIMIT,
                "ready": ready,
                "preview": preview,
            }
        )
    reflection_ready_count = sum(1 for item in reflection_items if item["ready"])
    report_state = report_row["state"] if report_row is not None else None

    steps_out: list[dict[str, Any]] = []
    quiz_passed_count = 0
    material_ready_count = 0
    for step_meta in STEPS:
        step_num = cast(int, step_meta["n"])
        stage_num = cast(int, step_meta["stage"])
        eval_item = step_evals[step_num]
        mat_missing = material_blocks.get(step_num, [])
        mat_ready = len(mat_missing) == 0
        is_report_step = step_num == 15
        quiz_passed: bool | None = None if is_report_step else eval_item.complete
        quiz_missing = [] if is_report_step else list(eval_item.missing)
        if quiz_passed is True:
            quiz_passed_count += 1
        if not is_report_step and mat_ready:
            material_ready_count += 1
        summary_text, countries, custom_model = _canonical_step_summary(
            step_num,
            session_payload,
            material_ready=mat_ready,
            saved_runs_by_step=saved_runs_by_step,
            reported_by_step=reported_by_step,
            reflection_ready_count=reflection_ready_count,
            report_state=report_state,
        )
        steps_out.append(
            {
                "step": step_num,
                "stage": stage_num,
                "stage_name": STAGE_NAMES.get(stage_num, ""),
                "title": str(step_meta["title"]),
                "complete": eval_item.complete,
                "quiz_passed": quiz_passed,
                "quiz_missing": quiz_missing,
                "material_ready": mat_ready,
                "material_missing": mat_missing,
                "material_summary": summary_text,
                "countries": countries,
                "country_labels": [report_labels.country_label(code) for code in countries],
                "custom_model": custom_model,
            }
        )

    return {
        "student": {
            "id": account["id"],
            "username": account["username"],
            "display_name": account["display_name"],
            "student_no": account["student_no"],
            "demo_seed": config.DEMO_MODE and demo_accounts.is_demo_student_username(account["username"]),
            "last_login_at": account["last_login_at"],
            "created_at": account["created_at"],
            "last_valid_activity": learning["last_valid_activity"],
            "enrollments": enrollments,
        },
        "quiz_revision": quiz_bank["revision"],
        "summary": {
            "verified_completed_count": learning["verified_completed_count"],
            "verified_total_steps": learning["verified_total_steps"],
            "quiz_passed_count": quiz_passed_count,
            "quiz_total_steps": 14,
            "material_ready_count": material_ready_count,
            "material_total_steps": 14,
            "analysis_ready_count": reflection_ready_count,
            "analysis_total_fields": 3,
            "report_ready": quiz_passed_count == 14 and len(material_blocks) == 0,
        },
        "report": {
            "state": report_state,
            "report_outdated": learning["report_outdated"],
            "score": report_row["score"] if report_row is not None else None,
            "feedback": (report_row["feedback"] or "")
            if report_row is not None and report_state in ("pending", "graded")
            else "",
            "graded_by": report_row["graded_by"] if report_row is not None and report_state == "graded" else None,
            "grader_name": report_row["grader_name"] if report_row is not None and report_state == "graded" else None,
            "generated_at": report_row["generated_at"] if report_row is not None else None,
            "submitted_at": report_row["submitted_at"] if report_row is not None else None,
            "graded_at": report_row["graded_at"] if report_row is not None else None,
        },
        "reflection": reflection_items,
        "steps": steps_out,
    }
