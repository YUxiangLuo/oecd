import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CourseSidebar, CourseStageStepper, NarrowWindowNotice, stageTargetStep, StepFooter, StepHeader, StudentTopbar } from "./app-shell";
import { SYSTEM_NAME } from "./product-copy";
import type { StepsResponse } from "./types";

afterEach(cleanup);

const stepsData: StepsResponse = {
  stages: { "1": "测试阶段" },
  steps: Array.from({ length: 15 }, (_, index) => ({
    n: index + 1, title: `步骤${index + 1}`, stage: 1, lab: "ind", status: "done",
    goal: "", tasks: ["one", "two", "three"], concept: "", tip: "", deps: [],
    handoff: { input: "", action: "", output: "" },
  })),
};

test("sidebar progress has no painted completion at zero and scales nonzero counts", () => {
  for (const count of [0, 3]) {
    const view = render(<CourseSidebar stepsData={stepsData} current={1}
      completion={{ steps: [], completed: [], completed_count: count, total: 15 }}
      materialGate={null} onNavigate={() => {}} />);
    expect(view.container.querySelector<HTMLElement>(".progress-bar")!.style.width).toBe(`${count / 15 * 100}%`);
    cleanup();
  }
});

test("navigation reveals the active outline row but saving progress does not undo manual scrolling or steal focus", () => {
  const view = (current: number, completed: number[] = []) => <>
    <button>下一步测试</button>
    <CourseSidebar stepsData={stepsData} current={current}
      completion={{ steps: [], completed, completed_count: completed.length, total: 15 }}
      materialGate={null} onNavigate={() => {}} />
  </>;
  const { container, rerender } = render(view(1));
  const list = container.querySelector<HTMLElement>(".sidebar-list")!;
  const last = container.querySelector<HTMLElement>('[aria-label^="步骤 15："]')!;
  const first = container.querySelector<HTMLElement>('[aria-label^="步骤 1："]')!;
  list.getBoundingClientRect = () => ({ top: 100, bottom: 500 }) as DOMRect;
  last.getBoundingClientRect = () => ({ top: 800 - list.scrollTop, bottom: 850 - list.scrollTop }) as DOMRect;
  first.getBoundingClientRect = () => ({ top: 120 - list.scrollTop, bottom: 170 - list.scrollTop }) as DOMRect;
  const next = screen.getByRole("button", { name: "下一步测试" });
  next.focus();

  rerender(view(15));
  expect(list.scrollTop).toBe(350);
  expect(document.activeElement).toBe(next);
  expect(last.getAttribute("aria-current")).toBe("step");

  list.scrollTop = 0; // Student deliberately browses earlier steps.
  rerender(view(15, [1]));
  expect(list.scrollTop).toBe(0);
  expect(document.activeElement).toBe(next);

  list.scrollTop = 300;
  rerender(view(1, [1]));
  expect(list.scrollTop).toBe(20);
  expect(first.getAttribute("aria-current")).toBe("step");
  expect(document.activeElement).toBe(next);
});

test("a draft report is not shown as a finished step 15, a submitted one is", () => {
  const steps = { ...stepsData, steps: stepsData.steps.map((step) => step.n === 15 ? { ...step, lab: "rep" as const } : step) };
  // As the server sends them: step 15 is complete only once the report is handed in.
  const completed = (reportState: "draft" | "pending") => Array.from({ length: reportState === "draft" ? 14 : 15 }, (_, index) => index + 1);
  const view = (reportState: "draft" | "pending") => <CourseSidebar stepsData={steps} current={1}
    completion={{ steps: [], completed: completed(reportState), completed_count: completed(reportState).length, total: 15 }}
    materialGate={null} onNavigate={() => {}} reportExists reportState={reportState} />;
  const { container, rerender } = render(view("draft"));
  const badge = () => container.querySelector('[aria-label^="步骤 15："] .step-badge')!;
  expect(badge().textContent).toBe("15");
  expect(badge().className).not.toContain("done");
  expect(container.querySelector('[aria-label^="步骤 15："]')!.getAttribute("aria-label")).toContain("报告草稿（未提交）");
  // The progress count agrees with the badge: a draft does not make 15/15.
  expect(container.textContent).toContain("完成进度 14/15");
  rerender(view("pending"));
  expect(badge().textContent).toBe("✓");
  expect(badge().className).toContain("done");
  expect(container.textContent).toContain("完成进度 15/15");
});

