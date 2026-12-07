import { mockReports } from "./report-api-fixture";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, ApiError } from "../api";
import { TeacherWorkspace } from "../app-shell";
import type { StudentRow, TeacherReport } from "../types";
import { renderToStaticMarkup } from "react-dom/server";
import {
  appendFeedbackText, formatRubricBreakdown, GRADE_RUBRIC, GradeView, QUICK_FEEDBACK_CHIPS,
  RELOADED_OVER_REVIEW_NOTE, RELOADED_REVIEW_NOTE, REPORT_FILTER_LABELS, ReportRowAction,
  STALE_REVIEW_HINT, UNCHANGED_REVIEW_HINT, reportRowAction, reportsEmptyState,
  reviewPosition, OUTDATED_REPORT_NOTE, OUTDATED_REPORT_LABEL,
} from "./reports";

afterEach(cleanup);

const report: TeacherReport = {
  account_id: 7,
  username: "student",
  display_name: "学生",
  student_no: "S-1",
  enrollments: [],
  markdown: "# report",
  provenance: {
    release_id: "a".repeat(32),
    session_version: "experiment-session-simple-v4",
    generated_at: "2026-08-13T00:00:00Z",
    years: [2020],
    session_fingerprint: "fingerprint",
    runs: [],
    custom_results: [], review: { research_question: "", evidence_interpretation: "", limitations: "", evidence: [], results: [], custom_models: [] },
  },
  state: "graded",
  score: 90,
  feedback: "旧评语",
  graded_by: "teacher",
  generated_at: "2026-08-13T00:00:00Z",
  updated_at: "2026-08-13T00:00:00Z",
  submitted_at: "2026-08-13T00:01:00Z",
  graded_at: "2026-08-13T00:02:00Z",
};

describe("report list action names", () => {
  test("row accessible names contain the visible verb and stay off the filter labels", () => {
    const pending = reportRowAction({ state: "pending", display_name: "深度测试主学生" });
    const graded = reportRowAction({ state: "graded", display_name: "深度测试主学生" });
    expect(pending.visible).toBe("评阅报告");
    expect(pending.accessible).toBe("评阅报告：深度测试主学生");
    expect(pending.accessible.includes(pending.visible)).toBe(true);
    expect(graded.visible).toBe("查看或修改评分");
    expect(graded.accessible).toBe("查看或修改评分：深度测试主学生");
    expect(graded.accessible.includes(graded.visible)).toBe(true);
    for (const label of Object.values(REPORT_FILTER_LABELS)) {
      expect(label.includes(pending.visible)).toBe(false);
      expect(label.includes(graded.visible)).toBe(false);
    }
  });

  test("renders the student-specific accessible name on the row button", () => {
    const html = renderToStaticMarkup(
      <ReportRowAction report={{ state: "pending", display_name: "深度测试主学生" }} onOpen={() => {}} />,
    );
    expect(html).toContain("aria-label=\"评阅报告：深度测试主学生\"");
    expect(html).toContain("评阅报告");
    expect(html).not.toContain(">评阅<");
  });
});

