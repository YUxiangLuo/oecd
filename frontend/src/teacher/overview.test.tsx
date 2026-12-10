import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../api";
import type { AcademicSemester, StudentRow } from "../types";
import { UNASSIGNED_CLASS } from "./academic-filter";
import {
  computeClassComparison,
  computeScoreStats,
  computeStepFunnel,
  OverviewTab,
} from "./overview";

afterEach(cleanup);

function makeStudent(id: number, overrides: Partial<StudentRow> = {}): StudentRow {
  return {
    id,
    username: `s${id}`,
    display_name: `学生${id}`,
    student_no: `20260${id}`,
    demo_seed: false,
    last_login_at: null,
    created_at: "2026-09-01T00:00:00Z",
    report_state: null,
    report_outdated: false,
    score: null,
    submitted_at: null,
    verified_completed_count: 0,
    verified_total_steps: 15,
    verified_completed_steps: [],
    completion_missing: [],
    last_valid_activity: null,
    enrollments: [],
    ...overrides,
  };
}

const semestersFixture: AcademicSemester[] = [
  {
    id: 1,
    name: "2026 秋",
    is_active: true,
    created_at: "2026-09-01T00:00:00Z",
    student_count: 4,
    classes: [
      { id: 11, term_id: 1, name: "国贸1班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 2 },
      { id: 12, term_id: 1, name: "国贸2班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 2 },
      { id: 13, term_id: 1, name: "归档班", is_active: false, created_at: "2026-09-01T00:00:00Z", student_count: 0 },
    ],
  },
  {
    id: 2,
    name: "2025 秋",
    is_active: false,
    created_at: "2025-09-01T00:00:00Z",
    student_count: 0,
    classes: [
      { id: 21, term_id: 2, name: "历史班", is_active: true, created_at: "2025-09-01T00:00:00Z", student_count: 0 },
    ],
  },
];

describe("overview analytics helpers", () => {
  test("computeScoreStats handles empty, odd, and even graded cohorts and ignores ungraded rows", () => {
    const empty = computeScoreStats([
      makeStudent(1, { report_state: "pending", score: null }),
      makeStudent(2, { report_state: "draft", score: 99 }),
    ]);
    expect(empty.count).toBe(0);
    expect(empty.avg).toBeNull();
    expect(empty.median).toBeNull();
    expect(empty.passRate).toBeNull();
    expect(empty.buckets.map((b) => b.count)).toEqual([0, 0, 0, 0, 0]);

    const odd = computeScoreStats([
      makeStudent(1, { report_state: "graded", score: 55 }),
      makeStudent(2, { report_state: "graded", score: 80 }),
      makeStudent(3, { report_state: "graded", score: 95 }),
    ]);
    expect(odd.count).toBe(3);
    expect(odd.avg).toBe(76.7);
    expect(odd.median).toBe(80);
    expect(odd.min).toBe(55);
    expect(odd.max).toBe(95);
    expect(odd.passCount).toBe(2);
    expect(odd.passRate).toBe(66.7);
    expect(odd.excellentCount).toBe(1);
    expect(odd.excellentRate).toBe(33.3);
    expect(odd.buckets.map((b) => [b.label, b.count])).toEqual([
      ["90–100", 1],
      ["80–89", 1],
      ["70–79", 0],
      ["60–69", 0],
      ["<60", 1],
    ]);

    // Boundary checks: 60 counts as pass, 85 counts as excellent, even median averages middle two.
    const even = computeScoreStats([
      makeStudent(1, { report_state: "graded", score: 60 }),
      makeStudent(2, { report_state: "graded", score: 75 }),
      makeStudent(3, { report_state: "graded", score: 85 }),
      makeStudent(4, { report_state: "graded", score: 92 }),
    ]);
    expect(even.median).toBe(80);
    expect(even.avg).toBe(78);
    expect(even.passRate).toBe(100);
    expect(even.excellentRate).toBe(50);
  });

  test("computeStepFunnel identifies the largest step-to-step bottleneck and handles empty/full cohorts", () => {
    expect(computeStepFunnel([]).bottleneck).toBeNull();

    const fullSteps = Array.from({ length: 15 }, (_, idx) => idx + 1);
    const allDone = computeStepFunnel([makeStudent(1, { verified_completed_steps: fullSteps, verified_completed_count: 15 })]);
    expect(allDone.bottleneck).toBeNull();
    expect(allDone.items[14]).toMatchObject({ step: 15, completed: 1, missing: 0, rate: 100 });

    const cohort = [
      makeStudent(1, { verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }),
      makeStudent(2, { verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9] }),
      makeStudent(3, { verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9] }),
      makeStudent(4, { verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9] }),
    ];
    const result = computeStepFunnel(cohort);
    expect(result.bottleneck?.step).toBe(10);
    expect(result.bottleneck?.completed).toBe(1);
    expect(result.bottleneck?.missing).toBe(3);
  });

  test("computeClassComparison groups active classes and unassigned students across scopes", () => {
    const students = [
      makeStudent(1, {
        verified_completed_count: 15,
        report_state: "graded",
        score: 90,
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
      }),
      makeStudent(2, {
        verified_completed_count: 5,
        last_valid_activity: "2026-10-01T10:00:00Z",
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
      }),
      makeStudent(3, {
        verified_completed_count: 15,
        report_state: "pending",
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 12, class_name: "国贸2班" }],
      }),
      makeStudent(4, { verified_completed_count: 0, enrollments: [] }),
      makeStudent(5, {
        verified_completed_count: 2,
        enrollments: [{ term_id: 2, term_name: "2025 秋", class_id: 21, class_name: "历史班" }],
      }),
    ];

    const allScope = computeClassComparison(students, semestersFixture, null);
    expect(allScope.map((r) => r.label)).toEqual(["国贸1班", "国贸2班", "仅在归档班级", "未分班学生"]);
    expect(allScope.reduce((sum, r) => sum + r.total, 0)).toBe(students.length);
    expect(allScope[0]).toMatchObject({ total: 2, startedRate: 100, avgSteps: 10, submittedCount: 1, gradedCount: 1, avgScore: 90, medianScore: 90 });
    expect(allScope[1]).toMatchObject({ total: 1, submittedRate: 100, gradedCount: 0, avgScore: null });
    expect(allScope[2]).toMatchObject({ total: 1, semesterId: null, classId: null });
    expect(allScope[3]).toMatchObject({ total: 1, startedCount: 0, semesterId: null, classId: null });

    const termScope = computeClassComparison(students, semestersFixture, 1);
    expect(termScope.map((r) => r.label)).toEqual(["国贸1班", "国贸2班", "归档班（已归档）", "该学期未分班"]);
    expect(termScope[3]).toMatchObject({ semesterId: 1, classId: UNASSIGNED_CLASS, total: 2 });
  });
});

