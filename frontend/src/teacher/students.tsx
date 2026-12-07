import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { LabeledControl, ScrollableRegion } from "../a11y";
import { api, ApiError } from "../api";
import { useAsync } from "../labs/shared";
import type { AcademicSemester, StudentRow, StudentStatusFilter } from "../types";
import { userFacingRequestError } from "../user-facing-error";
import { AcademicFilters, activeFirst, matchesAcademicFilter, enrollmentLabel, UNASSIGNED_CLASS } from "./academic-filter";
import { triggerBlobDownload } from "./export";
import { batchClassOptions, StudentBatchModal } from "./student-batch";
import { StudentProgressModal } from "./student-progress-modal";
import { normalizeLabel, searchKey, stripInvisibleEdges } from "./text";
import { showToast } from "../toast";
import { EmptyState, LoadFailure, Modal, SearchInput, StatusPill, Toolbar, useFieldErrorFocus, useModalErrorFocus, useRefetchOnVisible } from "./ui";

const fmtTime = (value: string | null | undefined) => value ? value.slice(0, 16).replace("T", " ") : "—";
/** A time cell: date and time, or only the date in narrow windows (teacher.css), so the columns after it stay in view. */
function TimeCell({ value }: { value: string | null | undefined }) {
  if (!value) return <>—</>;
  return <><span className="time-full">{fmtTime(value)}</span><span className="time-date" title={fmtTime(value)}>{value.slice(0, 10)}</span></>;
}
// No maxLength on password fields: a pasted longer password would be cut silently (it is masked) and the
// handed-out password would not work. studentFieldError says so instead.
export const PASSWORD_MAX_LENGTH = 256;
export const PASSWORD_INPUT_PROPS = { type: "password", autoComplete: "new-password" } as const;
export const VALID_ACTIVITY_HINT = "最近一次保存实验记录、生成或提交报告的时间（仅登录或浏览不计）";
export const DEMO_PASSWORD_HINT = "演示账号不能修改密码。要演示改密码，请新建一个学生账号。";
/** A login name that may wrap after its separators ("report-/snapshot-/709020de"), never inside a word. */
export function breakableUsername(username: string): ReactNode[] {
  const parts = username.match(/[^-_.]+[-_.]*|[-_.]+/g) ?? [username];
  return parts.flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]));
}

export const RESET_PASSWORD_NOTE = "保存后该学生要用新密码重新登录，请把新密码告诉学生本人。";
export const FIRST_STEP_HINT = "还没有学期和班级：先到“学期与班级”新建学期和班级，再把学生分进班级。";
export const STARTED_HINT = "保存过实验记录、生成过报告草稿或完成过步骤、但还没提交报告的学生；完成进度是 0/15 也算已开始";
export const NOT_STARTED_HINT = "还没有保存过实验记录，也没有生成报告的学生（只登录或浏览不算开始）";

export async function settleModalSubmission(
  operation: () => Promise<void>,
  onClose: () => void,
  setError: (value: string | null) => void,
  setSaving: (value: boolean) => void,
) {
  setSaving(true);
  setError(null);
  try {
    await operation();
    onClose();
    return true;
  } catch (cause) {
    setError(userFacingRequestError(cause, "保存失败"));
    return false;
  } finally {
    setSaving(false);
  }
}

export const STUDENT_NAME_MAX_LENGTH = 60;
export const STUDENT_NO_MAX_LENGTH = 40;

export function studentFieldError(
  value: string,
  { label, password = false, required = true, maxLength }: { label: string; password?: boolean; required?: boolean; maxLength?: number },
) {
  // The API counts Unicode code points, not JavaScript's UTF-16 code units.
  const passwordLength = password ? [...value].length : 0;
  if (password && passwordLength < 12) return "密码至少 12 个字符";
  if (password && passwordLength > PASSWORD_MAX_LENGTH) return `密码不能超过 ${PASSWORD_MAX_LENGTH} 个字符`;
  if (password && !value.trim()) return "密码不能全是空格";
  // Names and 学号 are checked in the form the server stores them (zero-width characters, full-width
  // letters and repeated spaces normalized), so a name of only invisible characters is blank here too.
  const normalized = password ? value : normalizeLabel(value);
  if (!password && required && !normalized) return `${label}不能为空`;
  if (!password && maxLength != null && [...normalized].length > maxLength) return `${label}不能超过 ${maxLength} 个字符`;
  return null;
}

type NewStudent = { username: string; display_name: string; password: string; student_no: string; class_id?: number };
type NewStudentField = "username" | "display_name" | "student_no" | "password";

/** The create form's first problem and the field it is about, checked as the server will (usernames and 学号 are compared exactly, so trimmed). */
export function newStudentProblem(student: NewStudent): { field: NewStudentField; message: string } | null {
  if (!/^[a-zA-Z0-9_.-]{2,40}$/.test(stripInvisibleEdges(student.username))) {
    return { field: "username", message: "用户名须为 2–40 位字母、数字、下划线、点或连字符" };
  }
  const checks: [NewStudentField, string | null][] = [
    ["display_name", studentFieldError(student.display_name, { label: "姓名", maxLength: STUDENT_NAME_MAX_LENGTH })],
    ["student_no", studentFieldError(student.student_no, { label: "学号", required: false, maxLength: STUDENT_NO_MAX_LENGTH })],
    ["password", studentFieldError(student.password, { label: "初始密码", password: true })],
  ];
  const problem = checks.find(([, message]) => message != null);
  return problem ? { field: problem[0], message: problem[1]! } : null;
}

/**
 * The create form's field a server refusal is about, from its message (gvcsim/classroom/routes.py create_student):
 * "用户名 x 已存在", "学号 x 已被 某某（y）使用", "用户名只能包含…"; null for anything else (the box shows it alone).
 */
export function newStudentServerField(cause: unknown): NewStudentField | null {
  if (!(cause instanceof ApiError) || (cause.status !== 409 && cause.status !== 400)) return null;
  const message = cause.message.trim();
  if (/^用户名.*(已存在|只能包含)/.test(message)) return "username";
  if (/^学号.*已被.*使用/.test(message)) return "student_no";
  return null;
}

export function newStudentError(student: NewStudent): string | null {
  return newStudentProblem(student)?.message ?? null;
}

