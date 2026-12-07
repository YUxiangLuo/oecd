import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { api } from "../api";
import type { AcademicSemester, StudentProgressDetail, StudentRow } from "../types";
import { StudentProgressModal } from "./student-progress-modal";

afterEach(cleanup);

const studentRow: StudentRow = {
  id: 42,
  username: "stu42",
  display_name: "陈同学",
  student_no: "2026042",
  demo_seed: false,
  last_login_at: "2026-10-08T10:00:00Z",
  created_at: "2026-09-01T00:00:00Z",
  report_state: null,
  report_outdated: false,
  score: null,
  submitted_at: null,
  verified_completed_count: 3,
  verified_total_steps: 15,
  verified_completed_steps: [1, 2, 11],
  completion_missing: [],
  last_valid_activity: "2026-10-09T14:30:00Z",
  enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "国贸1班" }],
};

const semesters: AcademicSemester[] = [
  {
    id: 1,
    name: "2026 秋",
    is_active: true,
    created_at: "2026-09-01T00:00:00Z",
    student_count: 1,
    classes: [
      { id: 11, term_id: 1, name: "国贸1班", is_active: false, created_at: "2026-09-01T00:00:00Z", student_count: 1 },
    ],
  },
];

function makeDetail(overrides: Partial<StudentProgressDetail> = {}): StudentProgressDetail {
  return {
    quiz_revision: 1,
    student: {
      id: 42,
      username: "stu42",
      display_name: "陈同学",
      student_no: "2026042",
      demo_seed: false,
      created_at: "2026-09-01T00:00:00Z",
      enrollments: studentRow.enrollments,
      last_valid_activity: "2026-10-09T14:30:00Z",
      last_login_at: "2026-10-08T10:00:00Z",
    },
    summary: {
      verified_completed_count: 3,
      verified_total_steps: 15,
      quiz_passed_count: 3,
      quiz_total_steps: 14,
      material_ready_count: 2,
      material_total_steps: 14,
      analysis_ready_count: 1,
      analysis_total_fields: 3,
      report_ready: false,
    },
    report: {
      state: null,
      score: null,
      feedback: "",
      graded_by: null,
      grader_name: null,
      generated_at: null,
      submitted_at: null,
      graded_at: null,
      report_outdated: false,
    },
    steps: [
      {
        step: 1,
        stage: 1,
        stage_name: "数据接入",
        title: "OECD ICIO 数据浏览",
        complete: true,
        quiz_passed: true,
        material_ready: true,
        material_summary: "已加载 2020 年数据并浏览结构",
        countries: ["CHN", "USA"],
        country_labels: ["中国（CHN）", "美国（USA）"],
        custom_model: null,
        quiz_missing: [],
        material_missing: [],
      },
      {
        step: 11,
        stage: 4,
        stage_name: "关税回归",
        title: "贸易流回归",
        complete: true,
        quiz_passed: true,
        material_ready: false,
        material_summary: "基准回归已完成",
        countries: [],
        country_labels: [],
        custom_model: {
          name: "无汇率对照",
          baseline: "trade_forward",
          baseline_label: "前向参与度",
          specification: "不含汇率控制",
        },
        quiz_missing: [],
        material_missing: ["尚未保存选做模型对比结论"],
      },
      {
        step: 15,
        stage: 5,
        stage_name: "实验报告",
        title: "生成实验报告",
        complete: false,
        quiz_passed: false,
        material_ready: false,
        material_summary: "3 项原创分析已达标 1/3",
        countries: [],
        country_labels: [],
        custom_model: null,
        quiz_missing: [],
        material_missing: ["证据解读不足 80 字"],
      },
    ],
    reflection: [
      { key: "research_question", label: "研究问题", length: 65, min_length: 40, max_length: 4000, ready: true, preview: "美国关税冲击如何影响中国中间品出口？" },
      { key: "evidence_interpretation", label: "证据解读", length: 20, min_length: 80, max_length: 4000, ready: false, preview: "初步结果看前向参与度下降" },
      { key: "limitations", label: "边界与局限", length: 0, min_length: 40, max_length: 4000, ready: false, preview: "" },
    ],
    ...overrides,
  };
}

