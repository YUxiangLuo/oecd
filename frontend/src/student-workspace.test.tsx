import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  carriedComparisonFor,
  carriedComparisonSource,
  latestComparison,
  StepLinkNotice,
  StudentWorkspaceSkipLink,
  focusStepMainContent,
  stepMainContentId,
  useRestoredEditsToast,
} from "./student-workspace";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { ToastHost } from "./toast";
import type { Step, StepsResponse } from "./types";

describe("step link notice", () => {
  test("says which step opened instead, as a status the student can dismiss", () => {
    let dismissed = 0;
    render(<StepLinkNotice text="链接里的步骤 16 不存在（课程共 15 步），已打开步骤 15。" onDismiss={() => { dismissed += 1; }} />);
    expect(screen.getByRole("status").textContent).toContain("已打开步骤 15");
    screen.getByRole("button", { name: "知道了" }).click();
    expect(dismissed).toBe(1);
    cleanup();
    expect(renderToStaticMarkup(<StepLinkNotice text={null} />)).toBe("");
  });
});

describe("student workspace skip link", () => {
  test("is the first native Tab stop and has one unique current-main target", () => {
    const targetId = stepMainContentId(13);
    const html = renderToStaticMarkup(
      <div>
        <StudentWorkspaceSkipLink targetId={targetId} targetRef={{ current: null }} />
        <button type="button">顶部导航</button>
        <main id={targetId} tabIndex={-1}>本步内容</main>
      </div>,
    );
    expect(html.indexOf("跳到本步内容")).toBeLessThan(html.indexOf("顶部导航"));
    expect(html).toContain(`href="#${targetId}"`);
    expect(html.match(new RegExp(`id="${targetId}"`, "g"))).toHaveLength(1);
    expect(html).toContain('tabindex="-1"');
  });

  test("click or keyboard activation lands focus on the current main reliably", () => {
    let prevented = 0;
    let focused = 0;
    let scrolled = 0;
    focusStepMainContent(
      { preventDefault: () => { prevented += 1; } },
      {
        focus: (options) => {
          focused += 1;
          expect(options).toEqual({ preventScroll: true });
        },
        scrollTo: (options) => {
          scrolled += 1;
          expect(options).toEqual({ top: 0, left: 0, behavior: "auto" });
        },
      },
    );
    expect({ prevented, focused, scrolled }).toEqual({ prevented: 1, focused: 1, scrolled: 1 });
    expect(stepMainContentId(12)).not.toBe(stepMainContentId(13));
  });
});

test("a carried comparison keeps country A first: up to five economies for steps 6–9", () => {
  const saved: Record<number, unknown> = { 6: ["DEU", "CHN", "USA", "MEX", "IRL"] };
  const read = (prior: number) => saved[prior];
  expect(carriedComparisonFor(7, [], read)).toEqual(["DEU", "CHN", "USA", "MEX", "IRL"]);
  expect(carriedComparisonFor(9, ["DEU"], read)).toEqual(["DEU", "CHN", "USA", "MEX", "IRL"]);
  // The step's own comparison wins once it has one.
  expect(carriedComparisonFor(7, ["CHN", "USA"], read)).toEqual([]);
  expect(carriedComparisonFor(10, [], read)).toEqual([]);
});