describe("stale teacher report recovery", () => {
  test("guards workspace navigation, password changes, logout and unload without losing a cancelled draft", async () => {
    const pendingReport = { ...report, state: "pending" as const };
    const spies = [
      mockReports([pendingReport]),
      spyOn(api.classroom, "reportDetail").mockResolvedValue(pendingReport),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    const logout = mock(() => {});
    const password = mock(() => {});
    let rejectSave!: (error: Error) => void;
    const grade = spyOn(api.classroom, "grade").mockReturnValue(new Promise((_resolve, reject) => { rejectSave = reject; }));
    try {
      render(<TeacherWorkspace user={{ username: "teacher", name: "老师", role: "teacher" }} meta={null}
        showPasswordChange={false} onRequestPasswordChange={password} onClosePasswordChange={() => {}}
        onPasswordChanged={() => {}} onLogout={logout} />);
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生" }));
      const feedback = await screen.findByRole("textbox", { name: "评语（选填）" });
      fireEvent.change(feedback, { target: { value: "不能丢失的评语" } });
      for (const name of [/学生与进度 账号/, /^修改密码$/, /^退出登录$/]) {
        fireEvent.click(screen.getByRole("button", { name }));
        expect((feedback as HTMLTextAreaElement).value).toBe("不能丢失的评语");
      }
      expect(confirm).toHaveBeenCalledTimes(3);
      expect(logout).not.toHaveBeenCalled();
      expect(password).not.toHaveBeenCalled();
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
      // Opening (then cancelling) password editing must not clear the review guard.
      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
      expect(password).toHaveBeenCalledTimes(1);
      confirm.mockReturnValue(false);
      fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
      expect(logout).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      const promptsBeforeSaving = confirm.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: /学生与进度 账号/ }));
      fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
      expect(confirm.mock.calls.length).toBe(promptsBeforeSaving);
      expect(logout).not.toHaveBeenCalled();
      expect((feedback as HTMLTextAreaElement).disabled).toBe(true);
      await act(async () => { rejectSave(new Error("保存失败")); });
      expect((feedback as HTMLTextAreaElement).value).toBe("不能丢失的评语");
      expect((feedback as HTMLTextAreaElement).disabled).toBe(false);
      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: /学生与进度 账号/ }));
      expect(screen.queryByRole("spinbutton")).toBeNull();
      const cleanUnload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(cleanUnload);
      expect(cleanUnload.defaultPrevented).toBe(false);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      confirm.mockRestore();
      grade.mockRestore();
    }
  });

  test("prompts for score or feedback edits, but not after reverting to the originals", () => {
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    const back = mock(() => {});
    try {
      render(<GradeView data={report} grader="teacher" onBack={back} onReload={() => {}} />);
      const score = screen.getByRole("spinbutton");
      const feedback = screen.getByRole("textbox");
      const leave = screen.getByRole("button", { name: "← 返回列表" });

      fireEvent.change(feedback, { target: { value: "仅修改评语" } });
      fireEvent.click(leave);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(back).not.toHaveBeenCalled();

      confirm.mockReturnValue(true);
      fireEvent.click(leave);
      expect(back).toHaveBeenCalledWith(false);

      back.mockClear();
      confirm.mockClear();
      fireEvent.change(feedback, { target: { value: report.feedback } });
      fireEvent.change(score, { target: { value: "91" } });
      fireEvent.change(score, { target: { value: String(report.score) } });
      fireEvent.click(leave);
      expect(confirm).not.toHaveBeenCalled();
      expect(back).toHaveBeenCalledWith(false);
    } finally {
      confirm.mockRestore();
    }
  });

  test("locks the submitted draft while saving and retains it after a network failure", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, fail) => { reject = fail; });
    const grade = spyOn(api.classroom, "grade").mockReturnValue(pending);
    const backs: boolean[] = [];
    try {
      render(<GradeView data={report} grader="teacher" onBack={(changed) => backs.push(changed)} onReload={() => {}} />);
      const score = screen.getByRole("spinbutton") as HTMLInputElement;
      const feedback = screen.getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(score, { target: { value: "95" } });
      fireEvent.change(feedback, { target: { value: "本次未保存的评语" } });
      fireEvent.click(screen.getByRole("button", { name: "更新评阅" }));
      expect(score.disabled).toBe(true);
      expect(feedback.disabled).toBe(true);
      expect((screen.getByRole("button", { name: "← 返回列表" }) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => { reject(new Error("网络中断")); });
      expect((await screen.findByRole("alert")).textContent).toContain("网络中断");
      expect(score.disabled).toBe(false);
      expect(feedback.disabled).toBe(false);
      expect(score.value).toBe("95");
      expect(feedback.value).toBe("本次未保存的评语");
      expect(backs).toEqual([]);
      grade.mockResolvedValue({ ...report, score: 95, feedback: feedback.value });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "更新评阅" })); });
      expect(grade).toHaveBeenLastCalledWith(report.account_id, 95, "本次未保存的评语", report.updated_at);
      expect(backs).toEqual([true]);
    } finally {
      grade.mockRestore();
    }
  });

  test("announces a 409 and offers an explicit latest-report reload", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ detail: "老师甲刚把这份报告评为 84 分" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
    const reloads: unknown[] = [];
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    try {
      render(<GradeView data={report} grader="teacher" onBack={() => {}} onReload={(draft) => { reloads.push(draft); }} />);
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "77" } });
      const update = screen.getByRole("button", { name: "更新评阅" }) as HTMLButtonElement;
      fireEvent.click(update);

      const alert = await screen.findByRole("alert");
      // One message: the cause from the server, then what to do.
      expect(alert.textContent).toBe(`没有保存：老师甲刚把这份报告评为 84 分。${STALE_REVIEW_HINT}`);
      expect(document.querySelectorAll(".error-box")).toHaveLength(1);
      const reload = screen.getByRole("button", { name: "载入最新报告" });
      expect(reload.getAttribute("aria-describedby")).toBeTruthy();
      expect(document.getElementById(reload.getAttribute("aria-describedby")!)).toBe(alert);
      expect(update.disabled).toBe(true);
      fireEvent.click(reload);
      // Nothing is lost on reload, so there is no "leave" confirmation; the typed draft goes along.
      expect(confirm).not.toHaveBeenCalled();
      expect(reloads).toEqual([{ score: "77", feedback: report.feedback }]);
    } finally {
      globalThis.fetch = originalFetch;
      confirm.mockRestore();
    }
  });

  test("keeps the 409 conflict banner mounted with valid aria-describedby across edits, and resets transient state on revision change", async () => {
    const grade = spyOn(api.classroom, "grade").mockRejectedValue(new ApiError(409, "另一位教师已修改评分", "409"));
    const discarded = mock(() => {});
    try {
      const elsewhereReport: TeacherReport = { ...report, score: 70, feedback: "服务器上已有评语", updated_at: "2026-08-14T00:00:00Z" };
      const view = render(
        <GradeView
          data={elsewhereReport}
          grader="teacher"
          initialDraft={{ score: "88", feedback: "本地草稿评语" }}
          onDiscardDraft={discarded}
          onBack={() => {}}
          onReload={() => {}}
        />,
      );
      const feedbackRegion = screen.getByRole("region", { name: "服务器上当前的评语" });
      expect(feedbackRegion.tabIndex).toBe(0);
      expect(feedbackRegion.className).toContain("grade-current-feedback");

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "更新评阅" }));
      });
      const expectedBanner = `没有保存：另一位教师已修改评分。${STALE_REVIEW_HINT}`;
      const assertConflictBannerMounted = () => {
        const alert = screen.getByRole("alert");
        expect(alert.textContent).toBe(expectedBanner);
        const reload = screen.getByRole("button", { name: "载入最新报告" });
        const describedBy = reload.getAttribute("aria-describedby");
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy!)?.textContent).toBe(expectedBanner);
        expect((screen.getByRole("button", { name: "更新评阅" }) as HTMLButtonElement).disabled).toBe(true);
      };
      assertConflictBannerMounted();

      // Editing score, feedback, chips, rubric, or clicking 改用这份评阅 must NOT hide the conflict banner or leave dangling aria-describedby
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "85" } });
      assertConflictBannerMounted();
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "继续补充评语" } });
      assertConflictBannerMounted();
      fireEvent.click(screen.getByRole("button", { name: `+ ${QUICK_FEEDBACK_CHIPS[0].label}` }));
      assertConflictBannerMounted();
      fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 24 分" }));
      assertConflictBannerMounted();
      fireEvent.click(screen.getByRole("button", { name: "改用这份评阅" }));
      expect(discarded).toHaveBeenCalledTimes(1);
      assertConflictBannerMounted();

      // Switching to a newer revision or another report resets stale, conflictError, adoptedReview, and subscores
      view.rerender(
        <GradeView
          data={{ ...elsewhereReport, updated_at: "2026-08-15T00:00:00Z", score: 75, feedback: "最新版评语" }}
          grader="teacher"
          onBack={() => {}}
          onReload={() => {}}
        />,
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "载入最新报告" })).toBeNull();
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("75");
    } finally {
      grade.mockRestore();
    }
  });
});