test("a handed-in report the records have moved past marks step 15 amber, in the outline and the footer (round 6)", () => {
  const steps = { ...stepsData, steps: stepsData.steps.map((step) => step.n === 15 ? { ...step, lab: "rep" as const } : step) };
  const completed = Array.from({ length: 15 }, (_, index) => index + 1);
  const view = (reportCurrent: boolean) => <>
    <CourseSidebar stepsData={steps} current={2}
      completion={{ steps: [], completed, completed_count: 15, total: 15 }}
      materialGate={null} onNavigate={() => {}} reportExists reportState="graded" reportCurrent={reportCurrent} />
    <StepFooter steps={steps.steps} step={steps.steps[1]} next={steps.steps[2]} stageName="测试阶段" current={2}
      completedSteps={new Set(completed)} reportCurrent={reportCurrent} onNavigate={() => {}} />
  </>;
  const { container, rerender } = render(view(false));
  const badge = () => container.querySelector('[aria-label^="步骤 15："] .step-badge')!;
  const dot = () => container.querySelectorAll<HTMLButtonElement>(".fdot")[14];
  expect(badge().textContent).toBe("✓");
  expect(badge().className).toContain("partial");
  expect(dot().className).toBe("fdot partial");
  expect(container.querySelector('[aria-label^="步骤 15："] .step-row-status')!.textContent).toContain("报告需更新");
  // The teacher has a report, so the count stays; the mark says it needs another hand-in.
  expect(container.textContent).toContain("完成进度 15/15");
  rerender(view(true));
  expect(badge().className).toContain("done");
  expect(dot().className).toBe("fdot done");
});

test("the sidebar and the task card share one status vocabulary", () => {
  const { container } = render(<CourseSidebar stepsData={stepsData} current={2}
    completion={{ steps: [], completed: [1], completed_count: 1, total: 15 }}
    materialGate={[{ step: 3 }] as never} onNavigate={() => {}} currentMaterialStatus="saving" />);
  const status = (n: number) => container.querySelector(`[aria-label^="步骤 ${n}："] .step-row-status`)!.textContent;
  expect(status(1)).toBe("理解题已完成 · 报告材料已齐全");
  expect(status(2)).toBe("理解题未完成 · 报告材料保存中");
  expect(status(3)).toBe("理解题未完成 · 报告材料未齐全");
  expect(container.querySelector(".sidebar-steps")!.textContent).toBe("共 15 步");
  expect(container.querySelector(".sidebar-sub")!.textContent).toBe("完成进度 1/15");
});

test("the sidebar names step 15's status after the analysis answers it counts", () => {
  const withReport = { ...stepsData, steps: stepsData.steps.map((step) => step.n === 15 ? { ...step, lab: "rep" as const } : step) };
  const { container } = render(<CourseSidebar stepsData={withReport} current={2}
    completion={{ steps: [], completed: [1], completed_count: 1, total: 15 }}
    materialGate={[{ step: 15 }] as never} onNavigate={() => {}} />);
  const status = (n: number) => container.querySelector(`[aria-label^="步骤 ${n}："] .step-row-status`)!.textContent;
  expect(status(15)).toContain("你的分析未完成");
  expect(status(15)).not.toContain("报告材料");
  expect(status(3)).toBe("理解题未完成 · 报告材料已齐全");
});

test("header and footer name steps as 步骤 n, and every footer dot has a visible label", () => {
  const steps = stepsData.steps;
  const { container } = render(<>
    <StepHeader step={steps[1]} previous={steps[0]} next={steps[2]} stageName="测试阶段" totalSteps={15} onNavigate={() => {}} />
    <StepFooter steps={steps} step={steps[1]} next={steps[2]} stageName="测试阶段" current={2} completedSteps={new Set([1])} onNavigate={() => {}} />
  </>);
  expect(container.querySelector(".step-count")!.textContent).toBe("步骤 2 / 15");
  const dots = [...container.querySelectorAll<HTMLButtonElement>(".fdot")];
  expect(dots).toHaveLength(15);
  expect(dots[2].title).toBe("步骤 3：步骤3");
});

test("a footer dot is amber where the sidebar's tick is: the quiz passed, the step's material missing", () => {
  const steps = stepsData.steps;
  const props = { stepsData, completion: { steps: [], completed: [1, 3], completed_count: 2, total: 15 }, materialGate: [{ step: 3, title: "", missing: ["记录"] }], onNavigate: () => {} };
  const { container } = render(<>
    <CourseSidebar {...props} current={2} />
    <StepFooter steps={steps} step={steps[1]} next={steps[2]} stageName="测试阶段" current={2} completedSteps={new Set([1, 3])} materialGate={props.materialGate} onNavigate={() => {}} />
  </>);
  const dots = [...container.querySelectorAll<HTMLButtonElement>(".fdot")];
  expect(dots.slice(0, 4).map((dot) => dot.className)).toEqual(["fdot done", "fdot on", "fdot partial", "fdot"]);
  expect(container.querySelector('[aria-label^="步骤 3："] .step-badge')!.className).toContain("partial");
});