describe("steps 2–5 record one country, which the later steps carry", () => {
  const countries = ["CHN", "DEU", "JPN", "USA", "ROW"];
  const from = (saved: Record<number, unknown>) => (prior: number) => saved[prior];

  test("steps 3–5 open at the country picked on an earlier step", () => {
    expect(carriedComparisonFor(3, [], from({ 2: ["DEU"] }), countries)).toEqual(["DEU"]);
    expect(carriedComparisonFor(5, [], from({ 2: ["JPN"], 3: ["DEU"] }), countries)).toEqual(["DEU"]);
    // Once the step records its own country, that one is used.
    expect(carriedComparisonFor(4, ["JPN"], from({ 3: ["DEU"] }), countries)).toEqual([]);
    expect(carriedComparisonFor(2, [], from({}), countries)).toEqual([]);
  });

  test("the carried country names the step it came from", () => {
    expect(carriedComparisonSource(3, [], from({ 2: ["DEU"] }), countries)).toEqual({ compared: ["DEU"], from: 2 });
    expect(carriedComparisonSource(5, [], from({ 2: ["JPN"], 3: ["DEU"] }), countries)).toEqual({ compared: ["DEU"], from: 3 });
    // Steps 3 and 4 recorded the carried DEU on opening: the note names step 2, where the student picked it.
    expect(carriedComparisonSource(5, [], from({ 2: ["DEU"], 3: ["DEU"], 4: ["DEU"] }), countries)).toEqual({ compared: ["DEU"], from: 2 });
    expect(carriedComparisonSource(5, [], from({ 2: ["DEU"], 3: ["JPN"], 4: ["JPN"] }), countries)).toEqual({ compared: ["JPN"], from: 3 });
    // Step 4 never visited: the country comes from step 3.
    expect(carriedComparisonSource(5, [], from({ 3: ["JPN"] }), countries)).toEqual({ compared: ["JPN"], from: 3 });
    expect(carriedComparisonSource(4, ["JPN"], from({ 3: ["DEU"] }), countries)).toBeNull();
    expect(carriedComparisonSource(2, [], from({}), countries)).toBeNull();
  });

  test("step 6 takes country A from steps 2–5 and the default comparison country B", () => {
    expect(carriedComparisonFor(6, [], from({ 3: ["DEU"] }), countries)).toEqual(["DEU", "USA"]);
    expect(carriedComparisonFor(6, [], from({ 5: ["USA"] }), countries)).toEqual(["USA", "CHN"]);
    expect(carriedComparisonFor(8, [], from({ 2: ["JPN"] }), countries)).toEqual(["JPN", "USA"]);
    // ROW is not an economy, neither as A nor as the default B.
    expect(carriedComparisonFor(6, [], from({ 4: ["ROW"], 3: ["DEU"] }), countries)).toEqual(["DEU", "USA"]);
    // Without the country list, A is still carried.
    expect(carriedComparisonFor(6, [], from({ 3: ["DEU"] }))).toEqual(["DEU"]);
  });

  test("steps 6–9 name the step where the carried set was chosen", () => {
    // Step 6 picked JPN · CHN; step 7 recorded that set on opening: step 8 names step 6.
    expect(carriedComparisonSource(8, [], from({ 6: ["JPN", "CHN"], 7: ["JPN", "CHN"] }), countries)).toEqual({ compared: ["JPN", "CHN"], from: 6 });
    // Step 7 changed the set: step 8 names step 7.
    expect(carriedComparisonSource(8, [], from({ 6: ["JPN", "CHN"], 7: ["JPN", "DEU"] }), countries)).toEqual({ compared: ["JPN", "DEU"], from: 7 });
    // Step 6 opened on the steps 2–5 country with its default B: the set was chosen where DEU was picked.
    expect(carriedComparisonSource(8, [], from({ 2: ["DEU"], 3: ["DEU"], 6: ["DEU", "USA"], 7: ["DEU", "USA"] }), countries)).toEqual({ compared: ["DEU", "USA"], from: 2 });
    expect(carriedComparisonSource(6, [], from({ 2: ["DEU"], 3: ["DEU"] }), countries)).toEqual({ compared: ["DEU", "USA"], from: 2 });
    // A B other than the default was picked on step 6.
    expect(carriedComparisonSource(7, [], from({ 3: ["DEU"], 6: ["DEU", "JPN"] }), countries)).toEqual({ compared: ["DEU", "JPN"], from: 6 });
  });

  test("the selection left on screen carries over even when its chart was not recorded", () => {
    // Step 6 picked BRN; step 7 recorded it on opening; step 8 switched to ISL but could not record the chart.
    const steps: Record<number, unknown> = {
      6: { compared: ["BRN", "USA"] },
      7: { compared: ["BRN", "USA"] },
      8: { compared: ["BRN", "USA"], browse_selection: { first: "ISL", second: "USA", others: ["USA"], industry: "B09" } },
    };
    const read = (prior: number) => latestComparison(steps[prior]);
    expect(carriedComparisonSource(9, [], read, [...countries, "BRN", "ISL"])).toEqual({ compared: ["ISL", "USA"], from: 8 });
    // Step 9's own browsing countries are what it leaves for later.
    expect(latestComparison({ compared: ["BRN", "USA"], network_browse: { countries: ["JPN", "CHN"] } })).toEqual(["JPN", "CHN"]);
    expect(latestComparison({ compared: ["BRN", "USA"] })).toEqual(["BRN", "USA"]);
  });

  test("a later steps 6–9 comparison wins over a steps 2–5 country", () => {
    expect(carriedComparisonFor(7, [], from({ 5: ["DEU"], 6: ["JPN", "CHN"] }), countries)).toEqual(["JPN", "CHN"]);
    // A one-country save on steps 6–9 is not a comparison: the steps 2–5 country is used.
    expect(carriedComparisonFor(7, [], from({ 5: ["DEU"], 6: ["JPN"] }), countries)).toEqual(["DEU", "USA"]);
  });
});