describe("teacher review flow", () => {
  const pendingReport = { ...report, state: "pending" as const, score: null, feedback: "" };

  function renderReports() {
    return render(<TeacherWorkspace user={{ username: "teacher", name: "老师", role: "teacher" }} meta={null}
      showPasswordChange={false} onRequestPasswordChange={() => {}} onClosePasswordChange={() => {}}
      onPasswordChanged={() => {}} onLogout={() => {}} />);
  }

  test("outdated records are secondary context in the list and review, not a grading lock", async () => {
    const outdated = { ...pendingReport, report_outdated: true };
    const reports = mockReports([pendingReport]);
    const grade = spyOn(api.classroom, "grade").mockResolvedValue({ ...outdated, state: "graded" });
    const spies = [reports, grade,
      spyOn(api.classroom, "reportDetail").mockResolvedValue(outdated),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      await screen.findByRole("button", { name: "评阅报告：学生" });
      expect(screen.queryByText(OUTDATED_REPORT_LABEL)).toBeNull();
      reports.setRows([outdated]);
      fireEvent.click(screen.getByRole("button", { name: "刷新列表" }));
      expect((await screen.findByText(OUTDATED_REPORT_LABEL)).title).toBe(OUTDATED_REPORT_NOTE);
      fireEvent.click(screen.getByRole("button", { name: "评阅报告：学生" }));
      await screen.findByRole("spinbutton");
      expect(screen.getByText(OUTDATED_REPORT_NOTE).className).toBe("muted review-outdated-note");
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "88" } });
      fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      await screen.findByRole("button", { name: "评阅报告：学生" });
      expect(screen.queryByRole("spinbutton")).toBeNull();
      reports.setRows([{ ...pendingReport, report_outdated: false }]);
      fireEvent.click(screen.getByRole("button", { name: "刷新列表" }));
      await waitFor(() => expect(screen.queryAllByText(OUTDATED_REPORT_LABEL).length).toBe(0));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("a 409 reload keeps the typed score and feedback and says so", async () => {
    const newer = { ...pendingReport, markdown: "# newer", updated_at: "2026-08-14T00:00:00Z" };
    const detail = spyOn(api.classroom, "reportDetail").mockResolvedValueOnce(pendingReport).mockResolvedValue(newer);
    const spies = [
      mockReports([pendingReport]),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
      spyOn(api.classroom, "grade").mockRejectedValue(new ApiError(409, "学生刚重新提交了报告", "409")),
      detail,
    ];
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生" }));
      fireEvent.change(await screen.findByRole("spinbutton"), { target: { value: "88" } });
      fireEvent.change(screen.getByRole("textbox", { name: "评语（选填）" }), { target: { value: "保留的评语" } });
      fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      fireEvent.click(await screen.findByRole("button", { name: "载入最新报告" }));
      const note = await screen.findByText(RELOADED_REVIEW_NOTE);
      expect(confirm).not.toHaveBeenCalled();
      expect(detail).toHaveBeenCalledTimes(2);
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("88");
      expect((screen.getByRole("textbox", { name: "评语（选填）" }) as HTMLTextAreaElement).value).toBe("保留的评语");
      await waitFor(() => expect(document.activeElement).toBe(note));
      // Still an unsaved draft against the newer report: leaving asks.
      fireEvent.click(screen.getByRole("button", { name: "← 返回列表" }));
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      confirm.mockRestore();
    }
  });

  test("a 409 reload over a review saved elsewhere shows that review beside the kept draft, and can take it", async () => {
    const elsewhere = { ...pendingReport, state: "graded" as const, score: 70, feedback: "另一窗口的评语\n第二行", updated_at: "2026-08-14T00:00:00Z" };
    const detail = spyOn(api.classroom, "reportDetail").mockResolvedValueOnce(pendingReport).mockResolvedValue(elsewhere);
    const spies = [
      mockReports([pendingReport]),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
      spyOn(api.classroom, "grade").mockRejectedValue(new ApiError(409, "你在另一个窗口已把这份报告评为 70 分", "409")),
      detail,
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生" }));
      fireEvent.change(await screen.findByRole("spinbutton"), { target: { value: "88" } });
      fireEvent.change(screen.getByRole("textbox", { name: "评语（选填）" }), { target: { value: "本页的评语" } });
      fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      fireEvent.click(await screen.findByRole("button", { name: "载入最新报告" }));
      await screen.findByText(RELOADED_OVER_REVIEW_NOTE);
      const current = screen.getByRole("group", { name: "服务器上当前的评阅" });
      expect(current.textContent).toContain("服务器上当前的评阅：70 分");
      expect(current.querySelector(".grade-current-feedback")?.textContent).toBe("另一窗口的评语\n第二行");
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("88");
      fireEvent.click(screen.getByRole("button", { name: "改用这份评阅" }));
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("70");
      expect((screen.getByRole("textbox", { name: "评语（选填）" }) as HTMLTextAreaElement).value).toBe("另一窗口的评语\n第二行");
      expect(screen.queryByText(RELOADED_OVER_REVIEW_NOTE)).toBeNull();
      expect(screen.queryByRole("group", { name: "服务器上当前的评阅" })).toBeNull();
      expect(screen.queryByRole("button", { name: "改用这份评阅" })).toBeNull();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("focus goes to the student heading on open, the form via the skip link, and back to the list after saving", async () => {
    const graded = { ...pendingReport, state: "graded" as const, score: 90 };
    const reports = mockReports([pendingReport]);
    const spies = [
      reports,
      spyOn(api.classroom, "reportDetail").mockResolvedValue(pendingReport),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
      spyOn(api.classroom, "grade").mockImplementation(async () => {
        reports.setRows([graded]);
        return graded;
      }),
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生" }));
      const heading = await screen.findByRole("heading", { level: 3, name: "学生（student）" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      fireEvent.click(screen.getByRole("link", { name: "跳到评阅表单" }));
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: /评阅$/ }));

      // An invalid score is tied to its input and focus returns there.
      const score = screen.getByRole("spinbutton") as HTMLInputElement;
      fireEvent.change(score, { target: { value: "120" } });
      fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      const scoreError = screen.getByRole("alert");
      expect(scoreError.textContent).toBe("分数须为 0–100 的整数");
      expect(score.getAttribute("aria-invalid")).toBe("true");
      expect(score.getAttribute("aria-describedby")).toBe(scoreError.id);
      expect(document.activeElement).toBe(score);
      fireEvent.change(score, { target: { value: "90" } });
      expect(score.getAttribute("aria-invalid")).toBeNull();

      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "提交评阅" })); });
      // The report left 待评阅, so its row is gone: the list region gets focus instead of the page.
      const list = await screen.findByRole("region", { name: "报告提交列表，可横向滚动" });
      await waitFor(() => expect(document.activeElement).toBe(list));

      // Back to 全部: the row is there, open it and return without changes; focus lands on that row's button.
      fireEvent.click(screen.getByRole("button", { name: "全部" }));
      fireEvent.click(await screen.findByRole("button", { name: "查看或修改评分：学生" }));
      fireEvent.click(await screen.findByRole("button", { name: "← 返回列表" }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "查看或修改评分：学生" }));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("the list refreshes on request and when the window becomes visible again", async () => {
    const reports = mockReports([]);
    const spies = [
      reports,
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      await screen.findByText("还没有学生提交报告");
      reports.setRows([pendingReport]);
      fireEvent.click(screen.getByRole("button", { name: "刷新列表" }));
      expect(await screen.findByRole("button", { name: "评阅报告：学生" })).toBeTruthy();
      // The nav badge was refreshed too.
      await waitFor(() => expect(document.querySelector(".nav-badge")?.textContent).toBe("1"));

      reports.setRows([pendingReport, { ...pendingReport, account_id: 8, display_name: "新同学" }]);
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(await screen.findByRole("button", { name: "评阅报告：新同学" })).toBeTruthy();
      await waitFor(() => expect(document.querySelector(".nav-badge")?.textContent).toBe("2"));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("the 待评阅 count follows the term filter; the sidebar badge stays the global count and says so", async () => {
    const semesters = [
      { id: 1, name: "2026 秋", is_active: true, student_count: 1, created_at: "2026-09-01",
        classes: [{ id: 11, term_id: 1, name: "一班", is_active: true, student_count: 1, created_at: "2026-09-01" }] },
      { id: 2, name: "2027 春", is_active: true, student_count: 0, created_at: "2027-02-01", classes: [] },
    ];
    const autumn = { ...pendingReport, account_id: 8, display_name: "秋季学生", enrollments: [{ term_id: 1, term_name: "2026 秋", class_id: 11, class_name: "一班" }] };
    const spies = [
      mockReports([pendingReport, autumn]),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters }),
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      await screen.findByRole("button", { name: "评阅报告：秋季学生" });
      const pill = () => screen.getByRole("button", { name: /^待评阅/ }).querySelector(".seg-badge")?.textContent ?? null;
      expect(pill()).toBe("2");
      await waitFor(() => expect(document.querySelector(".nav-badge")?.textContent).toBe("2"));

      fireEvent.change(await screen.findByLabelText("筛选学期"), { target: { value: "1" } });
      await waitFor(() => expect(pill()).toBe("1"));
      fireEvent.change(screen.getByLabelText("筛选学期"), { target: { value: "2" } });
      await waitFor(() => expect(pill()).toBeNull());
      expect(screen.getByText("没有匹配的报告")).toBeTruthy();
      expect(screen.getByText("筛选范围外还有 2 份待评阅报告；请调整筛选条件或关键词")).toBeTruthy();
      // The sidebar keeps counting every pending report, and its name says it is not filtered.
      expect(document.querySelector(".nav-badge")?.textContent).toBe("2");
      const nav = screen.getByRole("button", { name: /报告评阅/, current: "page" });
      expect(nav.getAttribute("title")).toBe("报告评阅（全部学期、班级共 2 份待评阅）");
      expect(nav.textContent).toContain("全部学期、班级共 2 份待评阅");
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test("a failed list load reads as Chinese and can be retried", async () => {
    const reports = mockReports();
    reports.fail(new TypeError("Failed to fetch"));
    const spies = [
      reports,
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    try {
      renderReports();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("报告列表加载失败：网络连接中断");
      expect(alert.textContent).not.toContain("Failed to fetch");
      reports.setRows([]);
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(await screen.findByText("还没有学生提交报告")).toBeTruthy();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

test("an emptied 待评阅 list says the work is done instead of asking to change the filter", () => {
  expect(reportsEmptyState(0, "pending", false).title).toBe("还没有学生提交报告");
  expect(reportsEmptyState(3, "pending", false).title).toBe("暂无待评阅报告");
  expect(reportsEmptyState(3, "pending", true).title).toBe("没有匹配的报告");
});

test("the review header marks an archived class and the feedback counter ignores surrounding blanks", () => {
  const enrolled: TeacherReport = { ...report, enrollments: [{ term_id: 1, term_name: "秋季", class_id: 2, class_name: "一班" }] };
  const semesters = [{ id: 1, name: "秋季", is_active: true, student_count: 1, created_at: "2026-09-24",
    classes: [{ id: 2, term_id: 1, name: "一班", is_active: false, student_count: 1, created_at: "2026-09-24" }] }];
  const { container } = render(<GradeView data={enrolled} grader="teacher" semesters={semesters} onBack={() => {}} onReload={() => {}} />);
  expect(container.querySelector(".review-topbar")?.textContent).toContain("秋季 · 一班（已归档）");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "      " } });
  expect(container.querySelector(".grade-count")?.textContent).toBe("评语 0 / 4000 字");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  很好  " } });
  expect(container.querySelector(".grade-count")?.textContent).toBe("评语 2 / 4000 字");
});

test("the 评语 box comes before the rubric, so an open rubric never pushes it out of the panel", () => {
  const { container } = render(<GradeView data={report} grader="teacher" onBack={() => {}} onReload={() => {}} />);
  const textarea = container.querySelector(".grade-panel-body textarea")!;
  const rubric = container.querySelector(".grade-panel-body .grade-rubric")!;
  expect(textarea.compareDocumentPosition(rubric) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(textarea.getAttribute("rows")).toBe("6");
});

test("a report's place in its list gives 第 k / n 份 and its neighbours", () => {
  expect(reviewPosition([7, 8, 9], 7)).toEqual({ index: 0, total: 3, previous: null, next: 8 });
  expect(reviewPosition([7, 8, 9], 8)).toEqual({ index: 1, total: 3, previous: 7, next: 9 });
  expect(reviewPosition([7, 8, 9], 9)).toEqual({ index: 2, total: 3, previous: 8, next: null });
  expect(reviewPosition([7, 8, 9], 5)).toBeNull();
});

test("an unchanged graded review cannot be re-saved; a change re-enables it", () => {
  render(<GradeView data={report} grader="老师" onBack={() => {}} onReload={() => {}} />);
  const update = screen.getByRole("button", { name: "更新评阅" }) as HTMLButtonElement;
  expect(update.disabled).toBe(true);
  expect(screen.getByText(UNCHANGED_REVIEW_HINT)).toBeTruthy();
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "91" } });
  expect(update.disabled).toBe(false);
  expect(screen.queryByText(UNCHANGED_REVIEW_HINT)).toBeNull();
  expect(screen.getByText("评阅人：老师。学生重新生成报告后，本次评分会被清除。")).toBeTruthy();
});

test("graded rows get a secondary button; only reports still to grade get the solid one", () => {
  const graded = renderToStaticMarkup(<ReportRowAction report={{ state: "graded", display_name: "甲" }} onOpen={() => {}} />);
  const pending = renderToStaticMarkup(<ReportRowAction report={{ state: "pending", display_name: "乙" }} onOpen={() => {}} />);
  expect(graded).toContain('class="sm"');
  expect(pending).toContain('class="primary sm"');
});

describe("moving through the list while grading", () => {
  const pendingReport = { ...report, state: "pending" as const, score: null, feedback: "" };
  const queue = [7, 8, 9].map((id) => ({ ...pendingReport, account_id: id, username: `s${id}`, display_name: `学生${id}` }));

  function renderWorkspace() {
    return render(<TeacherWorkspace user={{ username: "teacher", name: "老师", role: "teacher" }} meta={null}
      showPasswordChange={false} onRequestPasswordChange={() => {}} onClosePasswordChange={() => {}}
      onPasswordChanged={() => {}} onLogout={() => {}} />);
  }

  test("保存并评阅下一份 saves and opens the next report of the filtered list; 上一份/下一份 keep the unsaved-changes guard", async () => {
    const grade = spyOn(api.classroom, "grade").mockImplementation(async (accountId) => ({ ...queue.find((item) => item.account_id === accountId)!, state: "graded" as const }));
    const spies = [
      grade,
      mockReports(queue),
      spyOn(api.classroom, "reportDetail").mockImplementation(async (accountId) => queue.find((item) => item.account_id === accountId)!),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    try {
      renderWorkspace();
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生7" }));
      await screen.findByRole("heading", { level: 3, name: "学生7（s7）" });
      expect(screen.getByText("第 1 / 3 份")).toBeTruthy();
      expect((screen.getByRole("button", { name: "‹ 上一份" }) as HTMLButtonElement).disabled).toBe(true);

      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "80" } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存并评阅下一份" })); });
      expect(grade).toHaveBeenLastCalledWith(7, 80, "", report.updated_at);
      await screen.findByRole("heading", { level: 3, name: "学生8（s8）" });
      expect(screen.getByText("第 2 / 3 份")).toBeTruthy();

      // An unsaved draft asks before moving; cancelling keeps it.
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "70" } });
      fireEvent.click(screen.getByRole("button", { name: "下一份 ›" }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("70");
      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: "下一份 ›" }));
      await screen.findByRole("heading", { level: 3, name: "学生9（s9）" });
      expect(screen.getByText("第 3 / 3 份")).toBeTruthy();
      // The last report has no next: one plain save button, which returns to the list.
      expect((screen.getByRole("button", { name: "下一份 ›" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "保存并评阅下一份" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "‹ 上一份" }));
      await screen.findByRole("heading", { level: 3, name: "学生8（s8）" });
      // The draft typed for 学生8 before leaving it was not carried over.
      expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("");
      expect(grade).toHaveBeenCalledTimes(1);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      confirm.mockRestore();
    }
  });

  test("a submitted report's status in 学生与进度 opens it in 报告评阅", async () => {
    const student = {
      id: 8, username: "s8", display_name: "学生8", student_no: "", demo_seed: false, last_login_at: null,
      created_at: "2026-09-01T00:00:00Z", report_state: "pending" as const, report_outdated: false, score: null, submitted_at: report.submitted_at,
      verified_completed_count: 15, verified_total_steps: 15, verified_completed_steps: [], completion_missing: [],
      last_valid_activity: null, enrollments: [],
    };
    const spies = [
      mockReports(queue),
      spyOn(api.classroom, "reportDetail").mockImplementation(async (accountId) => queue.find((item) => item.account_id === accountId)!),
      spyOn(api.classroom, "students").mockResolvedValue({ students: [student, { ...student, id: 3, username: "s3", display_name: "学生3", report_state: null }] }),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [] }),
    ];
    try {
      renderWorkspace();
      expect(screen.queryByRole("button", { name: /学生3（s3）$/ })).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "待评阅，打开报告：学生8（s8）" }));
      await screen.findByRole("heading", { level: 3, name: "学生8（s8）" });
      expect(document.title).toContain("报告评阅");
      expect(screen.getByText("第 1 / 1 份")).toBeTruthy();
      // Back goes where the teacher came from, and the button says so.
      expect(screen.queryByRole("button", { name: "← 返回列表" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "← 返回学生与进度" }));
      expect(await screen.findByRole("button", { name: "待评阅，打开报告：学生8（s8）" })).toBeTruthy();
      expect(document.title).toContain("学生与进度");
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "学生与进度" })));
      // Opened from the sidebar instead, the same report returns to the list.
      fireEvent.click(await screen.findByRole("button", { name: /报告评阅 评阅与打分/ }));
      fireEvent.click(await screen.findByRole("button", { name: "评阅报告：学生8" }));
      fireEvent.click(await screen.findByRole("button", { name: "← 返回列表" }));
      expect(await screen.findByRole("button", { name: "评阅报告：学生8" })).toBeTruthy();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  test.each(["back", "grade"] as const)("student list keeps search, class and sort after %s from a review", async (action) => {
    const enrollment = { term_id: 1, term_name: "秋季", class_id: 2, class_name: "一班" };
    let students: StudentRow[] = queue.map((item) => ({
      id: item.account_id, username: item.username, display_name: item.display_name, student_no: item.student_no,
      demo_seed: false, last_login_at: null, created_at: item.generated_at,
      report_state: "pending", report_outdated: false, score: null, submitted_at: item.submitted_at,
      verified_completed_count: 15, verified_total_steps: 15, verified_completed_steps: [], completion_missing: [],
      last_valid_activity: null, enrollments: item.account_id === 7 ? [] : [enrollment],
    }));
    students.push({ ...students[1], id: 10, username: "other", display_name: "其他学生", student_no: "other", report_state: null });
    const studentList = spyOn(api.classroom, "students").mockImplementation(async () => ({ students }));
    const grade = spyOn(api.classroom, "grade").mockImplementation(async (accountId, score, feedback) => {
      students = students.map((item) => item.id === accountId ? { ...item, report_state: "graded", score } : item);
      return { ...queue.find((item) => item.account_id === accountId)!, state: "graded", score, feedback };
    });
    const spies = [
      studentList, grade, mockReports(queue),
      spyOn(api.classroom, "reportDetail").mockImplementation(async (accountId) => queue.find((item) => item.account_id === accountId)!),
      spyOn(api.classroom, "semesters").mockResolvedValue({ semesters: [{
        id: 1, name: "秋季", is_active: true, created_at: report.generated_at, student_count: 3,
        classes: [{ id: 2, term_id: 1, name: "一班", is_active: true, created_at: report.generated_at, student_count: 3 }],
      }] }),
    ];
    try {
      renderWorkspace();
      await screen.findByText("学生9");
      fireEvent.change(screen.getByRole("textbox", { name: "搜索" }), { target: { value: "学生" } });
      fireEvent.change(screen.getByRole("combobox", { name: "筛选学期" }), { target: { value: "1" } });
      fireEvent.change(screen.getByRole("combobox", { name: "筛选班级" }), { target: { value: "2" } });
      // Pick a search that excludes the extra member, and keep descending order for the review queue.
      fireEvent.change(screen.getByRole("textbox", { name: "搜索" }), { target: { value: "s" } });
      fireEvent.click(screen.getByRole("button", { name: "姓名" }));
      fireEvent.click(screen.getByRole("button", { name: "姓名" }));
      fireEvent.click(screen.getByRole("button", { name: "待评阅，打开报告：学生9（s9）" }));
      await screen.findByRole("heading", { level: 3, name: "学生9（s9）" });
      expect(screen.getByText("第 1 / 2 份")).toBeTruthy();
      if (action === "grade") {
        fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "82" } });
        fireEvent.click(screen.getByRole("button", { name: "提交评阅" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "← 返回学生与进度" }));
      }
      const rowAction = await screen.findByRole("button", { name: `${action === "grade" ? "已评阅" : "待评阅"}，打开报告：学生9（s9）` });
      expect((screen.getByRole("textbox", { name: "搜索" }) as HTMLInputElement).value).toBe("s");
      expect((screen.getByRole("combobox", { name: "筛选学期" }) as HTMLSelectElement).value).toBe("1");
      expect((screen.getByRole("combobox", { name: "筛选班级" }) as HTMLSelectElement).value).toBe("2");
      expect(screen.getByRole("columnheader", { name: "姓名" }).getAttribute("aria-sort")).toBe("descending");
      expect([...document.querySelectorAll("tbody .student-name-cell")].map((cell) => cell.textContent)).toEqual(["学生9", "学生8"]);
      if (action === "grade") expect(within(rowAction.closest("tr")!).getByRole("cell", { name: "82" })).toBeTruthy();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

