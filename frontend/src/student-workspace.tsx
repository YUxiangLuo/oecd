import {
  useEffect,
  useRef,
  useMemo,
  type MouseEvent,
  type RefObject,
} from "react";
import { AccountPasswordModal } from "./account-password";
import {
  CourseSidebar,
  CourseStageStepper,
  StepFooter,
  StepHeader,
  StudentTopbar,
} from "./app-shell";
import { IntroOverlay } from "./intro";
import { StepErrorBoundary } from "./error-boundary";
import { LabRouter } from "./lab-router";
import { QuizPanel, type QuizDraftStore } from "./step-quiz";
import {
  focusStepMaterial,
  focusStepQuiz,
  focusStepSelector,
  materialStatusForStep,
  REPORT_REFLECTION_ANCHOR_ID,
  REPORT_SUBMIT_ANCHOR_ID,
  reportMaterialStatus,
  stepPrimaryActionLabel,
  STEP_PRIMARY_ACTION_ID,
  STEP_QUIZ_ACTION_ID,
  StepTaskCard,
} from "./step-task-card";
import { SyncProblemBanner, SyncProblemContext, type SyncProblem } from "./sync-problem";
import { ToastHost } from "./toast";
import type { AuthUser, Meta, StepsResponse, StepStateApi } from "./types";
import type { SessionApi } from "./use-session";
import { defaultPartner } from "./labs/steps/viz/indicator-model";
import { sameJsonValue } from "./session-store";
import { showToast } from "./toast";

export const RESTORED_EDITS_TOAST = "已恢复上次未保存的修改";
export const STUDENT_INITIAL_PASSWORD_HINT = "你还在使用老师发给你的初始密码。为保护你的实验记录和报告，请改成只有你知道的密码（至少 12 个字符）。";

/** Edits kept when the login expired were put back on the saved record: say so once per restore (a remount of
 *  the workspace with the same count does not repeat it). */
const shownRestores = { count: 0 };
export function useRestoredEditsToast(restoredEdits: number): void {
  useEffect(() => {
    if (restoredEdits <= shownRestores.count) return;
    shownRestores.count = restoredEdits;
    showToast(RESTORED_EDITS_TOAST);
  }, [restoredEdits]);
}

export function stepMainContentId(step: number): string {
  return `step-${step}-main-content`;
}

export function focusStepMainContent(
  event: Pick<MouseEvent<HTMLAnchorElement>, "preventDefault">,
  target: Pick<HTMLElement, "focus" | "scrollTo"> | null,
): void {
  if (!target) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  target.scrollTo({ top: 0, left: 0, behavior: "auto" });
}

export function StudentWorkspaceSkipLink({
  targetId,
  targetRef,
}: {
  targetId: string;
  targetRef: RefObject<HTMLElement | null>;
}) {
  return (
    <a
      className="skip-to-step-content"
      href={`#${targetId}`}
      onClick={(event) => focusStepMainContent(event, targetRef.current)}
    >
      跳到本步内容
    </a>
  );
}

/** Why the opened step is not the one a ?step= link named; the student can dismiss it. */
export function StepLinkNotice({ text, onDismiss }: { text: string | null; onDismiss?: () => void }) {
  if (!text) return null;
  return (
    <div className="tipbox student-first-step" role="status">
      <span>{text}</span>
      {onDismiss && <button type="button" className="secondary" onClick={onDismiss}>知道了</button>}
    </div>
  );
}

interface StudentWorkspaceProps {
  user: AuthUser;
  meta: Meta | null;
  stepsData: StepsResponse;
  current: number;
  /** Why the step a link asked for was not the one opened; shown until dismissed or the step changes. */
  stepNotice?: string | null;
  onDismissStepNotice?: () => void;
  session: SessionApi;
  stepState: StepStateApi;
  completedSteps: Set<number>;
  showIntro: boolean;
  showPasswordChange: boolean;
  contentRef: RefObject<HTMLElement | null>;
  introTriggerRef: RefObject<HTMLButtonElement | null>;
  /** The intro opened by itself after login; closing it returns focus to the step content. */
  introAuto?: boolean;
  onNavigateStep: (step: number) => void;
  onShowIntro: () => void;
  onCloseIntro: () => void;
  onRequestPasswordChange: () => void;
  onClosePasswordChange: () => void;
  onPasswordChanged: () => void;
  onLogout: () => void;
}

