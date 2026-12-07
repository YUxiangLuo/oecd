import type { Step } from "./types";

export const STEP_PRIMARY_ACTION_ID = "step-primary-action";
export const STEP_MATERIAL_ACTION_ID = "step-material-action";
export const STEP_QUIZ_ACTION_ID = "step-quiz-action";
export const REPORT_REFLECTION_ANCHOR_ID = "report-reflection-title";
export const REPORT_SUBMIT_ANCHOR_ID = "report-submit-actions";

export function stepTaskTitleId(step: number): string {
  return `step-task-title-${step}`;
}

export function stepPrimaryActionLabel(step: Pick<Step, "title">): string {
  return `${step.title} · 操作区`;
}

export type StepMaterialStatus = "checking" | "saving" | "unsynced" | "ready" | "missing";

export const MATERIAL_STATUS_LABELS: Record<StepMaterialStatus, string> = {
  checking: "检查中", saving: "保存中", unsynced: "未保存", ready: "已齐全", missing: "未齐全",
};

/** Step 15 has no report material of its own: its status counts the student's three analysis answers. */
export const ANALYSIS_STATUS_LABELS: Record<StepMaterialStatus, string> = {
  ...MATERIAL_STATUS_LABELS, ready: "已完成", missing: "未完成",
};

/** The second status of a step, named after what it counts: 报告材料 (steps 1–14) or 你的分析 (step 15). */
export function stepMaterialStatusText(step: Pick<Step, "lab">, status: StepMaterialStatus): { name: string; value: string } {
  return step.lab === "rep"
    ? { name: "你的分析", value: ANALYSIS_STATUS_LABELS[status] }
    : { name: "报告材料", value: MATERIAL_STATUS_LABELS[status] };
}

export function materialStatusForStep(
  step: number,
  materialGate: Array<{ step: number }> | null,
  saving = false,
  saveFailed = false,
): StepMaterialStatus {
  if (saveFailed) return "unsynced";
  if (materialGate === null) return "checking";
  if (saving) return "saving";
  return materialGate.some((item) => item.step === step) ? "missing" : "ready";
}

/** Step 15's chip ("你的分析") counts only step 15's own items, the three analysis answers: steps 1–14 have
 * their own chips and the gate card lists them. Counting them here made the chip read 未齐全 next to a card
 * saying the material was complete. The sidebar counts the same step-15 items. */
export function reportMaterialStatus(
  reportGate: Array<{ step: number }> | null,
  saving = false,
  saveFailed = false,
): StepMaterialStatus {
  if (saveFailed) return "unsynced";
  if (reportGate === null) return "checking";
  if (saving) return "saving";
  return reportGate.some((item) => item.step >= 15) ? "missing" : "ready";
}