test("edits put back after a re-login are confirmed once with a toast", async () => {
  render(<ToastHost />);
  const hook = renderHook(({ count }) => useRestoredEditsToast(count), { initialProps: { count: 0 } });
  expect(screen.queryByText("已恢复上次未保存的修改")).toBeNull();
  hook.rerender({ count: 1 });
  expect(await screen.findByText("已恢复上次未保存的修改", { exact: false })).toBeTruthy();
  // A remounted workspace with the same count does not say it again.
  hook.unmount();
  const toasts = () => screen.queryAllByText("已恢复上次未保存的修改", { exact: false }).length;
  const before = toasts();
  renderHook(() => useRestoredEditsToast(1));
  expect(toasts()).toBe(before);
  cleanup();
});

test("QuizPanel receives 去补齐材料 on steps 6–9 and 11–14, and StepTaskCard renders live flow actions", async () => {
  const { fireEvent } = await import("@testing-library/react");
  const { StudentWorkspace } = await import("./student-workspace");

  const navigated: number[] = [];
  const step6: Step = {
    n: 6, stage: 3, lab: "viz", topic: "trade", status: "done",
    title: "贸易流可视化", goal: "比较国家出口构成。", tasks: ["看构成", "记材料", "答理解题"],
    concept: "", tip: "", deps: [], handoff: { input: "", action: "", output: "" },
    quiz: {
      version: "v1",
      questions: [{ id: "q1", kind: "true_false", prompt: "测试题？", options: [{ id: "t", label: "对" }, { id: "f", label: "错" }] }],
    },
  };
  const step7: Step = { ...step6, n: 7, title: "生产可视化", quiz: undefined };
  const stepsData: StepsResponse = {
    stages: { "1": "数据接入", "2": "指标计算", "3": "图表比较", "4": "关税回归", "5": "实验报告" },
    steps: [
      { ...step7, n: 1, stage: 1, lab: "db", title: "数据浏览" },
      { ...step7, n: 2, stage: 2, lab: "ind", title: "贸易流" },
      step6,
      step7,
      { ...step7, n: 10, stage: 4, lab: "shock", title: "关税暴露" },
      { ...step7, n: 15, stage: 5, lab: "rep", title: "生成报告" },
    ],
  };
  const contentRef = { current: null as HTMLElement | null };
  const dummyRef = { current: null };
  const session = {
    status: "ready" as const,
    completion: { steps: [], completed: [1], completed_count: 1, total: 6 },
    materialGate: [{ step: 6, title: "贸易流可视化", missing: ["未记录图表"] }],
    reportGate: null,
    report: null,
    reportCurrent: null,
    reportOperation: null,
    syncError: null,
    saveError: null,
    syncConflict: false,
    syncing: false,
    unsynced: false,
    autoRetry: false,
    localViewWarning: null,
    restoredEdits: 0,
    hasMaterialChanges: () => false,
    getStep: () => undefined,
    getConfirmedStep: () => undefined,
    refreshLearning: async () => {},
    syncNow: async () => {},
    resolveSyncConflict: async () => {},
  };
  const stepState = {
    step: 6, data: {}, complete: false, dirty: false, syncing: false, syncError: null, syncConflict: false,
    save: () => {}, syncNow: () => {},
  };

  const view = render(
    <StudentWorkspace
      user={{ username: "s1", name: "学生", role: "student", account_id: 1 }}
      meta={null}
      stepsData={stepsData}
      current={6}
      session={session as never}
      stepState={stepState as never}
      completedSteps={new Set([1])}
      showIntro={false}
      showPasswordChange={false}
      contentRef={contentRef}
      introTriggerRef={dummyRef}
      onNavigateStep={(n) => { navigated.push(n); }}
      onShowIntro={() => {}}
      onCloseIntro={() => {}}
      onRequestPasswordChange={() => {}}
      onClosePasswordChange={() => {}}
      onPasswordChanged={() => {}}
      onLogout={() => {}}
    />,
  );
  try {
    // 5-stage horizontal guidance bar lives in-flow inside .content-inner right above .step-task-card.
    const contentInner = view.container.querySelector(".content-inner")!;
    expect(contentInner.firstElementChild?.className).toContain("course-stage-stepper");
    expect(contentInner.children[1]?.className).toContain("step-task-card");

    // Step 6's dynamic task card shows the live flow bar & chart-record button.
    expect(screen.getByRole("button", { name: "去记录图表材料" })).toBeTruthy();

    // QuizPanel on Step 6 now exposes "去补齐材料" (previously restricted to steps 2–4) inside #step-quiz-action.
    expect(view.container.querySelector("#step-quiz-action .quiz-box")).toBeTruthy();
    expect(screen.getByRole("button", { name: "去补齐材料" })).toBeTruthy();

    // Clicking stage 4 in the horizontal stepper jumps directly to step 10.
    fireEvent.click(screen.getByRole("button", { name: /阶段四：关税回归/ }));
    expect(navigated).toEqual([10]);
  } finally {
    cleanup();
  }
});