test("the rubric names the control group generically: with 38 untaxed countries it is not small", () => {
  const boundary = GRADE_RUBRIC.find(([title]) => title.startsWith("识别与边界"))?.[1] ?? "";
  expect(boundary).toContain("对照组的大小与可比性");
  expect(boundary).not.toContain("对照组少");
});

test("the rubric words the generated data as the student pages do, not as a simulation", () => {
  const boundary = GRADE_RUBRIC.find(([title]) => title.startsWith("识别与边界"))?.[1] ?? "";
  expect(boundary).toContain("由课程按设定生成");
  expect(boundary).toContain("汇率变动");
  expect(boundary).not.toContain("模拟");
});

test("the review page prints: a button calls the browser's print, and the paper carries the score and feedback read-only", () => {
  // happy-dom has no window.print.
  const original = window.print;
  const print = mock(() => {});
  window.print = print;
  try {
    const { container } = render(<GradeView data={report} grader="teacher" onBack={() => {}} onReload={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "打印" }));
    expect(print).toHaveBeenCalledTimes(1);
    const summary = container.querySelector(".grade-print-summary") as HTMLElement;
    // Above the report (the grading panel itself is not printed), the saved review with its grader.
    expect(summary.compareDocumentPosition(container.querySelector(".grade-doc")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary.textContent).toBe("评阅分数：90 分评语：旧评语评阅人：teacher · 2026-08-13 00:02");
    expect(summary.querySelector("textarea, input, button")).toBeNull();
    // What is typed and not saved prints as a draft.
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "75" } });
    expect(summary.textContent).toBe("评阅（草稿，尚未保存）分数：75 分评语：旧评语评阅人：teacher");
  } finally {
    window.print = original;
  }
});