type ModalState =
  | null
  | { type: "student" }
  | { type: "batch" }
  | { type: "batch_enrollment"; accountIds: number[] }
  | { type: "progress"; student: StudentRow }
  | { type: "name" | "student_no" | "password" | "enrollment"; student: StudentRow };

/* ---------- 排序与汇总 ---------- */

export type StudentSortKey = "name" | "student_no" | "progress" | "report" | "score" | "activity" | "login";
export type StudentSort = { key: StudentSortKey; direction: "ascending" | "descending" } | null;
export type StudentListViewState = {
  query: string;
  semesterId: number | null;
  classId: number | null;
  statusFilter: StudentStatusFilter;
  stepMissing: number | null;
  sort: StudentSort;
};

/** The dashboard keeps this view while a student report is open; rows are fetched again on return. */
export function useStudentListView() {
  return useState<StudentListViewState>({
    query: "", semesterId: null, classId: null, statusFilter: "all", stepMissing: null, sort: null,
  });
}

/** Exact client-side parity with backend `matches_student_filters` status logic. */
export function matchesStudentStatus(student: StudentRow, status: StudentStatusFilter): boolean {
  if (status === "all") return true;
  if (status === "graded") return student.report_state === "graded";
  if (status === "pending") return student.report_state === "pending";
  if (status === "draft") return student.report_state === "draft";
  if (status === "outdated") {
    return Boolean(student.report_outdated) && (student.report_state === "pending" || student.report_state === "graded");
  }
  const started = student.report_state !== "pending"
    && student.report_state !== "graded"
    && (student.verified_completed_count > 0 || student.report_state === "draft" || Boolean(student.last_valid_activity));
  if (status === "in_progress") return started;
  return student.report_state !== "pending"
    && student.report_state !== "graded"
    && student.report_state !== "draft"
    && student.verified_completed_count === 0
    && !student.last_valid_activity;
}

/** 未生成 → 草稿 → 待评阅 → 已评阅: ascending puts the students furthest from handing in first. */
const REPORT_RANK = { none: 0, draft: 1, pending: 2, graded: 3 } as const;

function sortValue(student: StudentRow, key: StudentSortKey): string | number | null {
  switch (key) {
    case "name": return student.display_name;
    case "student_no": return student.student_no || null;
    case "progress": return student.verified_completed_count;
    case "report": return REPORT_RANK[student.report_state ?? "none"];
    case "score": return student.score;
    case "activity": return student.last_valid_activity;
    case "login": return student.last_login_at;
  }
}

const collator = new Intl.Collator("zh-Hans-CN", { numeric: true });

/** Sorted copy of the rows. Missing values (no 学号, no score, never logged in) go last in either direction. */
export function sortStudents(students: readonly StudentRow[], sort: StudentSort): StudentRow[] {
  if (!sort) return [...students];
  const sign = sort.direction === "ascending" ? 1 : -1;
  return [...students].sort((a, b) => {
    const left = sortValue(a, sort.key);
    const right = sortValue(b, sort.key);
    if (left == null || right == null) {
      if (left != null) return -1;
      if (right != null) return 1;
    } else {
      const order = typeof left === "number" && typeof right === "number" ? left - right : collator.compare(String(left), String(right));
      if (order) return order * sign;
    }
    return collator.compare(a.display_name, b.display_name) || a.id - b.id;
  });
}

/** The next sort after a header click: a new column starts ascending, the same column flips. */
export function nextStudentSort(sort: StudentSort, key: StudentSortKey): StudentSort {
  if (sort?.key !== key) return { key, direction: "ascending" };
  return { key, direction: sort.direction === "ascending" ? "descending" : "ascending" };
}

export type StudentSummary = {
  total: number; notStarted: number; inProgress: number; pending: number; graded: number; averageScore: number | null;
};

/** Counts for the summary bar, over the rows the filters leave. Every student is in exactly one bucket. */
export function summarizeStudents(students: readonly StudentRow[]): StudentSummary {
  const summary: StudentSummary = { total: students.length, notStarted: 0, inProgress: 0, pending: 0, graded: 0, averageScore: null };
  const scores: number[] = [];
  for (const student of students) {
    if (student.report_state === "graded") summary.graded++;
    else if (student.report_state === "pending") summary.pending++;
    else if (student.verified_completed_count > 0 || student.report_state === "draft" || student.last_valid_activity) summary.inProgress++;
    else summary.notStarted++;
    if (student.score != null) scores.push(student.score);
  }
  if (scores.length) summary.averageScore = Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length * 10) / 10;
  return summary;
}

export function StudentSummaryBar({
  summary,
  statusFilter = "all",
  draftCount = 0,
  outdatedCount = 0,
  onSelectStatus,
}: {
  summary: StudentSummary;
  statusFilter?: StudentStatusFilter;
  draftCount?: number;
  outdatedCount?: number;
  onSelectStatus?: (status: StudentStatusFilter) => void;
}) {
  const filterItems: { status: StudentStatusFilter; label: string; value: string | number; hint?: string }[] = [
    { status: "all", label: "共", value: `${summary.total} 人` },
    { status: "not_started", label: "未开始", value: summary.notStarted, hint: NOT_STARTED_HINT },
    { status: "in_progress", label: "已开始（未提交）", value: summary.inProgress, hint: STARTED_HINT },
    { status: "pending", label: "已提交待评阅", value: summary.pending },
    { status: "graded", label: "已评阅", value: summary.graded },
  ];
  if (draftCount > 0 || statusFilter === "draft") {
    filterItems.push({ status: "draft", label: "草稿（未提交）", value: draftCount, hint: "已生成报告草稿、尚未提交给老师的学生" });
  }
  if (outdatedCount > 0 || statusFilter === "outdated") {
    filterItems.push({ status: "outdated", label: "改过记录未重交", value: outdatedCount, hint: "已提交报告后又改动了实验记录、尚未更新提交的学生" });
  }
  const toggle = (status: StudentStatusFilter) => {
    if (!onSelectStatus) return;
    if (status === "all") onSelectStatus("all");
    else onSelectStatus(statusFilter === status ? "all" : status);
  };
  return (
    <ul className="student-summary" aria-label="当前列表概况">
      {filterItems.map((item) => {
        const active = statusFilter === item.status;
        return (
          <li key={item.label} title={item.hint} className={active ? "active" : undefined}>
            {onSelectStatus ? (
              <button
                type="button"
                className="summary-filter-btn"
                aria-pressed={active}
                onClick={() => toggle(item.status)}
              >
                <span>{item.label}</span><b>{item.value}</b>
              </button>
            ) : (
              <><span>{item.label}</span><b>{item.value}</b></>
            )}
          </li>
        );
      })}
      <li key="平均分" title="已评阅报告的平均分"><span>平均分</span><b>{summary.averageScore ?? "—"}</b></li>
    </ul>
  );
}

