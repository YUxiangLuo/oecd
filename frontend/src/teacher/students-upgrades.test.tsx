import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api } from "../api";
import type { AcademicSemester, StudentProgressDetail, StudentRow } from "../types";
import {
  BatchEnrollmentModal,
  matchesStudentStatus,
  StudentsTab,
  summarizeStudents,
  useStudentListView,
} from "./students";

afterEach(cleanup);

function makeRow(id: number, overrides: Partial<StudentRow> = {}): StudentRow {
  const completed = overrides.verified_completed_steps ?? [];
  const missing = overrides.completion_missing
    ?? Array.from({ length: 15 }, (_, idx) => idx + 1).filter((step) => !completed.includes(step));
  return {
    id,
    username: `s${id}`,
    display_name: `学生${id}`,
    student_no: `202600${id}`,
    demo_seed: false,
    last_login_at: null,
    created_at: "2026-09-01T00:00:00Z",
    report_state: null,
    report_outdated: false,
    score: null,
    submitted_at: null,
    verified_completed_count: completed.length,
    verified_total_steps: 15,
    verified_completed_steps: completed,
    completion_missing: missing,
    last_valid_activity: null,
    enrollments: [],
    ...overrides,
  };
}

const semesters: AcademicSemester[] = [
  {
    id: 1,
    name: "2026 秋",
    is_active: true,
    created_at: "2026-09-01T00:00:00Z",
    student_count: 2,
    classes: [
      { id: 11, term_id: 1, name: "国贸1班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 2 },
      { id: 12, term_id: 1, name: "国贸2班", is_active: true, created_at: "2026-09-01T00:00:00Z", student_count: 0 },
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

describe("matchesStudentStatus parity with summarizeStudents", () => {
  test("classifies all 7 statuses consistently with backend and summary buckets", () => {
    const cohort = [
      makeRow(1), // not_started
      makeRow(2, { last_valid_activity: "2026-10-01T08:00:00Z" }), // 0 steps with valid activity -> in_progress
      makeRow(3, { verified_completed_count: 4, verified_completed_steps: [1, 2, 3, 4] }), // in_progress
      makeRow(4, { verified_completed_count: 14, report_state: "draft", report_outdated: true }), // in_progress + draft, NOT outdated
      makeRow(5, { verified_completed_count: 15, report_state: "pending", report_outdated: true }), // pending + outdated
      makeRow(6, { verified_completed_count: 15, report_state: "graded", score: 88, report_outdated: false }), // graded
    ];
    const summary = summarizeStudents(cohort);
    expect(cohort.filter((s) => matchesStudentStatus(s, "all")).map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "not_started")).map((s) => s.id)).toEqual([1]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "in_progress")).map((s) => s.id)).toEqual([2, 3, 4]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "draft")).map((s) => s.id)).toEqual([4]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "pending")).map((s) => s.id)).toEqual([5]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "graded")).map((s) => s.id)).toEqual([6]);
    expect(cohort.filter((s) => matchesStudentStatus(s, "outdated")).map((s) => s.id)).toEqual([5]);

    expect(cohort.filter((s) => matchesStudentStatus(s, "not_started")).length).toBe(summary.notStarted);
    expect(cohort.filter((s) => matchesStudentStatus(s, "in_progress")).length).toBe(summary.inProgress);
    expect(cohort.filter((s) => matchesStudentStatus(s, "pending")).length).toBe(summary.pending);
    expect(cohort.filter((s) => matchesStudentStatus(s, "graded")).length).toBe(summary.graded);
  });
});