test("teacher.css hides .review-outdated-note under @media print", async () => {
  const css = await Bun.file(new URL("../teacher.css", import.meta.url)).text();
  const printBlock = css.slice(css.indexOf("@media print"));
  expect(printBlock).toMatch(/\.review-outdated-note[\s\S]*?display:\s*none\s*!important/);
});

describe("structured rubric scoring, quick feedback chips, and keyboard shortcuts", () => {
  const pendingReport: TeacherReport = { ...report, state: "pending", score: null, feedback: "" };

  test("formatRubricBreakdown and appendFeedbackText deduplicate and enforce 4000-codepoint limit", () => {
    expect(formatRubricBreakdown([24, 20, null, 25])).toBe("【分项评分】概念与衔接 24/25 · 证据使用 20/25 · 识别与边界 0/25 · 表达与可复核性 25/25");
    const first = appendFeedbackText("", "第一句。");
    expect(first).toEqual({ next: "第一句。", cut: false, added: true });
    expect(appendFeedbackText(first.next, "第一句。")).toEqual({ next: "第一句。", cut: false, added: false });
    expect(appendFeedbackText("已有内容   ", "追加内容")).toEqual({ next: "已有内容\n追加内容", cut: false, added: true });
    // Astral emoji counts as 1 code point just like the backend
    const nearLimit = "😀".repeat(3998);
    const truncated = appendFeedbackText(nearLimit, "补充评语");
    expect(truncated.cut).toBe(true);
    expect(truncated.added).toBe(true);
    expect([...truncated.next].length).toBe(4000);
  });

  test("rubric sliders and tier buttons auto-sum into the single spinbutton, write to feedback, and reset on manual edit or report switch", () => {
    const view = render(<GradeView data={pendingReport} grader="teacher" onBack={() => {}} onReload={() => {}} />);
    // Strictly one numeric spinbutton and one feedback textbox for E2E/a11y compatibility
    expect(screen.getAllByRole("spinbutton")).toHaveLength(1);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);

    const scoreInput = screen.getByRole("spinbutton") as HTMLInputElement;
    const feedbackInput = screen.getByRole("textbox") as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 24 分" }));
    fireEvent.change(screen.getByRole("slider", { name: "证据使用分项分（0–25）" }), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: "识别与边界设为 20 分" }));
    fireEvent.change(screen.getByRole("slider", { name: "表达与可复核性分项分（0–25）" }), { target: { value: "22" } });

    expect(scoreInput.value).toBe("87");
    expect(screen.getByText(/分项合计：/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "写入评语" }));
    expect(feedbackInput.value).toContain("【分项评分】概念与衔接 24/25 · 证据使用 21/25 · 识别与边界 20/25 · 表达与可复核性 22/25");

    // Manual score edit clears rubric subscores so there is no misleading stale breakdown
    fireEvent.change(scoreInput, { target: { value: "90" } });
    expect(screen.queryByRole("button", { name: "写入评语" })).toBeNull();

    // Setting a subscore again, then switching report revision resets subscores
    fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 24 分" }));
    expect(screen.getByRole("button", { name: "清空分项" })).toBeTruthy();
    view.rerender(<GradeView data={{ ...pendingReport, account_id: 8 }} grader="teacher" onBack={() => {}} onReload={() => {}} />);
    expect(screen.queryByRole("button", { name: "清空分项" })).toBeNull();
  });

  test("same-tick synchronous rubric tier clicks accumulate all four subscores without closure overwrite", () => {
    render(<GradeView data={pendingReport} grader="teacher" onBack={() => {}} onReload={() => {}} />);
    const scoreInput = screen.getByRole("spinbutton") as HTMLInputElement;
    const feedbackInput = screen.getByRole("textbox") as HTMLTextAreaElement;

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 24 分" }));
      fireEvent.click(screen.getByRole("button", { name: "证据使用设为 24 分" }));
      fireEvent.click(screen.getByRole("button", { name: "识别与边界设为 20 分" }));
      fireEvent.click(screen.getByRole("button", { name: "表达与可复核性设为 20 分" }));
    });
    expect(scoreInput.value).toBe("88");
    fireEvent.click(screen.getByRole("button", { name: "写入评语" }));
    expect(feedbackInput.value).toContain("【分项评分】概念与衔接 24/25 · 证据使用 24/25 · 识别与边界 20/25 · 表达与可复核性 20/25");
  });

  test("quick feedback chips append deduplicated text and respect the 4000-codepoint cap", () => {
    render(<GradeView data={pendingReport} grader="teacher" onBack={() => {}} onReload={() => {}} />);
    const feedback = screen.getByRole("textbox") as HTMLTextAreaElement;
    const chip = QUICK_FEEDBACK_CHIPS[0];
    const chipBtn = screen.getByRole("button", { name: `+ ${chip.label}` });

    fireEvent.click(chipBtn);
    expect(feedback.value).toBe(chip.text);
    // Clicking same chip again does not duplicate it
    fireEvent.click(chipBtn);
    expect(feedback.value).toBe(chip.text);

    // Near 4000 chars, appending another chip caps at 4000 and announces truncation
    fireEvent.change(feedback, { target: { value: "字".repeat(3995) } });
    fireEvent.click(screen.getByRole("button", { name: `+ ${QUICK_FEEDBACK_CHIPS[1].label}` }));
    expect([...feedback.value].length).toBe(4000);
    expect(screen.getByText("超过 4000 字上限，多出的内容没有保留。")).toBeTruthy();
  });

  test("Ctrl/Cmd+Enter submits (and Shift stays on current), while IME composing Enter does not submit", async () => {
    const grade = spyOn(api.classroom, "grade").mockResolvedValue({ ...pendingReport, state: "graded", score: 85 });
    const onBack = mock(() => {});
    const onNext = mock(() => {});
    try {
      const first = render(
        <GradeView data={pendingReport} grader="teacher" onBack={onBack} onNext={onNext} onReload={() => {}} />,
      );
      const panel = first.container.querySelector(".grade-panel") as HTMLElement;
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "85" } });

      // IME composition guard (keyCode 229 or nativeEvent.isComposing) must NOT submit
      fireEvent.keyDown(panel, { key: "Enter", ctrlKey: true, keyCode: 229 });
      expect(grade).not.toHaveBeenCalled();

      // Ctrl+Shift+Enter saves without advancing (calls onBack(true))
      await act(async () => {
        fireEvent.keyDown(panel, { key: "Enter", ctrlKey: true, shiftKey: true });
      });
      expect(grade).toHaveBeenCalledTimes(1);
      expect(onBack).toHaveBeenCalledWith(true);
      expect(onNext).not.toHaveBeenCalled();
      first.unmount();

      // Cmd+Enter with onNext saves and moves to next (calls onNext(true))
      const second = render(
        <GradeView data={pendingReport} grader="teacher" onBack={onBack} onNext={onNext} onReload={() => {}} />,
      );
      const panel2 = second.container.querySelector(".grade-panel") as HTMLElement;
      fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "88" } });
      await act(async () => {
        fireEvent.keyDown(panel2, { key: "Enter", metaKey: true });
      });
      expect(grade).toHaveBeenCalledTimes(2);
      expect(onNext).toHaveBeenCalledWith(true);
    } finally {
      grade.mockRestore();
    }
  });

  test("allows scoring 0/25 directly on an unrated dimension, exposes aria-valuetext, reverts score on 清空分项, and scrolls rubric on expand", async () => {
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    const onBack = mock(() => {});
    const scrolled: unknown[] = [];
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
      if (this.classList.contains("grade-rubric")) scrolled.push(options);
    };
    window.localStorage.setItem("gvcsim.teacher.rubric-open", "0");
    try {
      const { container } = render(<GradeView data={pendingReport} grader="teacher" onBack={onBack} onReload={() => {}} />);
      const rubric = container.querySelector("details.grade-rubric") as HTMLDetailsElement;
      expect(rubric.open).toBe(false);
      expect(scrolled).toEqual([]);

      // Expanding the rubric scrolls it smoothly into view with block: "nearest"
      const summary = rubric.querySelector("summary")!;
      fireEvent.click(summary);
      rubric.open = true;
      fireEvent(rubric, new Event("toggle"));
      await act(async () => { await Promise.resolve(); });
      expect(scrolled).toEqual([{ behavior: "smooth", block: "nearest" }]);

      const scoreInput = screen.getByRole("spinbutton") as HTMLInputElement;
      const firstSlider = screen.getByRole("slider", { name: "概念与衔接分项分（0–25）" });
      const secondSlider = screen.getByRole("slider", { name: "证据使用分项分（0–25）" });
      expect(firstSlider.getAttribute("aria-valuetext")).toBe("未评分");

      // Score 0/25 via 0 分 tier button on unrated dimension
      fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 0 分" }));
      expect(firstSlider.getAttribute("aria-valuetext")).toBe("0 / 25 分");
      expect(scoreInput.value).toBe("0");
      expect(screen.getByText(/已评 1\/4 项/)).toBeTruthy();

      // Score 0/25 via clicking an unrated slider at 0
      fireEvent.click(secondSlider);
      expect(secondSlider.getAttribute("aria-valuetext")).toBe("0 / 25 分");
      expect(screen.getByText(/已评 2\/4 项/)).toBeTruthy();

      // 清空分项 reverts score to "" (what it was before rubric auto-summed) and clears dirty guard
      fireEvent.click(screen.getByRole("button", { name: "清空分项" }));
      expect(scoreInput.value).toBe("");
      expect(firstSlider.getAttribute("aria-valuetext")).toBe("未评分");
      fireEvent.click(screen.getByRole("button", { name: "← 返回列表" }));
      expect(confirm).not.toHaveBeenCalled();
      expect(onBack).toHaveBeenCalledWith(false);

      // If teacher manually typed 85 before trying rubric, 清空分项 restores 85 and keeps dirty guard
      fireEvent.change(scoreInput, { target: { value: "85" } });
      fireEvent.click(screen.getByRole("button", { name: "概念与衔接设为 24 分" }));
      expect(scoreInput.value).toBe("24");
      fireEvent.click(screen.getByRole("button", { name: "清空分项" }));
      expect(scoreInput.value).toBe("85");
      fireEvent.click(screen.getByRole("button", { name: "← 返回列表" }));
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      window.localStorage.removeItem("gvcsim.teacher.rubric-open");
      HTMLElement.prototype.scrollIntoView = originalScroll;
      confirm.mockRestore();
    }
  });
});