function SortableHeader({ label, sortKey, sort, onSort, className, title, describedBy }: {
  label: string; sortKey: StudentSortKey; sort: StudentSort; onSort: (key: StudentSortKey) => void;
  className?: string; title?: string; describedBy?: string;
}) {
  const active = sort?.key === sortKey;
  return (
    <th className={className} title={title} aria-describedby={describedBy} aria-sort={active ? sort.direction : undefined}>
      <button type="button" className="table-sort" onClick={() => onSort(sortKey)}>
        {label}<span className={`sort-ic${active ? " active" : ""}`} aria-hidden="true">{active ? (sort.direction === "ascending" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

/** The report status; a submitted report opens in 报告评阅 from here. */
export function ReportStateCell({ student, onOpen }: { student: StudentRow; onOpen?: () => void }) {
  const state = student.report_state;
  const pill = state === "graded" ? <StatusPill tone="ok">已评阅</StatusPill>
    : state === "pending" ? <StatusPill tone="warn">待评阅</StatusPill>
      : state === "draft" ? <StatusPill tone="muted">草稿（未提交）</StatusPill> : <StatusPill tone="muted">未生成</StatusPill>;
  // Handed in, then the record changed: the teacher still has the submitted version, which is what they grade.
  const outdated = student.report_outdated && (state === "pending" || state === "graded")
    ? <small className="report-outdated-note">学生之后改过记录，未重新提交</small>
    : null;
  if (!onOpen || (state !== "pending" && state !== "graded")) return pill;
  const visible = state === "pending" ? "待评阅" : "已评阅";
  return (
    <>
      <button type="button" className="pill-button" title="在“报告评阅”中打开" onClick={onOpen}
        aria-label={`${visible}${outdated ? "（学生之后改过记录，未重新提交）" : ""}，打开报告：${student.display_name}（${student.username}）`}>{pill}</button>
      {outdated}
    </>
  );
}

/**
 * 行内操作菜单。可访问名必须带上学生身份：否则一页里会出现成百上千个同名的“操作 /
 * 修改姓名 / 重置密码”，屏幕阅读器无法判断菜单属于哪个学生。可见文字保持不变。
 */
export function StudentRowMenu({
  student,
  onPick,
}: {
  student: StudentRow;
  onPick: (type: "name" | "student_no" | "password" | "enrollment", student: StudentRow) => void;
}) {
  const who = `${student.display_name}（${student.username}）`;
  // Close the menu on a pick; otherwise it stayed open behind the modal and after saving. Focus moves to
  // the menu's ⋯ first, so the modal returns focus there (the picked item is hidden once the menu closes).
  const pick = (event: React.MouseEvent<HTMLElement>, type: "name" | "student_no" | "password" | "enrollment") => {
    const menu = event.currentTarget.closest("details");
    menu?.removeAttribute("open");
    menu?.querySelector("summary")?.focus();
    onPick(type, student);
  };
  return (
    <details className="row-menu" onPointerDown={(event) => {
      const menu = event.currentTarget;
      menu.dataset.pointerDown = "1";
      window.addEventListener("pointerup", () => { window.setTimeout(() => { delete menu.dataset.pointerDown; }, 0); }, { once: true });
    }} onKeyDown={(event) => {
      // Escape closes the menu and returns to its ⋯, like other menus.
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.currentTarget.removeAttribute("open");
      event.currentTarget.querySelector("summary")?.focus();
    }} onBlur={(event) => {
      // Tabbing out of an open menu closes it. Without a next focus target (a click on the page), the
      // pointerdown listener decides, so a click on a menu item in browsers that do not focus buttons still lands.
      const next = event.relatedTarget;
      const menu = event.currentTarget;
      if (next instanceof Node && !menu.contains(next)) menu.removeAttribute("open");
      // Tabbing past the last row leaves no next target; close once focus has really left the menu.
      // (Not while a pointer is pressed in the menu: that click is choosing an item.)
      else if (next == null && menu.dataset.pointerDown !== "1") {
        window.setTimeout(() => { if (!menu.contains(document.activeElement)) menu.removeAttribute("open"); }, 0);
      }
    }} onToggle={(event) => {
      const menu = event.currentTarget;
      if (!menu.open) return;
      // One menu at a time: opening this one closes the others.
      document.querySelectorAll<HTMLDetailsElement>(".row-menu[open]").forEach((other) => { if (other !== menu) other.open = false; });
      const region = menu.closest<HTMLElement>(".student-table-scroll");
      const popup = menu.querySelector<HTMLElement>(".row-menu-pop");
      if (!region || !popup) return;
      const overflow = popup.getBoundingClientRect().bottom - region.getBoundingClientRect().bottom;
      if (overflow > 0) region.scrollTop += overflow + 8;
    }}>
      <summary aria-label={`操作：${who}`} title="更多操作">⋯</summary>
      <div className="row-menu-pop">
        <button aria-label={`修改姓名：${who}`} onClick={(event) => pick(event, "name")}>修改姓名</button>
        <button aria-label={`修改学号：${who}`} onClick={(event) => pick(event, "student_no")}>修改学号</button>
        <button aria-label={`调整班级：${who}`} onClick={(event) => pick(event, "enrollment")}>调整班级</button>
        {/* aria-disabled keeps the reason reachable: a click on a demo account says why instead of doing nothing. */}
        <button
          aria-disabled={student.demo_seed || undefined}
          title={student.demo_seed ? DEMO_PASSWORD_HINT : undefined}
          aria-label={`重置密码：${who}`}
          onClick={(event) => {
            if (!student.demo_seed) { pick(event, "password"); return; }
            event.currentTarget.closest("details")?.removeAttribute("open");
            showToast(DEMO_PASSWORD_HINT, "info");
          }}
        >
          重置密码
        </button>
      </div>
    </details>
  );
}

/** Mark the table region while columns are hidden under the sticky 操作 column, so it can cast a shadow. */
function markHiddenColumns(region: HTMLElement | null | undefined) {
  if (!region) return;
  // The scrollbar gutter can count toward scrollWidth without being reachable by scrolling; leave it out.
  const gutter = Math.max(0, region.offsetWidth - region.clientWidth);
  region.dataset.moreRight = region.scrollLeft + region.clientWidth < region.scrollWidth - 1 - gutter ? "true" : "false";
}

/**
 * What the enrollment toast says: the class the student is now in, that they left the semester's class, or,
 * when the saved choice is what they already had (不分班 for a student never in a class), that nothing changed.
 * `student` is the row as it was before the save.
 */
export function enrollmentToast(student: StudentRow, semesters: readonly AcademicSemester[], termId: number, classId: number | null): string {
  const semester = semesters.find((item) => item.id === termId);
  const group = semester?.classes.find((item) => item.id === classId);
  const before = student.enrollments.find((item) => item.term_id === termId)?.class_id ?? null;
  const term = semester ? `“${semester.name}”` : "该学期";
  if (!group) {
    return before == null
      ? `${student.display_name} 在${term}仍未分班，没有改动`
      : `已把 ${student.display_name} 移出${semester ? `“${semester.name}”的` : ""}班级`;
  }
  if (before === group.id) return `${student.display_name} 仍在“${semester!.name} · ${group.name}”，没有改动`;
  return `已把 ${student.display_name} 分到“${semester!.name} · ${group.name}”`;
}

export function StudentsTab({ viewState, onOpenReport, onGoToSemesters, onRefresh }: {
  viewState?: ReturnType<typeof useStudentListView>;
  /** Open a submitted report in 报告评阅; `queue` is the table's submitted reports in their current order. */
  onOpenReport?: (accountId: number, queue: number[]) => void;
  /** Switch to 学期与班级, where the first semester and classes are made. */
  onGoToSemesters?: () => void;
  /** 刷新列表 was pressed: the sidebar's 待评阅 badge is recounted with the table. */
  onRefresh?: () => void;
} = {}) {
  const activityHintId = useId();
  const [refresh, setRefresh] = useState(0);
  // A click outside an open row menu closes it (native <details> stays open otherwise).
  useEffect(() => {
    const close = (event: PointerEvent) => {
      document.querySelectorAll<HTMLDetailsElement>(".row-menu[open]").forEach((menu) => {
        if (!menu.contains(event.target as Node)) menu.open = false;
      });
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const localView = useStudentListView();
  const [{ query, semesterId, classId, statusFilter, stepMissing, sort }, setView] = viewState ?? localView;
  const [modal, setModal] = useState<ModalState>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [batchSelectMode, setBatchSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  // Keep the table while it reloads after an edit: clearing it flashed "暂无学生" and lost the scroll position.
  const { data: loaded, error, status, retry } = useAsync<{ students: StudentRow[] }>(() => api.classroom.students(), [refresh], { keepPreviousData: true });
  // Progress changes during class: refresh when the teacher comes back to this tab (not while a dialog is open).
  useRefetchOnVisible(() => setRefresh((value) => value + 1), modal == null);
  const { data: loadedAcademic, error: academicError, status: academicStatus, retry: retryAcademic } = useAsync(() => api.classroom.semesters(), [refresh], { keepPreviousData: true });
  // Refresh errors must not remove the table, class choices or an open form's state.
  // These unfiltered lists share one scope for the lifetime of this tab.
  const lastLoaded = useRef(loaded);
  const lastAcademic = useRef(loadedAcademic);
  if (loaded) lastLoaded.current = loaded;
  if (loadedAcademic) lastAcademic.current = loadedAcademic;
  const data = loaded ?? lastLoaded.current;
  const academic = loadedAcademic ?? lastAcademic.current;
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => markHiddenColumns(tableRef.current?.querySelector<HTMLElement>(".student-table-scroll"));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });

  const run = async (operation: Promise<unknown>) => {
    await operation;
    setRefresh((value) => value + 1);
  };

  const refreshNotice = error || academicError ? <>
    <LoadFailure what={error ? "学生列表" : "学期列表"} error={(error ?? academicError)!} onRetry={() => {
      if (error) retry();
      if (academicError) retryAcademic();
    }} />
    {data && academic && <p className="muted">列表暂未更新，仍显示上次加载的数据。当前填写的内容和账号清单会保留。</p>}
  </> : null;
  const all = data?.students ?? [];
  const semesters = academic?.semesters ?? [];
  // Compared with full-width punctuation folded too (names stored before it was kept as typed have ASCII).
  const needle = searchKey(query);
  // Summary counts stay on the academic+search cohort BEFORE status/step filters so sibling buckets stay visible.
  const baseCohort = all
    .filter((student) => matchesAcademicFilter(student.enrollments, semesterId, classId))
    .filter((student) => !needle || [student.display_name, student.username, student.student_no]
      .some((value) => searchKey(value ?? "").includes(needle)));
  const draftCount = baseCohort.filter((student) => student.report_state === "draft").length;
  const outdatedCount = baseCohort.filter((student) => student.report_outdated && (student.report_state === "pending" || student.report_state === "graded")).length;
  const students = sortStudents(
    baseCohort
      .filter((student) => matchesStudentStatus(student, statusFilter))
      .filter((student) => stepMissing == null || student.completion_missing.includes(stepMissing)),
    sort,
  );
  const submitted = students.filter((student) => student.report_state === "pending" || student.report_state === "graded").map((student) => student.id);
  const visibleIds = students.map((student) => student.id);
  const visibleIdsKey = visibleIds.join(",");
  useEffect(() => {
    setExportError(null);
  }, [query, semesterId, classId, statusFilter, stepMissing, refresh]);
  useEffect(() => {
    if (!data) return;
    setSelectedIds((current) => {
      if (current.length === 0) return current;
      const visibleSet = new Set(visibleIds);
      const next = current.filter((id) => visibleSet.has(id));
      return next.length === current.length ? current : next;
    });
  }, [data, visibleIdsKey]);
  // A cold failure has no usable list; do not present it as an empty successful response.
  if (refreshNotice && (!data || !academic) && !modal) return <div>{refreshNotice}</div>;
  const selectedInView = selectedIds.filter((id) => visibleIds.includes(id));
  const allVisibleSelected = visibleIds.length > 0 && selectedInView.length === Math.min(visibleIds.length, 200);
  // The batch import starts in the class being looked at, when it can still take students.
  const batchClassId = classId != null && classId !== UNASSIGNED_CLASS && batchClassOptions(semesters).some((option) => option.id === classId) ? classId : null;
  const header = (label: string, key: StudentSortKey, extra: { className?: string; title?: string; describedBy?: string } = {}) =>
    <SortableHeader label={label} sortKey={key} sort={sort} onSort={(next) => setView((current) => ({ ...current, sort: nextStudentSort(current.sort, next) }))} {...extra} />;

  const toggleSelectRow = (id: number) => {
    const visibleSet = new Set(visibleIds);
    setSelectedIds((current) => {
      const pruned = current.filter((item) => visibleSet.has(item));
      if (pruned.includes(id)) return pruned.filter((item) => item !== id);
      if (pruned.length >= 200) {
        showToast("每次最多批量调整 200 名学生的分班", "info");
        return pruned;
      }
      return [...pruned, id];
    });
  };
  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedIds((current) => current.filter((id) => !visibleSet.has(id)));
      return;
    }
    const capped = visibleIds.slice(0, 200);
    if (visibleIds.length > 200) showToast("每次最多批量调整 200 名学生，已选择当前前 200 名", "info");
    setSelectedIds(capped);
  };
  const exitBatchSelect = () => {
    setBatchSelectMode(false);
    setSelectedIds([]);
  };
  const handleExport = async () => {
    if (exporting || students.length === 0) return;
    setExporting(true);
    setExportError(null);
    try {
      const { blob, filename } = await api.classroom.exportStudentsCsv({
        term_id: semesterId,
        class_id: classId,
        q: [...query].slice(0, 200).join(""),
        status: statusFilter,
        step_missing: stepMissing,
      });
      triggerBlobDownload(blob, filename);
      showToast(`已导出 ${students.length} 名学生的进度与成绩 CSV`);
    } catch (cause) {
      setExportError(userFacingRequestError(cause, "导出 CSV 失败"));
    } finally {
      setExporting(false);
    }
  };
  const hasActiveFilter = Boolean(needle) || semesterId != null || classId != null || statusFilter !== "all" || stepMissing != null;

  return (
    <div>
      {!modal && refreshNotice}
      {/* First visit: the table lists everyone as 未分班; say what to do first and where. */}
      {academic && semesters.length === 0 && <div className="tipbox teacher-first-step" role="note">
        <span>{FIRST_STEP_HINT}</span>
        {onGoToSemesters && <button type="button" className="sm" onClick={onGoToSemesters}>去“学期与班级”</button>}
      </div>}
      <Toolbar>
        <SearchInput
          value={query}
          onChange={(nextQuery) => {
            setExportError(null);
            setView((current) => ({ ...current, query: [...nextQuery].slice(0, 200).join("") }));
          }}
          placeholder="搜索姓名、用户名或学号"
        />
        <AcademicFilters
          semesters={semesters}
          semesterId={semesterId}
          classId={classId}
          onSemesterChange={(semesterId) => {
            setExportError(null);
            setView((current) => ({ ...current, semesterId }));
          }}
          onClassChange={(classId) => {
            setExportError(null);
            setView((current) => ({ ...current, classId }));
          }}
        />
        <div className="toolbar-actions">
          <button type="button" onClick={() => { setExportError(null); setRefresh((value) => value + 1); onRefresh?.(); }}>刷新列表</button>
          <button type="button" disabled={exporting || students.length === 0} onClick={() => void handleExport()}>
            {exporting ? "导出中…" : "导出 CSV"}
          </button>
          <button
            type="button"
            aria-pressed={batchSelectMode}
            disabled={all.length === 0}
            onClick={() => {
              if (batchSelectMode) exitBatchSelect();
              else setBatchSelectMode(true);
            }}
          >
            {batchSelectMode ? "取消批量分班" : "批量分班"}
          </button>
          <button type="button" onClick={() => setModal({ type: "batch" })}>批量导入学生</button>
          <button className="primary" onClick={() => setModal({ type: "student" })}>+ 添加学生</button>
        </div>
      </Toolbar>
      {exportError && <div className="error-box" role="alert">{exportError}</div>}
      {data && (
        <StudentSummaryBar
          summary={summarizeStudents(baseCohort)}
          statusFilter={statusFilter}
          draftCount={draftCount}
          outdatedCount={outdatedCount}
          onSelectStatus={(next) => {
            setExportError(null);
            setView((current) => ({ ...current, statusFilter: next }));
          }}
        />
      )}
      {stepMissing != null && (
        <div className="active-filter" role="status">
          <span>筛选：未完成步骤 {stepMissing}{data ? `（共 ${students.length} 人）` : ""}</span>
          <button type="button" onClick={() => { setExportError(null); setView((current) => ({ ...current, stepMissing: null })); }}>清除步骤筛选 ×</button>
        </div>
      )}
      {batchSelectMode && (
        <div className="bulk-bar" role="region" aria-label="批量分班操作栏">
          <span>已选 <b>{selectedInView.length}</b> 名学生（当前列表 {students.length} 人）</span>
          <div className="bulk-bar-actions">
            <button type="button" className="sm" disabled={visibleIds.length === 0} onClick={toggleSelectAllVisible}>
              {allVisibleSelected ? "取消全选" : `全选当前列表${visibleIds.length > 200 ? "（前 200 人）" : ""}`}
            </button>
            <button
              type="button"
              className="primary sm"
              disabled={selectedInView.length === 0}
              onClick={() => setModal({ type: "batch_enrollment", accountIds: selectedInView })}
            >
              批量调整班级
            </button>
            <button type="button" className="sm" onClick={exitBatchSelect}>完成</button>
          </div>
        </div>
      )}
      {/* The previous rows stay while a refresh loads; say so, since they may be a moment out of date. */}
      <p className="muted list-refreshing" role="status">{(data && status === "loading") || (academic && academicStatus === "loading") ? "正在刷新列表…" : ""}</p>
      <p id={activityHintId} className="sr-only">最近操作：{VALID_ACTIVITY_HINT}</p>
      <div ref={tableRef}>
        <ScrollableRegion className="table-wrap student-table-scroll" label="学生进度表，可横向及纵向滚动"
          onScroll={(event) => markHiddenColumns(event.currentTarget)}>
          <table className="data-table">
            <thead><tr>
              {batchSelectMode && (
                <th className="select-col">
                  <input
                    type="checkbox"
                    aria-label="全选当前列表学生"
                    checked={allVisibleSelected}
                    disabled={visibleIds.length === 0}
                    onChange={toggleSelectAllVisible}
                  />
                </th>
              )}
              {header("姓名", "name")}<th>用户名</th>{header("学号", "student_no")}<th>班级</th>
              {header("完成进度", "progress")}{header("报告", "report")}{header("分数", "score")}
              {header("最近操作", "activity", { className: "th-hint", title: VALID_ACTIVITY_HINT, describedBy: activityHintId })}
              {header("最近登录", "login")}<th>操作</th></tr></thead>
            <tbody>
              {students.map((student) => (
                <tr key={student.id}>
                  {batchSelectMode && (
                    <td className="select-col">
                      <input
                        type="checkbox"
                        aria-label={`选择学生：${student.display_name}（${student.username}）`}
                        checked={selectedIds.includes(student.id)}
                        onChange={() => toggleSelectRow(student.id)}
                      />
                    </td>
                  )}
                  <td className="student-name-cell" title={student.display_name}><span className="clamp-2">{student.display_name}</span></td>
                  <td className="mono username-cell">{breakableUsername(student.username)}</td>
                  <td className="student-no-cell" title={student.student_no || undefined}>{student.student_no || "—"}</td>
                  <td className="class-memberships">{student.enrollments.length
                    ? student.enrollments.map((item) => { const label = enrollmentLabel(item, semesters); return <span key={item.term_id} title={label}>{label}</span>; })
                    : "未分班"}</td>
                  <td title={`已完成步骤：${student.verified_completed_steps.join("、") || "无"}；点击查看 15 步明细`}>
                    <button
                      type="button"
                      className="progress-drill-btn"
                      aria-label={`查看学习明细：${student.display_name}（${student.username}），已完成 ${student.verified_completed_count}/${student.verified_total_steps} 步`}
                      onClick={() => setModal({ type: "progress", student })}
                    >
                      <span className="step-cell">
                        <span className="mini-track verified">
                          <span className="mini-bar" style={{ width: `${student.verified_completed_count / student.verified_total_steps * 100}%` }} />
                        </span>
                        {student.verified_completed_count}/{student.verified_total_steps}
                      </span>
                    </button>
                  </td>
                  <td><ReportStateCell student={student} onOpen={onOpenReport && (() => onOpenReport(student.id, submitted))} /></td>
                  <td>{student.score ?? "—"}</td>
                  <td className="time-cell"><TimeCell value={student.last_valid_activity} /></td>
                  <td className="time-cell"><TimeCell value={student.last_login_at} /></td>
                  <td>
                    <StudentRowMenu student={student} onPick={(type, picked) => setModal({ type, student: picked })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && students.length === 0 && <EmptyState
            icon="👥"
            title={all.length ? "没有匹配的学生" : "暂无学生"}
            hint={all.length
              ? (hasActiveFilter ? "请清除搜索、状态、步骤或学期/班级筛选" : "请更换关键词")
              : "点右上角“+ 添加学生”或“批量导入学生”"}
          />}
        </ScrollableRegion>
      </div>

      {modal?.type === "student" && <StudentModal semesters={semesters} refreshNotice={refreshNotice} onClose={() => setModal(null)} onSubmit={(body) => run(api.classroom.createStudent(body))} />}
      {modal?.type === "batch" && <StudentBatchModal semesters={semesters} initialClassId={batchClassId}
        refreshNotice={refreshNotice} onClose={() => setModal(null)} onCreated={() => setRefresh((value) => value + 1)} />}
      {modal?.type === "progress" && (
        <StudentProgressModal
          student={modal.student}
          semesters={semesters}
          refreshNotice={refreshNotice}
          onClose={() => setModal(null)}
          onOpenReport={onOpenReport ? (accountId) => onOpenReport(accountId, submitted) : undefined}
        />
      )}
      {modal?.type === "batch_enrollment" && (
        <BatchEnrollmentModal
          accountIds={modal.accountIds}
          semesters={semesters}
          initialSemesterId={semesterId}
          refreshNotice={refreshNotice}
          onClose={() => setModal(null)}
          onSubmit={async (termId, nextClassId) => {
            const result = await api.classroom.batchEnrollment({ account_ids: modal.accountIds, term_id: termId, class_id: nextClassId });
            setRefresh((value) => value + 1);
            const term = semesters.find((item) => item.id === termId);
            const group = term?.classes.find((item) => item.id === nextClassId);
            const target = group ? `“${term?.name ?? ""} · ${group.name}”` : `移出“${term?.name ?? "该学期"}”班级`;
            const note = result.unchanged > 0 ? `（另有 ${result.unchanged} 名无变化）` : "";
            showToast(nextClassId == null
              ? `已将 ${result.updated} 名学生${target}${note}`
              : `已将 ${result.updated} 名学生分到${target}${note}`);
            exitBatchSelect();
          }}
        />
      )}
      {modal?.type === "enrollment" && (
        <EnrollmentModal
          student={modal.student}
          semesters={semesters}
          refreshNotice={refreshNotice}
          onClose={() => setModal(null)}
          onSubmit={async (termId, nextClassId) => {
            await run(api.classroom.setEnrollment(modal.student.id, termId, nextClassId));
            showToast(enrollmentToast(modal.student, semesters, termId, nextClassId));
          }}
        />
      )}
      {modal && (modal.type === "name" || modal.type === "student_no" || modal.type === "password") && (
        <FieldModal
          refreshNotice={refreshNotice}
          title={modal.type === "name" ? `修改 ${modal.student.display_name} 的姓名`
            : modal.type === "student_no" ? `修改 ${modal.student.display_name} 的学号` : `重置 ${modal.student.display_name} 的密码`}
          label={modal.type === "name" ? "姓名" : modal.type === "student_no" ? "学号" : "新密码（至少 12 个字符）"}
          note={modal.type === "password" ? RESET_PASSWORD_NOTE
            : modal.type === "student_no" ? `只改学号，登录用户名仍是 ${modal.student.username}。` : undefined}
          initial={modal.type === "name" ? modal.student.display_name : modal.type === "student_no" ? modal.student.student_no : ""}
          password={modal.type === "password"}
          required={modal.type !== "student_no"}
          maxLength={modal.type === "name" ? STUDENT_NAME_MAX_LENGTH : modal.type === "student_no" ? STUDENT_NO_MAX_LENGTH : undefined}
          onClose={() => setModal(null)}
          onSubmit={async (value) => {
            await run(api.classroom.updateStudent(modal.student.id, { [modal.type === "name" ? "display_name" : modal.type]: value }));
            showToast(modal.type === "name" ? `已把 ${modal.student.display_name} 的姓名改为“${value}”`
              : modal.type === "student_no" ? (value ? `已把 ${modal.student.display_name} 的学号改为“${value}”` : `已清除 ${modal.student.display_name} 的学号`)
                : `已重置 ${modal.student.display_name} 的密码`);
          }}
        />
      )}
    </div>
  );
}

/** A form field with a one-line hint under it, linked to the input. */
function HintedField({ label, hint, children }: { label: string; hint: string; children: (id: string, hintId: string) => ReactNode }) {
  const hintId = useId();
  return (
    <LabeledControl label={label}>{(id) => <>
      {children(id, hintId)}
      <p id={hintId} className="field-hint">{hint}</p>
    </>}</LabeledControl>
  );
}

export const STUDENT_DISCARD_CONFIRM = "填写的内容还没有保存，关闭后不会保留。确定关闭？";

export function StudentModal({ semesters = [], refreshNotice, onClose, onSubmit }: { semesters?: AcademicSemester[]; refreshNotice?: ReactNode; onClose: () => void; onSubmit: (body: { username: string; display_name: string; password: string; student_no: string; class_id?: number }) => Promise<void> }) {
  const [form, setForm] = useState<{ username: string; display_name: string; password: string; student_no: string; class_id?: number }>({ username: "", display_name: "", password: "", student_no: "" });
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<NewStudentField | null>(null);
  const [saving, setSaving] = useState(false);
  const errorId = useId();
  const fields: Record<NewStudentField, RefObject<HTMLInputElement | null>> = {
    username: useRef<HTMLInputElement>(null),
    display_name: useRef<HTMLInputElement>(null),
    student_no: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };
  // A check or a server refusal that names its field sends focus there; any other refusal goes to the error box.
  const errorRef = useFieldErrorFocus(error, errorField ? fields[errorField] : null);
  // The scrim and Esc close too: what was typed is not dropped without asking.
  const typed = [form.username, form.display_name, form.password, form.student_no].some((value) => value.trim());
  const close = () => { if (!saving && (!typed || window.confirm(STUDENT_DISCARD_CONFIRM))) onClose(); };
  const fieldProps = (field: NewStudentField) => ({
    ref: fields[field],
    "aria-invalid": errorField === field ? true : undefined,
    "aria-describedby": errorField === field ? errorId : undefined,
  });
  const submit = async () => {
    const body = {
      ...form,
      username: stripInvisibleEdges(form.username),
      display_name: normalizeLabel(form.display_name),
      student_no: normalizeLabel(form.student_no),
    };
    const problem = newStudentProblem(body);
    if (problem) {
      setError(problem.message);
      setErrorField(problem.field);
      fields[problem.field].current?.focus();
      return;
    }
    setErrorField(null);
    // A taken username or 学号 marks its field, focused and described by the message, as a local check does.
    let refusedField: NewStudentField | null = null;
    await settleModalSubmission(
      () => onSubmit(body).catch((cause: unknown) => {
        refusedField = newStudentServerField(cause);
        throw cause;
      }),
      onClose,
      (message) => {
        setErrorField(message ? refusedField : null);
        setError(message);
      },
      setSaving,
    );
  };
  return (
    <Modal title="添加学生账号" onClose={close}><form className="modal-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {refreshNotice}
      <HintedField label="用户名（登录用）" hint="2–40 位英文字母、数字或 _ . -；建议填学号（批量导入时学号就是用户名）">{(id, hintId) =>
        <input id={id} name="student-username" disabled={saving} value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })}
          {...fieldProps("username")} aria-describedby={errorField === "username" ? `${hintId} ${errorId}` : hintId} />}</HintedField>
      <LabeledControl label="姓名">{(id) => <input id={id} name="student-display-name" disabled={saving} value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} {...fieldProps("display_name")} />}</LabeledControl>
      <LabeledControl label="学号（选填）">{(id) => <input id={id} name="student-number" disabled={saving} value={form.student_no} onChange={(event) => setForm({ ...form, student_no: event.target.value })} {...fieldProps("student_no")} />}</LabeledControl>
      <LabeledControl label="班级（选填）">{(id) => <select id={id} disabled={saving} value={form.class_id ?? ""} onChange={(event) => setForm({ ...form, class_id: event.target.value ? Number(event.target.value) : undefined })}>
        <option value="">暂不分班</option>
        {batchClassOptions(semesters).map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>}</LabeledControl>
      <LabeledControl label="初始密码（至少 12 个字符）">{(id) => <input id={id} name="student-password" disabled={saving} {...PASSWORD_INPUT_PROPS} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} {...fieldProps("password")} />}</LabeledControl>
      {error && <div ref={errorRef} id={errorId} className="error-box" role="alert" tabIndex={-1}>{error}</div>}
      <div className="modal-actions"><button type="button" disabled={saving} onClick={close}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? "创建中…" : "创建账号"}</button></div>
    </form></Modal>
  );
}

export function EnrollmentModal({ student, semesters, refreshNotice, onClose, onSubmit }: {
  student: StudentRow;
  semesters: AcademicSemester[];
  refreshNotice?: ReactNode;
  onClose: () => void;
  onSubmit: (termId: number, classId: number | null) => Promise<void>;
}) {
  const availableSemesters = semesters.filter((semester) =>
    semester.is_active || student.enrollments.some((item) => item.term_id === semester.id)
  );
  const initialTerm = availableSemesters.find((semester) => semester.is_active)?.id ?? availableSemesters[0]?.id ?? null;
  const [termId, setTermId] = useState<number | null>(initialTerm);
  const existing = student.enrollments.find((item) => item.term_id === termId);
  const [classId, setClassId] = useState<number | null>(existing?.class_id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useModalErrorFocus(error);
  const semester = semesters.find((item) => item.id === termId);
  const hasArchived = availableSemesters.some((item) => !item.is_active) || Boolean(semester?.classes.some((group) => !group.is_active && existing?.class_id === group.id));
  const submit = async () => {
    if (termId == null) return setError("请先到“学期与班级”新建学期");
    setSaving(true);
    setError(null);
    try {
      await onSubmit(termId, classId);
      onClose();
    } catch (cause) {
      setError(userFacingRequestError(cause, "保存失败"));
      setSaving(false);
    }
  };
  return (
    <Modal title={`调整 ${student.display_name} 的班级`} onClose={() => { if (!saving) onClose(); }}>
      <form className="modal-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {refreshNotice}
        <LabeledControl label="学期">{(id) => <select id={id} disabled={saving} value={termId ?? ""} onChange={(event) => {
          const nextTerm = event.target.value ? Number(event.target.value) : null;
          setTermId(nextTerm);
          setClassId(student.enrollments.find((item) => item.term_id === nextTerm)?.class_id ?? null);
        }}>
          <option value="">请选择学期</option>
          {availableSemesters.map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : "（已归档）"}</option>)}
        </select>}</LabeledControl>
        <LabeledControl label="班级">{(id) => <select id={id} disabled={saving || !semester} value={classId ?? ""} onChange={(event) => setClassId(event.target.value ? Number(event.target.value) : null)}>
          <option value="">不分班</option>
          {semester?.classes.filter((group) =>
            (semester.is_active && group.is_active) || existing?.class_id === group.id
          ).map((group) => <option key={group.id} value={group.id}>{group.name}{group.is_active && semester.is_active ? "" : "（已归档）"}</option>)}
        </select>}</LabeledControl>
        {hasArchived && <p className="field-hint enrollment-rule">已归档的学期或班级只能保留现有分班或移出，不能再分入学生。</p>}
        {error && <div ref={errorRef} className="error-box" role="alert" tabIndex={-1}>{error}</div>}
        <div className="modal-actions"><button type="button" disabled={saving} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={saving || !semester}>{saving ? "保存中…" : "保存"}</button></div>
      </form>
    </Modal>
  );
}

export function BatchEnrollmentModal({ accountIds, semesters, initialSemesterId, refreshNotice, onClose, onSubmit }: {
  accountIds: number[];
  semesters: AcademicSemester[];
  initialSemesterId?: number | null;
  refreshNotice?: ReactNode;
  onClose: () => void;
  onSubmit: (termId: number, classId: number | null) => Promise<void>;
}) {
  const ordered = activeFirst(semesters);
  const initialTerm = (initialSemesterId && ordered.some((s) => s.id === initialSemesterId) ? initialSemesterId : null)
    ?? ordered.find((s) => s.is_active)?.id
    ?? ordered[0]?.id
    ?? null;
  const [termId, setTermId] = useState<number | null>(initialTerm);
  const [classId, setClassId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useModalErrorFocus(error);
  const semester = semesters.find((item) => item.id === termId);
  const activeClasses = semester && semester.is_active ? semester.classes.filter((group) => group.is_active) : [];
  const submit = async () => {
    if (termId == null) return setError("请先到“学期与班级”新建学期");
    setSaving(true);
    setError(null);
    try {
      await onSubmit(termId, classId);
      onClose();
    } catch (cause) {
      setError(userFacingRequestError(cause, "批量调整分班失败"));
      setSaving(false);
    }
  };
  return (
    <Modal title={`批量调整班级（已选 ${accountIds.length} 人）`} onClose={() => { if (!saving) onClose(); }}>
      <form className="modal-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {refreshNotice}
        <p className="field-hint">将所选 {accountIds.length} 名学生在指定学期统一分入目标班级，或移出该学期班级（不影响其他学期的分班和实验记录）。</p>
        <LabeledControl label="目标学期">{(id) => (
          <select id={id} disabled={saving} value={termId ?? ""} onChange={(event) => {
            const nextTerm = event.target.value ? Number(event.target.value) : null;
            setTermId(nextTerm);
            setClassId(null);
          }}>
            <option value="">请选择学期</option>
            {ordered.map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : "（已归档）"}</option>)}
          </select>
        )}</LabeledControl>
        <LabeledControl label="目标班级">{(id) => (
          <select id={id} disabled={saving || !semester} value={classId ?? ""} onChange={(event) => setClassId(event.target.value ? Number(event.target.value) : null)}>
            <option value="">移出该学期班级（不分班）</option>
            {activeClasses.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        )}</LabeledControl>
        {semester && !semester.is_active && <p className="field-hint enrollment-rule">该学期已归档，只能批量移出班级，不能分入学生。</p>}
        {error && <div ref={errorRef} className="error-box" role="alert" tabIndex={-1}>{error}</div>}
        <div className="modal-actions">
          <button type="button" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={saving || !semester}>{saving ? "保存中…" : "确认调整"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function FieldModal({ title, label, note, initial, password = false, required = true, maxLength, refreshNotice, onClose, onSubmit }: { title: string; label: string; note?: string; initial: string; password?: boolean; required?: boolean; maxLength?: number; refreshNotice?: ReactNode; onClose: () => void; onSubmit: (value: string) => Promise<void> }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const noteId = useId();
  // One field: every error is about it, so focus goes back there to correct it.
  const errorRef = useFieldErrorFocus(error, inputRef);
  const close = () => { if (!saving) onClose(); };
  // Messages name the field without the rule in brackets ("新密码（至少 12 个字符）" → "新密码").
  const fieldName = label.replace(/（.*）$/, "");
  const submit = async () => {
    const validationError = studentFieldError(value, { label: fieldName, password, required, maxLength });
    if (validationError) {
      setError(validationError);
      inputRef.current?.focus();
      return;
    }
    await settleModalSubmission(
      () => onSubmit(password ? value : normalizeLabel(value)),
      onClose,
      setError,
      setSaving,
    );
  };
  const describedBy = [note ? noteId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <Modal title={title} onClose={close}><form className="modal-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {refreshNotice}
      <LabeledControl label={label}>{(id) => <input ref={inputRef} id={id} name="student-field" disabled={saving} type={password ? "password" : "text"} autoComplete={password ? "new-password" : undefined} value={value} onChange={(event) => setValue(event.target.value)}
        aria-invalid={error ? true : undefined} aria-describedby={describedBy} />}</LabeledControl>
      {note && <p id={noteId} className="field-hint">{note}</p>}
      {error && <div ref={errorRef} id={errorId} className="error-box" role="alert" tabIndex={-1}>{error}</div>}
      <div className="modal-actions"><button type="button" disabled={saving} onClick={close}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? "保存中…" : "保存"}</button></div>
    </form></Modal>
  );
}