describe("StudentsTab Phase D upgrades", () => {
  const rows: StudentRow[] = [
    makeRow(1, { display_name: "甲同学", verified_completed_count: 0, verified_completed_steps: [] }),
    makeRow(2, { display_name: "乙同学", verified_completed_count: 10, verified_completed_steps: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], report_state: "draft" }),
    makeRow(3, {
      display_name: "丙同学",
      verified_completed_count: 15,
      verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1),
      report_state: "pending",
      report_outdated: true,
      enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
    }),
    makeRow(4, {
      display_name: "丁同学",
      verified_completed_count: 15,
      verified_completed_steps: Array.from({ length: 15 }, (_, i) => i + 1),
      report_state: "graded",
      score: 91,
      enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
    }),
  ];

  test("summary pills filter rows while preserving pre-filter counts, and CSV export sends active filters", async () => {
    const originalCreateUrl = URL.createObjectURL;
    const originalRevokeUrl = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let downloaded = "";
    URL.createObjectURL = () => "blob:students-csv";
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloaded = this.download; };

    const exportSpy = spyOn(api.classroom, "exportStudentsCsv").mockResolvedValue({
      blob: new Blob(["\uFEFFcsv"], { type: "text/csv" }),
      filename: "students-filtered.csv",
    });
    const spies = [
      exportSpy,
      spyOn(api.classroom, "students").mockResolvedValue({ students: rows }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];

    try {
      render(<StudentsTab />);
      await screen.findByText("甲同学");

      // Conditional pills appear for draft (1) and outdated (1)
      expect(screen.getByRole("button", { name: /草稿（未提交）\s*1/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /改过记录未重交\s*1/ })).toBeTruthy();

      // Click 待评阅 filter -> narrows to 丙同学 while sibling counts stay computed over all 4 rows
      const pendingBtn = screen.getByRole("button", { name: /已提交待评阅\s*1/ });
      fireEvent.click(pendingBtn);
      expect(pendingBtn.getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByText("甲同学")).toBeNull();
      expect(screen.getByText("丙同学")).toBeTruthy();
      expect(screen.getByRole("button", { name: /共\s*4 人/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /已评阅\s*1/ })).toBeTruthy();

      // Export CSV sends active status filter
      fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
      await waitFor(() => expect(exportSpy).toHaveBeenCalledWith({
        term_id: null,
        class_id: null,
        q: "",
        status: "pending",
        step_missing: null,
      }));
      expect(downloaded).toBe("students-filtered.csv");

      // Clicking active pill again toggles back to all
      fireEvent.click(pendingBtn);
      expect(screen.getByText("甲同学")).toBeTruthy();
      expect(screen.getByText("丁同学")).toBeTruthy();
    } finally {
      URL.createObjectURL = originalCreateUrl;
      URL.revokeObjectURL = originalRevokeUrl;
      HTMLAnchorElement.prototype.click = originalClick;
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("stepMissing filter banner filters rows and clears cleanly; progress cell opens StudentProgressModal", async () => {
    const progressDetail: StudentProgressDetail = {
      quiz_revision: 1,
      student: {
        id: 2, username: "s2", display_name: "乙同学", student_no: "2026002",
        demo_seed: false, created_at: "2026-09-01T00:00:00Z",
        enrollments: [], last_valid_activity: null, last_login_at: null,
      },
      summary: {
        verified_completed_count: 10, verified_total_steps: 15,
        quiz_passed_count: 10, quiz_total_steps: 14,
        material_ready_count: 8, material_total_steps: 14,
        analysis_ready_count: 0, analysis_total_fields: 3, report_ready: false,
      },
      report: {
        state: "draft", score: null, feedback: "", graded_by: null, grader_name: null,
        generated_at: "2026-10-01T00:00:00Z", submitted_at: null, graded_at: null, report_outdated: false,
      },
      steps: [],
      reflection: [],
    };

    const progressSpy = spyOn(api.classroom, "studentProgress").mockResolvedValue(progressDetail);
    const spies = [
      progressSpy,
      spyOn(api.classroom, "students").mockResolvedValue({ students: rows }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];

    function Harness() {
      const viewState = useStudentListView();
      const [, setView] = viewState;
      return (
        <>
          <button type="button" onClick={() => setView((c) => ({ ...c, stepMissing: 11 }))}>set-step-11</button>
          <StudentsTab viewState={viewState} />
        </>
      );
    }

    try {
      render(<Harness />);
      await screen.findByText("乙同学");
      fireEvent.click(screen.getByRole("button", { name: "set-step-11" }));
      expect(screen.getByText("筛选：未完成步骤 11（共 2 人）")).toBeTruthy();
      expect(screen.getByText("甲同学")).toBeTruthy();
      expect(screen.getByText("乙同学")).toBeTruthy();
      expect(screen.queryByText("丙同学")).toBeNull();

      // Click progress drill-down button on 乙同学
      fireEvent.click(screen.getByRole("button", { name: "查看学习明细：乙同学（s2），已完成 10/15 步" }));
      expect(await screen.findByText("乙同学（s2）· 学习明细")).toBeTruthy();
      expect(progressSpy).toHaveBeenCalledWith(2);
      fireEvent.click(within(screen.getByRole("dialog")).getByText("关闭"));
      expect(screen.queryByText("乙同学（s2）· 学习明细")).toBeNull();

      // Clear step filter
      fireEvent.click(screen.getByRole("button", { name: "清除步骤筛选 ×" }));
      expect(screen.queryByText(/筛选：未完成步骤/)).toBeNull();
      expect(screen.getByText("丙同学")).toBeTruthy();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("toggleable 批量分班 hides checkboxes by default, submits batchEnrollment, and exits selection mode", async () => {
    const batchSpy = spyOn(api.classroom, "batchEnrollment").mockResolvedValue({
      term_id: 1,
      class_id: 12,
      requested: 2,
      updated: 2,
      unchanged: 0,
    });
    const spies = [
      batchSpy,
      spyOn(api.classroom, "students").mockResolvedValue({ students: rows }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];
    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push(String((event as CustomEvent<{ message: string }>).detail.message));
    window.addEventListener("gvcsim-toast", onToast);

    try {
      render(<StudentsTab />);
      await screen.findByText("甲同学");

      // Off by default: zero checkboxes rendered
      expect(screen.queryByRole("checkbox")).toBeNull();

      // Enter batch selection mode
      fireEvent.click(screen.getByRole("button", { name: "批量分班" }));
      expect(screen.getByRole("region", { name: "批量分班操作栏" })).toBeTruthy();
      expect((screen.getByRole("button", { name: "批量调整班级" }) as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(screen.getByLabelText("选择学生：甲同学（s1）"));
      fireEvent.click(screen.getByLabelText("选择学生：乙同学（s2）"));
      expect((screen.getByRole("button", { name: "批量调整班级" }) as HTMLButtonElement).disabled).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "批量调整班级" }));
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain("批量调整班级（已选 2 人）");
      fireEvent.change(within(dialog).getByLabelText("目标班级"), { target: { value: "12" } });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "确认调整" }));
      });

      expect(batchSpy).toHaveBeenCalledWith({ account_ids: [1, 2], term_id: 1, class_id: 12 });
      expect(toasts).toContain("已将 2 名学生分到“2026 秋 · 国贸2班”");
      // Exited batch selection mode on success
      expect(screen.queryByRole("checkbox")).toBeNull();
    } finally {
      window.removeEventListener("gvcsim-toast", onToast);
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("BatchEnrollmentModal restricts archived semesters to unassigning only", () => {
    render(
      <BatchEnrollmentModal
        accountIds={[1, 2]}
        semesters={semesters}
        initialSemesterId={2}
        onClose={() => {}}
        onSubmit={async () => {}}
      />,
    );
    expect(screen.getByText("该学期已归档，只能批量移出班级，不能分入学生。")).toBeTruthy();
    const classSelect = screen.getByLabelText("目标班级") as HTMLSelectElement;
    expect(classSelect.options.length).toBe(1);
    expect(classSelect.options[0].textContent).toBe("移出该学期班级（不分班）");
  });

  test("stepMissing banner omits count while student data is loading so it never flashes 共 0 人", async () => {
    let resolveStudents!: (value: { students: StudentRow[] }) => void;
    const spies = [
      spyOn(api.classroom, "students").mockReturnValue(new Promise((resolve) => { resolveStudents = resolve; })),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];

    function LoadingHarness() {
      const viewState = useStudentListView();
      const [view, setView] = viewState;
      return (
        <>
          {view.stepMissing == null && (
            <button type="button" onClick={() => setView((c) => ({ ...c, stepMissing: 11 }))}>set-step-11</button>
          )}
          <StudentsTab viewState={viewState} />
        </>
      );
    }

    try {
      render(<LoadingHarness />);
      fireEvent.click(screen.getByRole("button", { name: "set-step-11" }));
      const banner = screen.getByText("筛选：未完成步骤 11");
      expect(banner.textContent).toBe("筛选：未完成步骤 11");
      expect(banner.textContent).not.toContain("共 0 人");
      await act(async () => { resolveStudents({ students: rows }); });
      expect(await screen.findByText("筛选：未完成步骤 11（共 2 人）")).toBeTruthy();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("prunes invisible selectedIds on filter change so selecting 200 students never blocks row #201", async () => {
    const bigCohort = Array.from({ length: 205 }, (_, idx) => makeRow(idx + 1, {
      username: `u${idx + 1}`,
      display_name: `批量学生${idx + 1}`,
      enrollments: [{
        term_id: 1,
        term_name: "2026 秋",
        class_id: idx < 200 ? 11 : 12,
        class_name: idx < 200 ? "国贸1班" : "国贸2班",
      }],
    }));
    const spies = [
      spyOn(api.classroom, "students").mockResolvedValue({ students: bigCohort }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];
    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push(String((event as CustomEvent<{ message: string }>).detail.message));
    window.addEventListener("gvcsim-toast", onToast);

    try {
      render(<StudentsTab />);
      await screen.findByText("批量学生1");
      fireEvent.click(screen.getByRole("button", { name: "批量分班" }));
      fireEvent.click(screen.getByRole("button", { name: "全选当前列表（前 200 人）" }));
      expect(screen.getByRole("region", { name: "批量分班操作栏" }).textContent).toContain("已选 200 名学生");

      toasts.length = 0;
      fireEvent.change(screen.getByLabelText("筛选学期"), { target: { value: "1" } });
      fireEvent.change(screen.getByLabelText("筛选班级"), { target: { value: "12" } });
      await waitFor(() => expect(screen.getByRole("region", { name: "批量分班操作栏" }).textContent).toContain("已选 0 名学生（当前列表 5 人）"));

      const checkbox201 = screen.getByLabelText("选择学生：批量学生201（u201）") as HTMLInputElement;
      fireEvent.click(checkbox201);
      expect(checkbox201.checked).toBe(true);
      expect(toasts).toEqual([]);
      expect(screen.getByRole("region", { name: "批量分班操作栏" }).textContent).toContain("已选 1 名学生");

      // Clearing class filter does not resurrect the pruned 200 hidden selections
      fireEvent.change(screen.getByLabelText("筛选班级"), { target: { value: "" } });
      await waitFor(() => expect(screen.getByRole("region", { name: "批量分班操作栏" }).textContent).toContain("已选 1 名学生（当前列表 205 人）"));
    } finally {
      window.removeEventListener("gvcsim-toast", onToast);
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("truncates search input to 200 Unicode code points and clears exportError on filter change or refresh", async () => {
    const exportSpy = spyOn(api.classroom, "exportStudentsCsv").mockRejectedValue(new Error("CSV 导出失败"));
    const spies = [
      exportSpy,
      spyOn(api.classroom, "students").mockResolvedValue({ students: rows }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];
    try {
      render(<StudentsTab />);
      await screen.findByText("甲同学");

      fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
      expect((await screen.findByRole("alert")).textContent).toContain("CSV 导出失败");

      // Search input slices at 200 Unicode code points (preserving astral pairs) and clears exportError
      const search = screen.getByRole("textbox", { name: "搜索" }) as HTMLInputElement;
      fireEvent.change(search, { target: { value: "😀".repeat(205) } });
      expect([...search.value].length).toBe(200);
      expect(search.value).toBe("😀".repeat(200));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

      // Clear search, trigger exportError again, and verify 刷新列表 clears it
      fireEvent.change(search, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
      expect(await screen.findByRole("alert")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "刷新列表" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