/** Loaded student course shell. Data loading and all state ownership stay in App. */
/**
 * The comparison a step opens with before it saves its own, carried from the latest earlier step that has one.
 * Steps 2–5 record one country: steps 3–5 carry that country.
 * Steps 6–9 compare country A with up to four others: they carry an earlier step 6–9 list as it is, and from a
 * steps 2–5 record take its country as A, with the default comparison country B.
 */
export function carriedComparisonFor(
  step: number,
  current: readonly string[],
  savedComparison: (prior: number) => unknown,
  countries: readonly string[] = [],
): string[] {
  return carriedComparisonSource(step, current, savedComparison, countries)?.compared ?? [];
}

/**
 * The countries a step 2–9 left on screen: steps 6–8 save their selection (`browse_selection`) and step 9 its
 * countries (`network_browse`) whether or not the chart could be recorded, so these win over the recorded `compared`.
 */
export function latestComparison(data: unknown): unknown {
  if (typeof data !== "object" || data === null) return undefined;
  const { browse_selection: browse, network_browse: network, compared } = data as Record<string, unknown>;
  if (typeof browse === "object" && browse !== null && typeof (browse as { first?: unknown }).first === "string") {
    const { first, second, others } = browse as { first: string; second?: unknown; others?: unknown };
    return [first, ...(Array.isArray(others) ? others : typeof second === "string" ? [second] : [])];
  }
  if (typeof network === "object" && network !== null && Array.isArray((network as { countries?: unknown }).countries)) {
    return (network as { countries: unknown[] }).countries;
  }
  return compared;
}

function firstCountry(candidates: unknown): string | null {
  if (!Array.isArray(candidates)) return null;
  const first = candidates.find((code) => typeof code === "string" && code !== "" && code !== "ROW");
  return typeof first === "string" ? first : null;
}

/** {@link carriedComparisonFor} with the earlier step it came from, so a step can say where its country came from. */
export function carriedComparisonSource(
  step: number,
  current: readonly string[],
  savedComparison: (prior: number) => unknown,
  countries: readonly string[] = [],
): { compared: string[]; from: number } | null {
  const singleCountry = step <= 5;
  if (step < 3 || step > 9 || current.length >= (singleCountry ? 1 : 2)) return null;
  const listOf = (candidates: unknown): string[] => Array.isArray(candidates)
    ? candidates.filter((code, index): code is string =>
      typeof code === "string" && code !== "" && code !== "ROW" && candidates.indexOf(code) === index)
    : [];
  const partnerOf = (country: string) => (countries.length ? defaultPartner(countries.filter((code) => code !== "ROW"), country) : "");
  // Steps 2–5 carry the latest earlier country, and opening a step records it, so the nearest earlier record may
  // itself be a carry: the earliest of the consecutive steps 2–5 holding the same country is where it was picked.
  const pickedIn = (prior: number, country: string) => {
    let from = prior;
    while (from > 2 && firstCountry(savedComparison(from - 1)) === country) from -= 1;
    return from;
  };
  for (let prior = step - 1; prior >= 2; prior -= 1) {
    const candidates = savedComparison(prior);
    if (!Array.isArray(candidates)) continue;
    const unique = listOf(candidates);
    if (prior <= 5) {
      if (unique.length === 0) continue;
      const from = pickedIn(prior, unique[0]);
      if (singleCountry) return { compared: unique.slice(0, 1), from };
      const partner = partnerOf(unique[0]);
      return { compared: partner ? [unique[0], partner] : [unique[0]], from };
    }
    if (unique.length >= 2) {
      const compared = unique.slice(0, 5);
      // Steps 6–9 record the carried list as they open too: walk back through the consecutive steps holding it.
      let from = prior;
      while (from > 6 && sameJsonValue(listOf(savedComparison(from - 1)).slice(0, 5), compared)) from -= 1;
      // Step 6 may hold the steps 2–5 country with its default comparison country: that is where it was picked.
      if (from === 6 && compared.length === 2 && compared[1] === partnerOf(compared[0])) {
        for (let earlier = 5; earlier >= 2; earlier -= 1) {
          const country = firstCountry(savedComparison(earlier));
          if (country == null) continue;
          if (country === compared[0]) from = pickedIn(earlier, country);
          break;
        }
      }
      return { compared, from };
    }
  }
  return null;
}