test("a demo student's password button keeps its name and explains why it cannot be used", () => {
  const previous = process.env.VITE_DEMO_MODE;
  process.env.VITE_DEMO_MODE = "1";
  try {
    const ref = { current: null };
    render(<StudentTopbar user={{ username: "student07", name: "学生", role: "student", account_id: 7 }} meta={null}
      introTriggerRef={ref} passwordTriggerRef={ref} onShowIntro={() => {}} onRequestPasswordChange={() => {}} onLogout={() => {}} />);
    const password = screen.getByRole("button", { name: "修改密码" });
    expect(password.getAttribute("aria-disabled")).toBe("true");
    expect(password.title).toBe("演示账号不能修改密码");
    expect(screen.getByRole("button", { name: "退出登录" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("口令");
  } finally {
    if (previous === undefined) delete process.env.VITE_DEMO_MODE;
    else process.env.VITE_DEMO_MODE = previous;
  }
});

test("the narrow-window notice says what to do in one line", () => {
  render(<NarrowWindowNotice />);
  expect(screen.getByRole("note").textContent).toBe("窗口较窄：请左右滚动，或放宽窗口、缩小浏览器缩放");
});

test("student topbar always displays the full system name without an abbreviated short variant", () => {
  const ref = { current: null };
  const { container } = render(<StudentTopbar user={{ username: "student01", name: "学生", role: "student" }} meta={null}
    introTriggerRef={ref} passwordTriggerRef={ref} onShowIntro={() => {}} onRequestPasswordChange={() => {}} onLogout={() => {}} />);
  const heading = screen.getByRole("heading", { level: 1, name: SYSTEM_NAME });
  expect(heading.textContent).toBe(SYSTEM_NAME);
  expect(heading.getAttribute("title")).toBe(SYSTEM_NAME);
  expect(container.querySelector(".brand-name-short")).toBeNull();
  expect(screen.getByRole("img", { name: SYSTEM_NAME })).toBeTruthy();
});

test("5-stage horizontal guidance bar tracks per-stage progress and jumps to the first unfinished step", () => {
  const fiveStageData: StepsResponse = {
    stages: { "1": "数据接入", "2": "指标计算", "3": "图表比较", "4": "关税回归", "5": "实验报告" },
    steps: Array.from({ length: 15 }, (_, index) => {
      const n = index + 1;
      const stage = n === 1 ? 1 : n <= 5 ? 2 : n <= 9 ? 3 : n <= 14 ? 4 : 5;
      return {
        n, stage, lab: n === 15 ? "rep" as const : "ind" as const, status: "done" as const,
        title: `步骤${n}`, goal: "", tasks: ["一", "二", "三"], concept: "", tip: "", deps: [],
        handoff: { input: "", action: "", output: "" },
      };
    }),
  };
  const jumped: number[] = [];
  // Stage 1 done (step 1); Stage 2 has step 2 done, step 3 quiz passed but material missing, steps 4-5 incomplete.
  render(
    <CourseStageStepper
      stepsData={fiveStageData}
      current={2}
      completedSteps={new Set([1, 2, 3])}
      materialGate={[{ step: 3, title: "步骤3", missing: ["记录"] }]}
      onNavigate={(n) => { jumped.push(n); }}
    />,
  );
  const nav = screen.getByRole("navigation", { name: "实验五阶段进度引导" });
  const buttons = [...nav.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons).toHaveLength(5);
  expect(buttons[0].className).toContain("stage-stepper-btn--done");
  expect(buttons[0].textContent).toContain("1/1");
  expect(buttons[1].getAttribute("aria-current")).toBe("step");
  expect(buttons[1].className).toContain("stage-stepper-btn--active");
  expect(buttons[1].textContent).toContain("1/4");
  expect(buttons[2].className).toContain("stage-stepper-btn--future");
  expect(buttons[2].textContent).toContain("0/4");

  // Stage 1 (all done) jumps to its first step (1); Stage 2 jumps to step 3 (quiz passed, material missing); Stage 4 jumps to step 10.
  buttons[0].click();
  buttons[1].click();
  buttons[3].click();
  expect(jumped).toEqual([1, 3, 10]);

  expect(stageTargetStep(
    fiveStageData.steps.filter((s) => s.stage === 2),
    new Set([2, 3, 4, 5]),
    null,
    1,
  )).toBe(2);
});

test("StepHeader ← 上一步 uses aria-disabled instead of native disabled so focus stays on the button when arriving at Step 1", () => {
  const steps = stepsData.steps;
  const navigated: number[] = [];
  const { rerender } = render(
    <StepHeader step={steps[1]} previous={steps[0]} next={steps[2]} stageName="测试阶段" totalSteps={15} onNavigate={(n) => navigated.push(n)} />,
  );
  const prevBtn = screen.getByRole("button", { name: "← 上一步" }) as HTMLButtonElement;
  expect(prevBtn.disabled).toBe(false);
  expect(prevBtn.getAttribute("aria-disabled")).toBe("false");
  prevBtn.focus();
  expect(document.activeElement).toBe(prevBtn);

  fireEvent.click(prevBtn);
  expect(navigated).toEqual([1]);

  rerender(
    <StepHeader step={steps[0]} previous={undefined} next={steps[1]} stageName="测试阶段" totalSteps={15} onNavigate={(n) => navigated.push(n)} />,
  );
  expect(prevBtn.disabled).toBe(false);
  expect(prevBtn.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(prevBtn);

  // Clicking while aria-disabled at Step 1 is a no-op
  fireEvent.click(prevBtn);
  expect(navigated).toEqual([1]);
});
