import { mockReports } from "./report-api-fixture";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../api";
import type { AcademicSemester, StudentRow, TeacherReportSummary } from "../types";
import { INITIAL_PASSWORD_HINT, TeacherDashboard, teacherDocumentTitle } from "./index";
import { FIRST_STEP_HINT, STARTED_HINT, VALID_ACTIVITY_HINT } from "./students";
import { TeacherReviewGuardProvider } from "./review-guard";

afterEach(cleanup);

const row: StudentRow = {
  id: 1, username: "s1", display_name: "很长很长的名字".repeat(8), student_no: "", demo_seed: false, last_login_at: null,
  created_at: "2026-09-01T00:00:00Z", report_state: null, report_outdated: false, score: null, submitted_at: null,
  verified_completed_count: 0, verified_total_steps: 15, verified_completed_steps: [], completion_missing: [],
  last_valid_activity: null, enrollments: [],
};

test("each teacher tab titles the window, and the students table explains 最近操作", async () => {
  const spies = [
    mockReports([]),
    spyOn(api.classroom, "students").mockResolvedValue({ students: [row] }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
  ];
  try {
    render(<TeacherReviewGuardProvider><TeacherDashboard user={{ username: "teacher", name: "老师", role: "teacher" }} /></TeacherReviewGuardProvider>);
    await waitFor(() => expect(document.title).toBe(teacherDocumentTitle("students")));
    expect(document.title).toBe("学生与进度 · 教师工作台 · 基于全球生产网络的国际供应链冲击虚拟仿真系统");
    expect(screen.getByText("创建账号、分配班级并查看学生已完成的步骤")).toBeTruthy();

    const header = screen.getByRole("columnheader", { name: "最近操作" });
    expect(header.getAttribute("title")).toBe(VALID_ACTIVITY_HINT);
    expect(document.getElementById(header.getAttribute("aria-describedby")!)?.textContent).toContain(VALID_ACTIVITY_HINT);
    expect((await screen.findByText(row.display_name)).closest("td")?.className).toContain("student-name-cell");

    fireEvent.click(screen.getByRole("button", { name: /^学期与班级/ }));
    expect(document.title).toBe("学期与班级 · 教师工作台 · 基于全球生产网络的国际供应链冲击虚拟仿真系统");
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

const teacher = { username: "teacher", name: "老师", role: "teacher" } as const;

test("with no semester yet, 学生与进度 says to start in 学期与班级 and links there", async () => {
  const spies = [
    mockReports([]),
    spyOn(api.classroom, "students").mockResolvedValue({ students: [row] }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
  ];
  try {
    render(<TeacherReviewGuardProvider><TeacherDashboard user={teacher} /></TeacherReviewGuardProvider>);
    expect((await screen.findByText(FIRST_STEP_HINT)).closest("[role=note]")).toBeTruthy();
    // The summary names the bucket by its rule, and its tooltip spells out that 0/15 can count as started.
    const started = screen.getByText("已开始（未提交）").closest("li")!;
    expect(started.getAttribute("title")).toBe(STARTED_HINT);
    expect(screen.queryByText("进行中")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去“学期与班级”" }));
    expect(document.title).toBe(teacherDocumentTitle("semesters"));
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

test("调整班级 confirms the move in a toast; the first-step hint is gone once a semester exists", async () => {
  const semester: AcademicSemester = {
    id: 3, name: "2026 秋", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 0,
    classes: [{ id: 7, term_id: 3, name: "国贸1班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 0 }],
  };
  const student = { ...row, display_name: "张三", last_login_at: "2026-10-08T15:55:00+09:00" };
  const spies = [
    mockReports([]),
    spyOn(api.classroom, "students").mockResolvedValue({ students: [student] }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [semester] }),
    spyOn(api.classroom, "setEnrollment").mockResolvedValue(undefined as never),
  ];
  const toasts: string[] = [];
  const listener = (event: Event) => toasts.push(String((event as CustomEvent<{ message: string }>).detail.message));
  window.addEventListener("gvcsim-toast", listener);
  try {
    render(<TeacherReviewGuardProvider><TeacherDashboard user={teacher} /></TeacherReviewGuardProvider>);
    await screen.findByText("张三");
    await waitFor(() => expect(api.classroom.semesters).toHaveBeenCalled());
    expect(screen.queryByText(FIRST_STEP_HINT)).toBeNull();
    // Narrow windows show only the date (CSS picks one of the two); the full time stays available.
    expect(document.querySelector(".time-cell .time-date")?.textContent).toBe("2026-10-08");
    expect(document.querySelector(".time-cell .time-date")?.getAttribute("title")).toBe("2026-10-08 15:55");

    fireEvent.click(screen.getByRole("button", { name: "调整班级：张三（s1）" }));
    await waitFor(() => expect(screen.getByLabelText("学期")).toBeTruthy());
    await waitFor(() => expect((screen.getByLabelText("学期") as HTMLSelectElement).value).toBe("3"));
    fireEvent.change(screen.getByLabelText("班级"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(toasts).toEqual(["已把 张三 分到“2026 秋 · 国贸1班”"]));
    expect(api.classroom.setEnrollment).toHaveBeenCalledWith(student.id, 3, 7);
  } finally {
    window.removeEventListener("gvcsim-toast", listener);
    spies.forEach((spy) => spy.mockRestore());
  }
});

test("a teacher still on the deployment's initial password is asked to change it, on every tab", async () => {
  const spies = [
    mockReports([]),
    spyOn(api.classroom, "students").mockResolvedValue({ students: [row] }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
  ];
  const onChangePassword = mock(() => {});
  try {
    const user = { username: "teacher", name: "老师", role: "teacher", initial_password: true };
    const view = render(<TeacherReviewGuardProvider><TeacherDashboard user={user} onChangePassword={onChangePassword} /></TeacherReviewGuardProvider>);
    const note = await screen.findByText(INITIAL_PASSWORD_HINT);
    fireEvent.click(screen.getByRole("button", { name: /^学期与班级/ }));
    expect(screen.getByText(INITIAL_PASSWORD_HINT)).toBe(note);
    // Its own name: the top bar's 修改密码 stays the only button of that name.
    fireEvent.click(screen.getByRole("button", { name: "立即修改密码" }));
    expect(onChangePassword).toHaveBeenCalledTimes(1);
    // Once changed (the next login says so), or for the demo teacher (no handler), nothing is shown.
    view.rerender(<TeacherReviewGuardProvider><TeacherDashboard user={{ ...user, initial_password: false }} onChangePassword={onChangePassword} /></TeacherReviewGuardProvider>);
    expect(screen.queryByText(INITIAL_PASSWORD_HINT)).toBeNull();
    view.rerender(<TeacherReviewGuardProvider><TeacherDashboard user={user} /></TeacherReviewGuardProvider>);
    expect(screen.queryByText(INITIAL_PASSWORD_HINT)).toBeNull();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

test("教学概览 is first in navigation while 学生与进度 remains the default landing tab, and overview jumps filter students", async () => {
  const semester: AcademicSemester = {
    id: 3, name: "2026 秋", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 1,
    classes: [{ id: 7, term_id: 3, name: "国贸1班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 1 }],
  };
  const students: StudentRow[] = [
    { ...row, id: 1, username: "s1", display_name: "甲同学", verified_completed_count: 2, verified_completed_steps: [1, 2], enrollments: [{ term_id: 3, term_name: "2026 秋", class_id: 7, class_name: "国贸1班" }] },
    { ...row, id: 2, username: "s2", display_name: "乙同学", verified_completed_count: 0, verified_completed_steps: [], enrollments: [] },
  ];
  const spies = [
    mockReports([]),
    spyOn(api.classroom, "students").mockResolvedValue({ students }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [semester] }),
    spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] }),
  ];
  try {
    render(<TeacherReviewGuardProvider><TeacherDashboard user={teacher} /></TeacherReviewGuardProvider>);
    // Default landing tab stays 学生与进度 (preserves smoke test flow)
    await waitFor(() => expect(document.title).toBe(teacherDocumentTitle("students")));
    const navButtons = [...document.querySelectorAll(".teacher-nav button")].map((el) => el.textContent ?? "");
    expect(navButtons[0]).toContain("教学概览");
    expect(navButtons).toHaveLength(5);
    expect(navButtons.some((label) => label.includes("学生与进度"))).toBe(true);

    // Switch to 教学概览 and drill down into 国贸1班
    fireEvent.click(screen.getByRole("button", { name: /^教学概览/ }));
    expect(document.title).toBe(teacherDocumentTitle("overview"));
    fireEvent.click(await screen.findByRole("button", { name: "国贸1班" }));
    await waitFor(() => expect(document.title).toBe(teacherDocumentTitle("students")));
    expect((screen.getByLabelText("筛选学期") as HTMLSelectElement).value).toBe("3");
    expect((screen.getByLabelText("筛选班级") as HTMLSelectElement).value).toBe("7");
    expect(screen.getByText("甲同学")).toBeTruthy();
    expect(screen.queryByText("乙同学")).toBeNull();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

test("clicking 去评阅 → in 教学概览 opens 报告评阅 with active semesterId, classId, and pending filter", async () => {
  const semester: AcademicSemester = {
    id: 3, name: "2026 秋", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 2,
    classes: [
      { id: 7, term_id: 3, name: "国贸1班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 1 },
      { id: 8, term_id: 3, name: "国贸2班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 1 },
    ],
  };
  const students: StudentRow[] = [
    { ...row, id: 1, username: "s1", display_name: "一班学生", report_state: "pending", verified_completed_count: 15, verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1), enrollments: [{ term_id: 3, term_name: "2026 秋", class_id: 7, class_name: "国贸1班" }] },
    { ...row, id: 2, username: "s2", display_name: "二班学生", report_state: "pending", verified_completed_count: 15, verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1), enrollments: [{ term_id: 3, term_name: "2026 秋", class_id: 8, class_name: "国贸2班" }] },
  ];
  const reportRows: TeacherReportSummary[] = [
    { account_id: 1, username: "s1", display_name: "一班学生", student_no: "", enrollments: students[0].enrollments, state: "pending", score: null, updated_at: "2026-10-01T00:00:00Z", submitted_at: "2026-10-01T00:01:00Z", report_outdated: false },
    { account_id: 2, username: "s2", display_name: "二班学生", student_no: "", enrollments: students[1].enrollments, state: "pending", score: null, updated_at: "2026-10-01T00:00:00Z", submitted_at: "2026-10-01T00:01:00Z", report_outdated: false },
  ];
  const reportsMock = mockReports(reportRows);
  const spies = [
    reportsMock,
    spyOn(api.classroom, "students").mockResolvedValue({ students }),
    spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [semester] }),
    spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] }),
  ];
  try {
    render(<TeacherReviewGuardProvider><TeacherDashboard user={teacher} /></TeacherReviewGuardProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /^教学概览/ }));
    await screen.findByText("待评阅报告");
    fireEvent.change(screen.getByLabelText("筛选学期"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("筛选班级"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "去评阅 →" }));

    await waitFor(() => expect(document.title).toBe(teacherDocumentTitle("reports")));
    expect((await screen.findByLabelText("筛选学期") as HTMLSelectElement).value).toBe("3");
    expect((screen.getByLabelText("筛选班级") as HTMLSelectElement).value).toBe("7");
    expect(await screen.findByRole("button", { name: "评阅报告：一班学生" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "评阅报告：二班学生" })).toBeNull();

    // Navigating to 学生与进度 and later clicking sidebar 报告评阅 opens unfiltered reports
    fireEvent.click(screen.getByRole("button", { name: /^学生与进度/ }));
    await waitFor(() => expect(document.title).toBe(teacherDocumentTitle("students")));
    fireEvent.click(screen.getByRole("button", { name: /^报告评阅/ }));
    expect((await screen.findByLabelText("筛选学期") as HTMLSelectElement).value).toBe("");
    expect(await screen.findByRole("button", { name: "评阅报告：二班学生" })).toBeTruthy();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});