export function StudentWorkspace({
  user,
  meta,
  stepsData,
  current,
  stepNotice = null,
  onDismissStepNotice,
  session,
  stepState,
  completedSteps,
  showIntro,
  showPasswordChange,
  contentRef,
  introTriggerRef,
  introAuto = false,
  onNavigateStep,
  onShowIntro,
  onCloseIntro,
  onRequestPasswordChange,
  onClosePasswordChange,
  onPasswordChanged,
  onLogout,
}: StudentWorkspaceProps) {
  const quizDrafts = useMemo<QuizDraftStore>(() => new Map(), [user.account_id]);
  const steps = stepsData.steps;
  const totalSteps = steps.length;
  const stepIndex = steps.findIndex((item) => item.n === current);
  const passwordTriggerRef = useRef<HTMLButtonElement>(null);
  // A save problem that clears (retry, automatic resave when back online) unmounts its banner and the
  // button that had focus; continue from the step content instead of <body>.
  const hadSyncError = useRef(false);
  useEffect(() => {
    const failing = Boolean(session.syncError);
    if (hadSyncError.current && !failing && (document.activeElement == null || document.activeElement === document.body)) {
      // An open fullscreen panel is a dialog: keep focus inside it rather than behind it.
      const panel = document.querySelector<HTMLElement>(".fullscreen-panel--expanded .fullscreen-panel-surface");
      if (panel) {
        if (!panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
        panel.focus({ preventScroll: true });
      } else contentRef.current?.focus();
    }
    hadSyncError.current = failing;
  }, [session.syncError, contentRef]);
  useRestoredEditsToast(session.restoredEdits ?? 0);
  if (stepIndex < 0) {
    return <div style={{ padding: 40 }} className="error-box">步骤不存在，请从课程大纲重新选择。</div>;
  }
  const step = steps[stepIndex];
  const stageName = stepsData.stages[String(step.stage)];
  const prevStep = steps[stepIndex - 1];
  const nextStep = steps[stepIndex + 1];
  const presentationCompletion = session.completion;
  const presentationCompletedSteps = completedSteps;
  const mainContentId = stepMainContentId(step.n);
  const materialChanged = session.hasMaterialChanges(step.n);
  const materialSaving = materialChanged && (session.unsynced || session.syncing);
  const materialSaveFailed = materialChanged && Boolean(session.saveError);
  const materialStatus = step.lab === "rep"
    ? reportMaterialStatus(session.reportGate, materialSaving, materialSaveFailed)
    : materialStatusForStep(step.n, session.materialGate, materialSaving, materialSaveFailed);
  const navigateWithFocus = (n: number) => {
    // Move keyboard focus to the newly opened step's main region.
    onNavigateStep(n);
    window.requestAnimationFrame(() => contentRef.current?.focus({ preventScroll: true }));
  };
  const quizPanel = (
    <QuizPanel
      key={`quiz:${step.n}`}
      draftStore={quizDrafts}
      step={step}
      state={stepState}
      onRefresh={session.refreshLearning}
      materialStatus={materialStatus}
      onRecordMaterials={step.n >= 1 && step.n <= 14
        ? () => { focusStepMaterial(contentRef.current, step); }
        : undefined}
      next={nextStep}
      onNavigate={navigateWithFocus}
    />
  );
  const quiz = step.quiz
    ? <div id={STEP_QUIZ_ACTION_ID} tabIndex={-1} className="step-quiz-anchor">{quizPanel}</div>
    : quizPanel;
  const earlierMissingCount = step.lab === "rep"
    ? (session.reportGate?.filter((item) => item.step < 15).length ?? 0)
    : 0;
  const currentComparison = session.getStep<{ compared?: string[] }>(step.n)?.compared ?? [];
  // Steps 3–9 record their country (steps 3–5) or comparison (steps 6–9) as soon as they open, so a step
  // visited for the first time starts from the country used in the latest earlier step instead of the default
  // CHN (and USA). Once the step saves its own, that one is used.
  const carried = carriedComparisonSource(step.n, currentComparison,
    (prior) => latestComparison(session.getStep(prior)), meta?.countries ?? []);
  const carriedComparison = carried?.compared ?? [];
  const labState: typeof stepState = carried && carriedComparison.length >= 1
    ? {
      ...stepState,
      // Lets the step say where its opening country came from (steps 3–5 show it beside the country select).
      carriedFrom: carried.from,
      data: {
        ...(stepState.data ?? {}),
        compared: carriedComparison,
        country: typeof stepState.data?.country === "string" ? stepState.data.country : carriedComparison[0],
      },
    }
    : stepState;

  const syncProblem: SyncProblem = {
    error: session.syncError,
    conflict: session.syncConflict,
    syncing: session.syncing,
    autoRetry: session.autoRetry,
    act: () => {
      if (!session.syncConflict) {
        void session.syncNow().catch(() => {});
        return;
      }
      // The hook confirms before discarding unsaved edits and reloading the page.
      void session.resolveSyncConflict().catch(() => {});
    },
  };

  return (
    <SyncProblemContext.Provider value={syncProblem}>
      <div className="layout" inert={showIntro || session.reportOperation ? true : undefined}>
        <StudentWorkspaceSkipLink targetId={mainContentId} targetRef={contentRef} />
        {/* Always mounted, so a step change is announced even though focus stays in the sidebar. */}
        <span className="sr-only" role="status" aria-live="polite">已进入步骤 {step.n}：{step.title}</span>
        <StudentTopbar
          user={user}
          meta={meta}
          introTriggerRef={introTriggerRef}
          passwordTriggerRef={passwordTriggerRef}
          onShowIntro={onShowIntro}
          onRequestPasswordChange={onRequestPasswordChange}
          onLogout={onLogout}
        />

        <div className="main">
          <CourseSidebar
            stepsData={stepsData}
            current={current}
            completion={presentationCompletion}
            materialGate={session.materialGate}
            onNavigate={onNavigateStep}
            reportExists={session.report != null}
            reportState={session.report?.state}
            reportCurrent={session.reportCurrent}
            currentMaterialStatus={materialStatus}
          />

          <div className="workarea">
            <SyncProblemBanner problem={syncProblem} />
            {session.localViewWarning && <p className="tipbox" role="status">{session.localViewWarning}</p>}
            <StepLinkNotice text={stepNotice} onDismiss={onDismissStepNotice} />
            {user.initial_password && <section className="tipbox student-first-step" aria-label="初始密码提示">
              <span>{STUDENT_INITIAL_PASSWORD_HINT}</span>
              <button type="button" className="secondary" onClick={onRequestPasswordChange}>立即修改密码</button>
            </section>}
            <StepHeader
              step={step}
              previous={prevStep}
              next={nextStep}
              stageName={stageName}
              totalSteps={totalSteps}
              onNavigate={onNavigateStep}
            />
            <div className="content-row">
              <main
                id={mainContentId}
                ref={contentRef}
                className="content"
                tabIndex={-1}
                aria-labelledby="current-step-heading"
              >
                <div className="content-inner">
                  <CourseStageStepper
                    stepsData={stepsData}
                    current={current}
                    completedSteps={presentationCompletedSteps}
                    materialGate={session.materialGate}
                    currentMaterialStatus={materialStatus}
                    reportCurrent={session.reportCurrent}
                    onNavigate={navigateWithFocus}
                  />
                  <StepTaskCard
                    step={step}
                    complete={presentationCompletedSteps.has(step.n)}
                    materialStatus={materialStatus}
                    reportExists={session.report != null}
                    reportState={session.report?.state}
                    reportCurrent={session.reportCurrent}
                    earlierMissingCount={earlierMissingCount}
                    nextStep={nextStep}
                    onFocusMaterial={() => { focusStepMaterial(contentRef.current, step); }}
                    onFocusQuiz={() => { focusStepQuiz(contentRef.current); }}
                    onNavigateNext={navigateWithFocus}
                    onFocusReportSection={(target) => {
                      focusStepSelector(
                        contentRef.current,
                        target === "analysis"
                          ? [`#${REPORT_REFLECTION_ANCHOR_ID}`, ".report-reflection"]
                          : [`#${REPORT_SUBMIT_ANCHOR_ID}`, ".report-submit-panel"],
                      );
                    }}
                  />
                  <div
                    id={STEP_PRIMARY_ACTION_ID}
                    tabIndex={-1}
                    className="step-primary-action"
                    role="region"
                    aria-label={stepPrimaryActionLabel(step)}
                  >
                    {/* Changing steps draws the step's content afresh. */}
                    <StepErrorBoundary resetKey={`${step.n}`}>
                      <LabRouter
                        key={`lab:${step.n}`}
                        step={step}
                        steps={steps}
                        quiz={step.lab === "reg" ? quiz : undefined}
                        meta={meta}
                        state={labState}
                        report={session.report}
                        reportCurrent={session.reportCurrent}
                        reportGate={session.reportGate}
                        sessionStatus={session.status}
                        sessionUnsynced={session.unsynced}
                        sessionSyncing={session.syncing}
                        reportActions={session}
                        onNavigateStep={onNavigateStep}
                        getStep={session.getStep}
                        getConfirmedStep={session.getConfirmedStep}
                      />
                    </StepErrorBoundary>
                  </div>
                  {/* A regression step shows its quiz right after the result (inside the lab); other steps below it. */}
                  {step.lab !== "reg" && quiz}
                </div>
              </main>

            </div>

            <StepFooter
              steps={steps}
              step={step}
              next={nextStep}
              stageName={stageName}
              current={current}
              completedSteps={presentationCompletedSteps}
              materialGate={session.materialGate}
              currentMaterialStatus={materialStatus}
              reportCurrent={session.reportCurrent}
              onNavigate={(n) => {
                // The footer sits below the step: after moving on, keyboard focus starts at the new step's top.
                onNavigateStep(n);
                window.requestAnimationFrame(() => contentRef.current?.focus({ preventScroll: true }));
              }}
            />
          </div>
        </div>
        {/* 学生端 ToastHost:与教师端实例互斥,任一时刻只挂载一个。 */}
        <ToastHost />
      </div>
      {session.reportOperation && (
        <div className="modal-scrim">
          <div className="modal-card" role="status" tabIndex={-1} ref={(node) => node?.focus()}>
            <div className="modal-body">
              <b>{session.reportOperation === "submit" ? "正在提交报告…" : "正在保存并生成报告…"}</b>
              <p>请稍候，完成前暂不能修改材料或切换步骤。</p>
            </div>
          </div>
        </div>
      )}
      {showIntro && (
        <IntroOverlay
          user={user}
          meta={meta}
          stepsData={stepsData}
          returnFocusRef={introAuto ? contentRef : introTriggerRef}
          onDone={onCloseIntro}
        />
      )}
      {showPasswordChange && (
        <AccountPasswordModal
          onClose={onClosePasswordChange}
          onChanged={onPasswordChanged}
          returnFocusRef={passwordTriggerRef}
        />
      )}
    </SyncProblemContext.Provider>
  );
}