test("displays pre-submission 15-step breakdown, custom models, country tags, and reflection counts without report jump", async () => {
  const spy = spyOn(api.classroom, "studentProgress").mockResolvedValue(makeDetail());
  const onClose = mock(() => {});
  const onOpenReport = mock(() => {});
  try {
    render(
      <StudentProgressModal
        student={studentRow}
        semesters={semesters}
        refreshNotice={<p role="note">保留提示</p>}
        onClose={onClose}
        onOpenReport={onOpenReport}
      />,
    );
    expect(await screen.findByText("陈同学（stu42）· 学习明细")).toBeTruthy();
    expect(screen.getByText("保留提示")).toBeTruthy();
    expect(screen.getByText("2026 秋 · 国贸1班（已归档）")).toBeTruthy();
    expect(screen.getByText("仍有缺项")).toBeTruthy();
    expect(screen.getByText("3/15")).toBeTruthy();
    expect(screen.getByText("3/14")).toBeTruthy();
    expect(screen.getByText("2/14")).toBeTruthy();
    expect(screen.getByText("1/3")).toBeTruthy();
    expect(screen.getByText("中国（CHN）")).toBeTruthy();
    expect(screen.getByText(/无汇率对照（Y：前向参与度 · 不含汇率控制）/)).toBeTruthy();
    expect(screen.getByText("材料：尚未保存选做模型对比结论")).toBeTruthy();
    expect(screen.getByText("分析：证据解读不足 80 字")).toBeTruthy();
    expect(screen.getByText("65 / 最低 40 字")).toBeTruthy();
    expect(screen.getByText("尚未填写")).toBeTruthy();
    // Scrollable reflection previews are keyboard-focusable named regions (WCAG scrollable-region-focusable)
    const rqRegion = screen.getByRole("region", { name: "研究问题内容预览" });
    expect(rqRegion.tabIndex).toBe(0);
    expect(rqRegion.className).toContain("progress-reflection-preview");
    expect(rqRegion.textContent).toBe("美国关税冲击如何影响中国中间品出口？");
    expect(screen.getByRole("region", { name: "证据解读内容预览" }).tabIndex).toBe(0);
    expect(screen.queryByRole("region", { name: "边界与局限内容预览" })).toBeNull();
    // Pre-submission student has no jump-to-grading button
    expect(screen.queryByRole("button", { name: "去评阅报告" })).toBeNull();
    expect(spy).toHaveBeenCalledWith(42);
  } finally {
    spy.mockRestore();
  }
});

test("shows 去评阅报告 for submitted/graded students and closes before opening the report", async () => {
  const detail = makeDetail({
    summary: {
      verified_completed_count: 15,
      verified_total_steps: 15,
      quiz_passed_count: 14,
      quiz_total_steps: 14,
      material_ready_count: 14,
      material_total_steps: 14,
      analysis_ready_count: 3,
      analysis_total_fields: 3,
      report_ready: true,
    },
    report: {
      state: "graded",
      score: 88,
      feedback: "分析到位",
      graded_by: "teacher",
      grader_name: "老师",
      generated_at: "2026-10-10T07:50:00Z",
      submitted_at: "2026-10-10T08:00:00Z",
      graded_at: "2026-10-10T09:00:00Z",
      report_outdated: true,
    },
  });
  const spy = spyOn(api.classroom, "studentProgress").mockResolvedValue(detail);
  const events: string[] = [];
  try {
    render(
      <StudentProgressModal
        student={{ ...studentRow, report_state: "graded", score: 88 }}
        semesters={semesters}
        onClose={() => events.push("close")}
        onOpenReport={(id) => events.push(`open:${id}`)}
      />,
    );
    expect(await screen.findByText("88 分")).toBeTruthy();
    expect(screen.getByText("提交后改过记录，未重交")).toBeTruthy();
    expect(screen.getByText("已满足")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "去评阅报告" }));
    expect(events).toEqual(["close", "open:42"]);
  } finally {
    spy.mockRestore();
  }
});

test("renders Chinese LoadFailure and retries when progress API fails", async () => {
  const spy = spyOn(api.classroom, "studentProgress").mockRejectedValueOnce(new TypeError("Failed to fetch"));
  try {
    render(<StudentProgressModal student={studentRow} semesters={semesters} onClose={() => {}} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("学习明细加载失败：网络连接中断");
    spy.mockResolvedValue(makeDetail());
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("步骤 15 原创分析字数核对")).toBeTruthy();
  } finally {
    spy.mockRestore();
  }
});

test("teacher.css overrides .data-table td nowrap for progress detail and step columns", async () => {
  const css = await Bun.file(new URL("../teacher.css", import.meta.url)).text();
  expect(css).toMatch(/\.progress-modal-table\s*\{[^}]*max-height:\s*min\(240px,\s*31vh\);/);
  expect(css).toMatch(/\.progress-modal-table\s+\.data-table\s+td\.progress-detail-col\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/);
  expect(css).toMatch(/\.progress-modal-table\s+\.data-table\s+td\.progress-step-col\s*\{[^}]*white-space:\s*normal;/);
});