describe("OverviewTab", () => {
  test("renders funnel, score distribution, class comparison, drill-down jumps, and CSV export", async () => {
    const students = [
      makeStudent(1, {
        display_name: "张一",
        verified_completed_count: 15,
        verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1),
        report_state: "graded",
        score: 92,
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
      }),
      makeStudent(2, {
        display_name: "李二",
        verified_completed_count: 15,
        verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1),
        report_state: "pending",
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
      }),
      makeStudent(3, {
        display_name: "王三",
        verified_completed_count: 4,
        verified_completed_steps: [1, 2, 3, 4],
        last_valid_activity: "2026-10-02T09:00:00Z",
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 12, class_name: "国贸2班" }],
      }),
      makeStudent(4, { display_name: "赵四", verified_completed_count: 0, enrollments: [] }),
    ];

    const inspected: unknown[] = [];
    const onGoToReports = mock(() => {});
    const originalCreateUrl = URL.createObjectURL;
    const originalRevokeUrl = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let downloadedName = "";
    URL.createObjectURL = () => "blob:overview-csv";
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloadedName = this.download; };

    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push(String((event as CustomEvent<{ message: string }>).detail.message));
    window.addEventListener("gvcsim-toast", onToast);

    const spies = [
      spyOn(api.classroom, "students").mockResolvedValue({ students }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: semestersFixture }),
      spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] }),
      spyOn(api.classroom, "exportStudentsCsv").mockResolvedValue({
        blob: new Blob(["\uFEFFa,b"], { type: "text/csv" }),
        filename: "学生进度与成绩-全部-20261201.csv",
      }),
    ];

    try {
      render(<OverviewTab onInspectStudents={(f) => inspected.push(f)} onGoToReports={onGoToReports} />);
      expect(await screen.findByText("步骤 1–14 理解题通过 / 步骤 15 已提交报告")).toBeTruthy();
      expect(screen.getByText("成绩分布与统计")).toBeTruthy();
      expect(screen.getByText("班级进度与成绩对比")).toBeTruthy();

      // Bottleneck callout button jumps with stepMissing
      fireEvent.click(screen.getByRole("button", { name: "查看未完成学生" }));
      expect(inspected.at(-1)).toEqual({ semesterId: null, classId: null, statusFilter: "all", stepMissing: 1 });

      // Clicking and pressing Enter on a funnel bar jumps with that step
      const step5Bar = screen.getByRole("button", { name: /步骤 5 .*点击查看未完成学生/ });
      fireEvent.click(step5Bar);
      expect(inspected.at(-1)).toEqual({ semesterId: null, classId: null, statusFilter: "all", stepMissing: 5 });
      fireEvent.keyDown(step5Bar, { key: "Enter" });
      expect(inspected.at(-1)).toEqual({ semesterId: null, classId: null, statusFilter: "all", stepMissing: 5 });

      // Quick status link jumps with statusFilter (including 已评阅)
      fireEvent.click(screen.getByRole("button", { name: "未开始（1）" }));
      expect(inspected.at(-1)).toEqual({ semesterId: null, classId: null, statusFilter: "not_started", stepMissing: null });
      fireEvent.click(screen.getByRole("button", { name: "已评阅（1）" }));
      expect(inspected.at(-1)).toEqual({ semesterId: null, classId: null, statusFilter: "graded", stepMissing: null });

      // Class comparison link jumps with semesterId + classId, while 未分班学生 under 全部学生 stays non-clickable text
      fireEvent.click(screen.getByRole("button", { name: "国贸1班" }));
      expect(inspected.at(-1)).toEqual({ semesterId: 1, classId: 11, statusFilter: "all", stepMissing: null });
      expect(screen.getByText("未分班学生")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "未分班学生" })).toBeNull();

      // Pending reports shortcut jumps to reports tab with current filters
      fireEvent.click(screen.getByRole("button", { name: "去评阅 →" }));
      expect(onGoToReports).toHaveBeenCalledTimes(1);
      expect(onGoToReports).toHaveBeenLastCalledWith({ semesterId: null, classId: null, state: "pending" });

      // Export scoped CSV
      fireEvent.change(screen.getByLabelText("筛选学期"), { target: { value: "1" } });
      fireEvent.click(screen.getByRole("button", { name: "导出当前范围 CSV" }));
      await waitFor(() => expect(api.classroom.exportStudentsCsv).toHaveBeenCalledWith({ term_id: 1, class_id: null }));
      expect(downloadedName).toBe("学生进度与成绩-全部-20261201.csv");
      expect(toasts).toContain("已导出当前范围 3 名学生的进度与成绩 CSV");

      // Filtering by class and clicking 去评阅 → forwards both semesterId and classId
      fireEvent.change(screen.getByLabelText("筛选班级"), { target: { value: "11" } });
      fireEvent.click(screen.getByRole("button", { name: "去评阅 →" }));
      expect(onGoToReports).toHaveBeenLastCalledWith({ semesterId: 1, classId: 11, state: "pending" });
    } finally {
      window.removeEventListener("gvcsim-toast", onToast);
      URL.createObjectURL = originalCreateUrl;
      URL.revokeObjectURL = originalRevokeUrl;
      HTMLAnchorElement.prototype.click = originalClick;
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("shows Chinese LoadFailure on initial load error and retries cleanly", async () => {
    const studentsSpy = spyOn(api.classroom, "students").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const semestersSpy = spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] });
    const stepsSpy = spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] });
    try {
      render(<OverviewTab />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("学生数据加载失败：网络连接中断");
      studentsSpy.mockResolvedValue({ students: [] });
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(await screen.findByText("暂无学生数据")).toBeTruthy();
    } finally {
      studentsSpy.mockRestore();
      semestersSpy.mockRestore();
      stepsSpy.mockRestore();
    }
  });

  test("counts 15 步全完成 using verified_completed_count === verified_total_steps and clears exportError on filter/refresh", async () => {
    // Student 1 submitted step 15 before an earlier quiz was updated: step 15 is in verified_completed_steps,
    // but verified_completed_count is 14/15, so 15 步全完成 must be 0 (not 1).
    const students = [
      makeStudent(1, {
        verified_completed_count: 14,
        verified_total_steps: 15,
        verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15],
        report_state: "pending",
        enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
      }),
    ];
    const exportSpy = spyOn(api.classroom, "exportStudentsCsv").mockRejectedValue(new Error("导出服务繁忙"));
    const spies = [
      exportSpy,
      spyOn(api.classroom, "students").mockResolvedValue({ students }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: semestersFixture }),
      spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] }),
    ];
    try {
      render(<OverviewTab />);
      expect(await screen.findByText("15 步全完成 0 人")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "导出当前范围 CSV" }));
      expect((await screen.findByRole("alert")).textContent).toContain("导出服务繁忙");

      // Changing semester filter clears exportError
      fireEvent.change(screen.getByLabelText("筛选学期"), { target: { value: "1" } });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

      // Trigger export error again, then clear via 刷新数据
      fireEvent.click(screen.getByRole("button", { name: "导出当前范围 CSV" }));
      expect(await screen.findByRole("alert")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "刷新数据" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("grading donut omits green arc at 0% graded and draws amber pending arc", async () => {
    const students = [
      makeStudent(1, { report_state: "pending", score: null }),
      makeStudent(2, { report_state: "pending", score: null }),
    ];
    const spies = [
      spyOn(api.classroom, "students").mockResolvedValue({ students }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: semestersFixture }),
      spyOn(api, "steps").mockResolvedValue({ stages: {}, steps: [] }),
    ];
    try {
      const view = render(<OverviewTab />);
      const svg = await view.findByRole("img", { name: "已评阅 0 份，待评阅 2 份，共提交 2 份" });
      const strokes = Array.from(svg.querySelectorAll("circle")).map((el) => el.getAttribute("stroke"));
      expect(strokes).toContain("#eda100");
      expect(strokes).not.toContain("#12a150");
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