export function focusStepPrimaryAction(content: HTMLElement | null, targetId = STEP_PRIMARY_ACTION_ID): boolean {
  const target = content?.querySelector<HTMLElement>(`#${targetId}`) ?? null;
  if (!content || !target) return false;
  if (target instanceof HTMLDetailsElement) target.open = true;
  const top = content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - 12;
  target.focus({ preventScroll: true });
  content.scrollTo({
    top: Math.max(0, top),
    left: 0,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  return true;
}

const NATURALLY_FOCUSABLE = "button, a[href], input, select, textarea";

/** Scroll the nested course pane to the first matching element and move focus to it cleanly. */
export function focusStepSelector(content: HTMLElement | null, selectors: readonly string[]): boolean {
  if (!content) return false;
  let target: HTMLElement | null = null;
  for (const selector of selectors) {
    const candidate = content.querySelector<HTMLElement>(selector);
    if (candidate) {
      target = candidate;
      break;
    }
  }
  if (!target) return false;
  let ancestor: HTMLElement | null = target;
  while (ancestor && ancestor !== content) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
    ancestor = ancestor.parentElement;
  }
  if (!target.matches(NATURALLY_FOCUSABLE) && !target.hasAttribute("tabindex")) {
    target.tabIndex = -1;
  }
  const top = content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - 12;
  target.focus({ preventScroll: true });
  content.scrollTo({
    top: Math.max(0, top),
    left: 0,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  return true;
}

/** Jump from QuizPanel or StepTaskCard directly to where the current step records its report material. */
export function focusStepMaterial(
  content: HTMLElement | null,
  step: Pick<Step, "n" | "lab">,
  materialStatus?: StepMaterialStatus,
): boolean {
  if (step.lab === "rep") {
    return focusStepSelector(content, [".report-roadmap", `#${STEP_PRIMARY_ACTION_ID}`]);
  }
  const isUnsynced =
    materialStatus === "unsynced" ||
    Boolean(content?.querySelector(`#${STEP_MATERIAL_ACTION_ID} .material-card-sync[role="alert"]`));
  if (isUnsynced) {
    return focusStepSelector(content, [
      `#${STEP_MATERIAL_ACTION_ID} .material-card-sync button:not([disabled])`,
      `#${STEP_MATERIAL_ACTION_ID} button:not([disabled])`,
      `#${STEP_MATERIAL_ACTION_ID}`,
      ".material-card",
      `#${STEP_PRIMARY_ACTION_ID}`,
    ]);
  }
  if (step.lab === "reg") {
    return focusStepSelector(content, [
      ".reg-run-card .run-btn:not([disabled])",
      `#${STEP_MATERIAL_ACTION_ID}`,
      ".material-card",
      `#${STEP_PRIMARY_ACTION_ID}`,
    ]);
  }
  if (step.lab === "viz") {
    return focusStepSelector(content, [
      `#${STEP_MATERIAL_ACTION_ID} button.material-card-action:not([disabled])`,
      `#${STEP_MATERIAL_ACTION_ID}`,
      ".material-card",
      `#${STEP_PRIMARY_ACTION_ID}`,
    ]);
  }
  return focusStepSelector(content, [`#${STEP_MATERIAL_ACTION_ID}`, ".material-card", `#${STEP_PRIMARY_ACTION_ID}`]);
}

/** Jump smoothly to the current step's QuizPanel anchor. */
export function focusStepQuiz(content: HTMLElement | null): boolean {
  return focusStepSelector(content, [`#${STEP_QUIZ_ACTION_ID} h3`, `#${STEP_QUIZ_ACTION_ID}`, ".quiz-box"]);
}

/** Shown on material cards once the report is submitted (steps that record automatically). The task card itself
 * says nothing about it: the material card of each step is the one place that does. */
export const MATERIAL_LOCKED_NOTE = "报告已提交：浏览不再自动改动报告材料。";
export const MATERIAL_LOCKED_ACTION = "改用当前图表作为报告材料（之后需在步骤 15 更新报告）";
/** Steps 6–9 record on request: the button under recordable charts, its label once the chart is the material, the
 * replacement wording after submission, and the sentence for a chart that has no readings to record. */
export const RECORD_CHART_ACTION = "把这张图记为本步报告材料";
export const RECORDED_CHART_LABEL = "已记录为本步报告材料";
export const REPLACE_MATERIAL_ACTION = "替换报告材料（之后需在步骤 15 更新报告）";
export const NO_READINGS_NOTE = "这张图没有可记录的读数条目。";
export const NOT_RECORDED_HINT = "尚未记录：请选择有可记录读数的图表，再点“把这张图记为本步报告材料”。";
/** After the student re-uses a choice as material on a submitted report: what to do next (as step 13 says). */
export const MATERIAL_RECHOSEN_NEXT = "请到步骤 15 更新报告并重新提交给老师。";

type ReportState = "draft" | "pending" | "graded";

/**
 * Step 15 status: a report that no longer matches the saved records needs updating, not generating;
 * a current report says where it stands with the teacher (生成 alone is not 提交).
 */
/** Step 15's report status: whether one exists, whether it still matches the record (`current`, the server's
 *  report_current), and its state. A handed-in report changed afterwards reads 需更新; the step still counts as done. */
export function reportStatusLabel(current: boolean | null | undefined, reportExists: boolean, reportState?: ReportState | null): string {
  if (!reportExists) return "未生成";
  if (current === false) return "需更新";
  return reportState === "graded" ? "已评阅" : reportState === "pending" ? "待评阅" : reportState === "draft" ? "草稿（未提交）" : "已生成";
}

export type StepFlowPhaseState = "done" | "active" | "pending";
export type StepFlowActionKind = "material" | "quiz" | "next" | "report-analysis" | "report-draft" | "report-submit";

export interface StepFlowGuide {
  phases: Array<{ key: string; num: string; label: string; state: StepFlowPhaseState }>;
  action: { kind: StepFlowActionKind; label: string } | null;
}

/** Compute the live 3-phase flow state and next concrete action for the current step. */
export function stepFlowGuide({
  step,
  complete,
  materialStatus,
  reportExists = false,
  reportCurrent,
  earlierMissingCount = 0,
  nextStep,
}: {
  step: Pick<Step, "n" | "lab">;
  complete: boolean;
  materialStatus: StepMaterialStatus;
  reportExists?: boolean;
  reportCurrent?: boolean | null;
  earlierMissingCount?: number;
  nextStep?: Pick<Step, "n" | "title">;
}): StepFlowGuide {
  const busy = materialStatus === "checking" || materialStatus === "saving";
  if (step.lab === "rep") {
    const prepReady = materialStatus === "ready" && earlierMissingCount === 0;
    const hasCurrentReport = reportExists && reportCurrent !== false;
    const submitted = complete && reportCurrent !== false;
    const phases: StepFlowGuide["phases"] = [
      { key: "prep", num: "①", label: "补齐材料与分析", state: prepReady ? "done" : "active" },
      { key: "draft", num: "②", label: "生成草稿", state: submitted || hasCurrentReport ? "done" : prepReady ? "active" : "pending" },
      { key: "submit", num: "③", label: "提交报告", state: submitted ? "done" : prepReady && hasCurrentReport ? "active" : "pending" },
    ];
    let action: StepFlowGuide["action"] = null;
    if (!busy) {
      if (earlierMissingCount > 0) action = { kind: "material", label: "查看缺项清单" };
      else if (materialStatus === "unsynced") action = { kind: "report-analysis", label: "去重试保存" };
      else if (materialStatus === "missing") action = { kind: "report-analysis", label: "去填写分析" };
      else if (!hasCurrentReport) action = { kind: "report-draft", label: reportExists && reportCurrent === false ? "去更新报告" : "去生成草稿" };
      else if (!submitted) action = { kind: "report-submit", label: "去提交报告" };
    }
    return { phases, action };
  }

  const materialReady = materialStatus === "ready";
  const phases: StepFlowGuide["phases"] = [
    { key: "material", num: "①", label: "准备材料", state: materialReady ? "done" : "active" },
    { key: "quiz", num: "②", label: "理解题", state: complete ? "done" : materialReady ? "active" : "pending" },
    { key: "next", num: "③", label: "下一步", state: materialReady && complete ? "active" : "pending" },
  ];
  let action: StepFlowGuide["action"] = null;
  if (!busy) {
    if (materialStatus === "unsynced") {
      action = { kind: "material", label: "去重试保存" };
    } else if (!materialReady) {
      const label = step.lab === "viz" ? "去记录图表材料" : step.lab === "reg" ? "去运行默认回归" : "去补齐材料";
      action = { kind: "material", label };
    } else if (!complete) {
      action = { kind: "quiz", label: "去答理解题" };
    } else if (nextStep) {
      action = { kind: "next", label: `前往步骤 ${nextStep.n} →` };
    }
  }
  return { phases, action };
}

export function StepTaskCard({
  step,
  complete,
  materialStatus,
  reportExists = false,
  reportState,
  reportCurrent,
  earlierMissingCount = 0,
  nextStep,
  onFocusMaterial,
  onFocusQuiz,
  onNavigateNext,
  onFocusReportSection,
}: {
  step: Step;
  complete: boolean;
  materialStatus: StepMaterialStatus;
  reportExists?: boolean;
  reportState?: ReportState | null;
  /** Whether the latest report matches the saved record (server report_current). */
  reportCurrent?: boolean | null;
  /** Number of steps 1–14 / global items still missing in step 15's gate. */
  earlierMissingCount?: number;
  nextStep?: Pick<Step, "n" | "title">;
  onFocusMaterial?: () => void;
  onFocusQuiz?: () => void;
  onNavigateNext?: (step: number) => void;
  onFocusReportSection?: (target: "analysis" | "submit") => void;
}) {
  // The server counts step 15 complete only once the report is handed in, so a draft is still to do.
  const done = complete;
  const material = stepMaterialStatusText(step, materialStatus);
  const completionLabel = step.lab === "rep" ? "报告" : "理解题";
  const compact = step.n >= 11 && step.n <= 14 && Boolean(step.regression_outcome);
  const flow = stepFlowGuide({ step, complete, materialStatus, reportExists, reportCurrent, earlierMissingCount, nextStep });
  const actionHandler = !flow.action ? null
    : flow.action.kind === "material" ? (onFocusMaterial ?? null)
    : flow.action.kind === "quiz" ? (onFocusQuiz ?? null)
    : flow.action.kind === "next" && nextStep && onNavigateNext ? (() => onNavigateNext(nextStep.n))
    : flow.action.kind === "report-analysis" && onFocusReportSection ? (() => onFocusReportSection("analysis"))
    : (flow.action.kind === "report-draft" || flow.action.kind === "report-submit") && onFocusReportSection
      ? (() => onFocusReportSection("submit"))
    : null;
  return (
    <section className={`step-task-card${compact ? " compact" : ""}`} aria-labelledby={stepTaskTitleId(step.n)}>
      <div className="step-task-main">
        <div>
          <span className="step-task-kicker">本步任务</span>
          <h3 id={stepTaskTitleId(step.n)} tabIndex={-1}>{step.goal}</h3>
        </div>
        <div className="step-task-statuses" role="group" aria-label="本步状态">
          <span className={done ? "done" : "todo"}>{completionLabel}：{step.lab === "rep" ? reportStatusLabel(reportCurrent, reportExists, reportState) : (complete ? "已完成" : "未完成")}</span>
          <span className={materialStatus === "ready" ? "done" : materialStatus === "missing" || materialStatus === "unsynced" ? "todo" : materialStatus}>
            {material.name}：{material.value}
          </span>
        </div>
      </div>
      {/* Tasks read as one light flow line (steps 11–14 have two short ones). The step's reading caveat
          (step.tip) is deliberately not shown: it distracted students. The concept is taught on the page itself. */}
      <ol className="step-task-list">
        {step.tasks.map((task) => <li key={task}>{task}</li>)}
      </ol>
      <div className="step-flow-bar">
        <div className="step-flow-phases" role="list" aria-label="本步流程">
          {flow.phases.map((phase, index) => (
            <span
              key={phase.key}
              role="listitem"
              className={`step-flow-phase step-flow-phase--${phase.state}`}
              aria-current={phase.state === "active" ? "step" : undefined}
            >
              {index > 0 && <span className="step-flow-arrow" aria-hidden="true">→</span>}
              <span className="step-flow-pill">
                <span aria-hidden="true">{phase.state === "done" ? "✓" : phase.num}</span>
                <span>{phase.label}</span>
              </span>
            </span>
          ))}
        </div>
        {flow.action && actionHandler && (
          <button
            type="button"
            className={`step-flow-action${flow.action.kind === "next" ? " step-flow-action--primary" : ""}`}
            onClick={actionHandler}
          >
            {flow.action.label}
          </button>
        )}
      </div>
    </section>
  );
}
