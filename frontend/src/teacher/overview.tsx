import { useEffect, useState } from "react";
import { ScrollableRegion } from "../a11y";
import { api } from "../api";
import { useAsync } from "../labs/shared";
import { showToast } from "../toast";
import type { AcademicSemester, StepsResponse, StudentRow, StudentStatusFilter } from "../types";
import { userFacingRequestError } from "../user-facing-error";
import { AcademicFilters, matchesAcademicFilter, UNASSIGNED_CLASS } from "./academic-filter";
import { triggerBlobDownload } from "./export";
import { summarizeStudents } from "./students";
import { EmptyState, LoadFailure, Toolbar, useRefetchOnVisible } from "./ui";

export interface StepMetaBrief {
  n: number;
  stage: number;
  stageName: string;
  title: string;
}

const DEFAULT_STAGE_NAMES: Record<number, string> = {
  1: "数据接入",
  2: "指标计算",
  3: "图表比较",
  4: "关税回归",
  5: "实验报告",
};

const DEFAULT_STEP_META: readonly StepMetaBrief[] = [
  { n: 1, stage: 1, stageName: "数据接入", title: "OECD ICIO 数据浏览" },
  { n: 2, stage: 2, stageName: "指标计算", title: "GVC 总贸易流分解指标" },
  { n: 3, stage: 2, stageName: "指标计算", title: "GVC 生产分解指标" },
  { n: 4, stage: 2, stageName: "指标计算", title: "GVC 长度分解指标" },
  { n: 5, stage: 2, stageName: "指标计算", title: "全球生产网络指标" },
  { n: 6, stage: 3, stageName: "图表比较", title: "GVC 贸易流指标可视化" },
  { n: 7, stage: 3, stageName: "图表比较", title: "GVC 生产指标可视化" },
  { n: 8, stage: 3, stageName: "图表比较", title: "GVC 长度指标可视化" },
  { n: 9, stage: 3, stageName: "图表比较", title: "网络指标可视化" },
  { n: 10, stage: 4, stageName: "关税回归", title: "认识关税暴露 X" },
  { n: 11, stage: 4, stageName: "关税回归", title: "贸易流回归" },
  { n: 12, stage: 4, stageName: "关税回归", title: "生产回归" },
  { n: 13, stage: 4, stageName: "关税回归", title: "长度回归" },
  { n: 14, stage: 4, stageName: "关税回归", title: "网络回归" },
  { n: 15, stage: 5, stageName: "实验报告", title: "生成实验报告" },
];

export interface ScoreBucket {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface ScoreStats {
  count: number;
  avg: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  passCount: number;
  passRate: number | null;
  excellentCount: number;
  excellentRate: number | null;
  buckets: ScoreBucket[];
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function computeScoreStats(students: readonly StudentRow[]): ScoreStats {
  const scores = students
    .filter((s) => s.report_state === "graded" && s.score != null)
    .map((s) => s.score as number)
    .sort((a, b) => a - b);
  const buckets: ScoreBucket[] = [
    { label: "90–100", min: 90, max: 100, count: 0 },
    { label: "80–89", min: 80, max: 89, count: 0 },
    { label: "70–79", min: 70, max: 79, count: 0 },
    { label: "60–69", min: 60, max: 69, count: 0 },
    { label: "<60", min: 0, max: 59, count: 0 },
  ];
  for (const score of scores) {
    const bucket = buckets.find((b) => score >= b.min && score <= b.max);
    if (bucket) bucket.count += 1;
  }
  const n = scores.length;
  if (!n) {
    return {
      count: 0, avg: null, median: null, min: null, max: null,
      passCount: 0, passRate: null, excellentCount: 0, excellentRate: null, buckets,
    };
  }
  const avg = round1(scores.reduce((sum, v) => sum + v, 0) / n);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? scores[mid] : round1((scores[mid - 1] + scores[mid]) / 2);
  const passCount = scores.filter((v) => v >= 60).length;
  const excellentCount = scores.filter((v) => v >= 85).length;
  return {
    count: n,
    avg,
    median,
    min: scores[0],
    max: scores[n - 1],
    passCount,
    passRate: round1((passCount / n) * 100),
    excellentCount,
    excellentRate: round1((excellentCount / n) * 100),
    buckets,
  };
}

export interface StepFunnelItem {
  step: number;
  stage: number;
  stageName: string;
  title: string;
  completed: number;
  missing: number;
  rate: number;
}

export function computeStepFunnel(
  students: readonly StudentRow[],
  stepsMeta: readonly StepMetaBrief[] = DEFAULT_STEP_META,
): { items: StepFunnelItem[]; bottleneck: StepFunnelItem | null } {
  const total = students.length;
  const counts = new Map<number, number>();
  for (const student of students) {
    for (const step of student.verified_completed_steps) {
      counts.set(step, (counts.get(step) ?? 0) + 1);
    }
  }
  const items: StepFunnelItem[] = stepsMeta.map((meta) => {
    const completed = counts.get(meta.n) ?? 0;
    const missing = Math.max(0, total - completed);
    const rate = total > 0 ? round1((completed / total) * 100) : 0;
    return { step: meta.n, stage: meta.stage, stageName: meta.stageName, title: meta.title, completed, missing, rate };
  });
  if (total === 0) return { items, bottleneck: null };
  // Largest drop-off from the previous step (starting from cohort size at step 1), tie-breaking by earlier step.
  let bottleneck: StepFunnelItem | null = null;
  let maxDrop = 0;
  let previous = total;
  for (const item of items) {
    const drop = Math.max(0, previous - item.completed);
    if (drop > maxDrop) {
      maxDrop = drop;
      bottleneck = item;
    }
    previous = item.completed;
  }
  if (!bottleneck) {
    const lowest = items.reduce((best, item) => (item.completed < best.completed ? item : best), items[0]);
    if (lowest && lowest.missing > 0) bottleneck = lowest;
  }
  return { items, bottleneck };
}

export interface ClassComparisonRow {
  key: string;
  label: string;
  semesterId: number | null;
  classId: number | null;
  total: number;
  startedCount: number;
  startedRate: number;
  avgSteps: number;
  submittedCount: number;
  submittedRate: number;
  gradedCount: number;
  avgScore: number | null;
  medianScore: number | null;
}

function makeComparisonRow(
  key: string,
  label: string,
  semesterId: number | null,
  classId: number | null,
  cohort: readonly StudentRow[],
): ClassComparisonRow {
  const total = cohort.length;
  const summary = summarizeStudents(cohort);
  const startedCount = total - summary.notStarted;
  const submittedCount = summary.pending + summary.graded;
  const avgSteps = total ? round1(cohort.reduce((sum, s) => sum + s.verified_completed_count, 0) / total) : 0;
  const scores = computeScoreStats(cohort);
  return {
    key,
    label,
    semesterId,
    classId,
    total,
    startedCount,
    startedRate: total ? round1((startedCount / total) * 100) : 0,
    avgSteps,
    submittedCount,
    submittedRate: total ? round1((submittedCount / total) * 100) : 0,
    gradedCount: summary.graded,
    avgScore: scores.avg,
    medianScore: scores.median,
  };
}

export function computeClassComparison(
  students: readonly StudentRow[],
  semesters: readonly AcademicSemester[],
  selectedSemesterId: number | null,
): ClassComparisonRow[] {
  const rows: ClassComparisonRow[] = [];
  const targetSemesters = selectedSemesterId != null
    ? semesters.filter((s) => s.id === selectedSemesterId)
    : semesters.filter((s) => s.is_active);
  const showSemesterPrefix = targetSemesters.length > 1;
  const matchedIds = new Set<number>();
  for (const semester of targetSemesters) {
    for (const group of semester.classes) {
      if (!group.is_active && selectedSemesterId == null) continue;
      const cohort = students.filter((s) => matchesAcademicFilter(s.enrollments, semester.id, group.id));
      for (const student of cohort) matchedIds.add(student.id);
      const label = `${showSemesterPrefix ? `${semester.name} · ` : ""}${group.name}${group.is_active ? "" : "（已归档）"}`;
      rows.push(makeComparisonRow(`c-${semester.id}-${group.id}`, label, semester.id, group.id, cohort));
    }
  }
  if (selectedSemesterId == null) {
    const archivedOnly = students.filter((s) => s.enrollments.length > 0 && !matchedIds.has(s.id));
    if (archivedOnly.length > 0) {
      rows.push(makeComparisonRow("archived-only", "仅在归档班级", null, null, archivedOnly));
    }
  }
  const unassigned = selectedSemesterId != null
    ? students.filter((s) => matchesAcademicFilter(s.enrollments, selectedSemesterId, UNASSIGNED_CLASS))
    : students.filter((s) => s.enrollments.length === 0);
  if (unassigned.length > 0) {
    rows.push(makeComparisonRow(
      "unassigned",
      selectedSemesterId != null ? "该学期未分班" : "未分班学生",
      selectedSemesterId,
      selectedSemesterId != null ? UNASSIGNED_CLASS : null,
      unassigned,
    ));
  }
  return rows;
}

const STAGE_COLORS: Record<number, string> = {
  1: "#4b47e0",
  2: "#3b6fd8",
  3: "#1d8a7a",
  4: "#7c52d6",
  5: "#12a150",
};

function GradingDonut({ total, submitted, graded }: { total: number; submitted: number; graded: number }) {
  const pending = Math.max(0, submitted - graded);
  const unsubmitted = Math.max(0, total - submitted);
  const r = 52;
  const c = 2 * Math.PI * r;
  const gradedLen = submitted > 0 ? (graded / submitted) * c : 0;
  const pendingLen = submitted > 0 ? (pending / submitted) * c : 0;
  const pct = submitted > 0 ? Math.round((graded / submitted) * 100) : 0;
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 140 140" className="donut-svg" role="img" aria-label={`已评阅 ${graded} 份，待评阅 ${pending} 份，共提交 ${submitted} 份`}>
        <circle cx="70" cy="70" r={r} fill="none" stroke="#eef0f5" strokeWidth="16" />
        {pending > 0 && (
          <circle
            cx="70"
            cy="70"
            r={r}
            fill="none"
            stroke="#eda100"
            strokeWidth="16"
            strokeLinecap="butt"
            strokeDasharray={`${pendingLen} ${c - pendingLen}`}
            strokeDashoffset={-gradedLen}
            transform="rotate(-90 70 70)"
          />
        )}
        {graded > 0 && (
          <circle
            cx="70"
            cy="70"
            r={r}
            fill="none"
            stroke="#12a150"
            strokeWidth="16"
            strokeLinecap="butt"
            strokeDasharray={`${gradedLen} ${c - gradedLen}`}
            transform="rotate(-90 70 70)"
          />
        )}
        <text x="70" y="66" textAnchor="middle" className="donut-num">{pct}%</text>
        <text x="70" y="86" textAnchor="middle" className="donut-cap">已评阅</text>
      </svg>
      <div className="donut-legend">
        <span><i style={{ background: "#12a150" }} />已评阅 {graded} 份</span>
        <span><i style={{ background: "#eda100" }} />待评阅 {pending} 份</span>
        <span><i style={{ background: "#d5d8e2" }} />未提交 {unsubmitted} 人</span>
      </div>
    </div>
  );
}

function StepFunnelChart({
  items,
  total,
  bottleneckStep,
  onSelectStep,
}: {
  items: readonly StepFunnelItem[];
  total: number;
  bottleneckStep: number | null;
  onSelectStep?: (step: number) => void;
}) {
  const W = 680;
  const H = 196;
  const pad = { l: 34, r: 12, t: 22, b: 36 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const colW = iw / Math.max(1, items.length);
  const barW = Math.min(28, colW - 8);
  const maxVal = Math.max(1, total);
  const y = (v: number) => pad.t + ih - (v / maxVal) * ih;
  const ticks = total > 0 ? [0, Math.round(total / 2), total] : [0, 1];
  const uniqueTicks = [...new Set(ticks)];
  return (
    <ScrollableRegion className="chart-scroll" label="15 步完成漏斗图，可横向滚动">
      <svg viewBox={`0 0 ${W} ${H}`} className="funnel-svg" role="img" aria-label={`15 步完成人数统计，共 ${total} 名学生`}>
        {uniqueTicks.map((tick) => (
          <g key={tick}>
            <line x1={pad.l} x2={W - pad.r} y1={y(tick)} y2={y(tick)} stroke="#eef0f5" />
            <text x={pad.l - 6} y={y(tick) + 3} textAnchor="end" className="axis-lab">{tick}</text>
          </g>
        ))}
        {items.map((item, idx) => {
          const cx = pad.l + idx * colW + colW / 2;
          const barX = cx - barW / 2;
          const barH = total > 0 ? Math.max(item.completed > 0 ? 4 : 0, (item.completed / maxVal) * ih) : 0;
          const barY = pad.t + ih - barH;
          const isBottleneck = bottleneckStep === item.step && item.missing > 0;
          const fill = STAGE_COLORS[item.stage] ?? "#4b47e0";
          const label = `步骤 ${item.step} ${item.title}：已完成 ${item.completed}/${total} 人（${item.rate}%），未完成 ${item.missing} 人${onSelectStep ? "，点击查看未完成学生" : ""}`;
          return (
            <g
              key={item.step}
              className={onSelectStep ? "funnel-bar-group interactive" : "funnel-bar-group"}
              role={onSelectStep ? "button" : undefined}
              tabIndex={onSelectStep ? 0 : undefined}
              aria-label={label}
              onClick={() => onSelectStep?.(item.step)}
              onKeyDown={(event) => {
                if (!onSelectStep) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectStep(item.step);
                }
              }}
            >
              <title>{label}</title>
              <rect x={barX} y={pad.t} width={barW} height={ih} rx="5" fill="#f3f5fa" />
              {barH > 0 && (
                <rect
                  x={barX}
                  y={barY}
                  width={barW}
                  height={barH}
                  rx="5"
                  fill={fill}
                  stroke={isBottleneck ? "#c96a00" : undefined}
                  strokeWidth={isBottleneck ? 2 : undefined}
                />
              )}
              <text x={cx} y={Math.max(12, barY - 5)} textAnchor="middle" className="funnel-val">
                {item.completed}
              </text>
              <text x={cx} y={H - 18} textAnchor="middle" className={isBottleneck ? "axis-lab funnel-bottleneck-lab" : "axis-lab"}>
                S{item.step}
              </text>
              <text x={cx} y={H - 6} textAnchor="middle" className="axis-lab">
                {Math.round(item.rate)}%
              </text>
            </g>
          );
        })}
      </svg>
      <div className="chart-legend overview-stage-legend">
        {Object.entries(DEFAULT_STAGE_NAMES).map(([stage, name]) => (
          <span key={stage}><i style={{ background: STAGE_COLORS[Number(stage)] }} />{name}</span>
        ))}
      </div>
    </ScrollableRegion>
  );
}

export function OverviewTab({
  onInspectStudents,
  onGoToReports,
}: {
  onInspectStudents?: (filter: {
    semesterId?: number | null;
    classId?: number | null;
    statusFilter?: StudentStatusFilter;
    stepMissing?: number | null;
  }) => void;
  onGoToReports?: (filter: {
    semesterId: number | null;
    classId: number | null;
    state: "pending";
  }) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [semesterId, setSemesterId] = useState<number | null>(null);
  const [classId, setClassId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const { data: studentsData, error: studentsError, status: studentsStatus, retry: retryStudents } = useAsync<{ students: StudentRow[] }>(
    () => api.classroom.students(),
    [refresh],
    { keepPreviousData: true },
  );
  const { data: academicData, error: academicError, retry: retryAcademic } = useAsync(
    () => api.classroom.semesters(),
    [refresh],
    { keepPreviousData: true },
  );
  const { data: stepsData } = useAsync<StepsResponse>(
    () => api.steps(),
    [],
    { keepPreviousData: true },
  );
  useRefetchOnVisible(() => setRefresh((value) => value + 1));
  useEffect(() => {
    setExportError(null);
  }, [semesterId, classId, refresh]);

  if ((studentsError || academicError) && (!studentsData || !academicData)) {
    return (
      <LoadFailure
        what={studentsError ? "学生数据" : "学期列表"}
        error={(studentsError ?? academicError)!}
        onRetry={() => {
          if (studentsError) retryStudents();
          if (academicError) retryAcademic();
        }}
      />
    );
  }
  if (!studentsData || !academicData) {
    return <p className="muted" role="status">正在加载教学概览…</p>;
  }

  const allStudents = studentsData.students;
  const semesters = academicData.semesters;
  const filtered = allStudents.filter((s) => matchesAcademicFilter(s.enrollments, semesterId, classId));
  const summary = summarizeStudents(filtered);
  const scoreStats = computeScoreStats(filtered);
  const stepsMeta: StepMetaBrief[] = stepsData?.steps?.length
    ? stepsData.steps.map((step) => ({
      n: step.n,
      stage: step.stage,
      stageName: stepsData.stages[String(step.stage)] ?? DEFAULT_STAGE_NAMES[step.stage] ?? "",
      title: step.title,
    }))
    : [...DEFAULT_STEP_META];
  const { items: funnelItems, bottleneck } = computeStepFunnel(filtered, stepsMeta);
  const comparisonRows = computeClassComparison(allStudents, semesters, semesterId);

  const total = summary.total;
  const startedCount = total - summary.notStarted;
  const submittedCount = summary.pending + summary.graded;
  const avgSteps = total > 0 ? round1(filtered.reduce((sum, s) => sum + s.verified_completed_count, 0) / total) : 0;
  const allStepsCompletedCount = filtered.filter((s) => s.verified_completed_count === s.verified_total_steps).length;
  const maxBucket = Math.max(1, ...scoreStats.buckets.map((b) => b.count));

  const handleExport = async () => {
    if (exporting || total === 0) return;
    setExporting(true);
    setExportError(null);
    try {
      const { blob, filename } = await api.classroom.exportStudentsCsv({ term_id: semesterId, class_id: classId });
      triggerBlobDownload(blob, filename);
      showToast(`已导出当前范围 ${total} 名学生的进度与成绩 CSV`);
    } catch (cause) {
      setExportError(userFacingRequestError(cause, "导出 CSV 失败"));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="teacher-overview">
      <Toolbar>
        <AcademicFilters
          semesters={semesters}
          semesterId={semesterId}
          classId={classId}
          onSemesterChange={(value) => { setExportError(null); setSemesterId(value); }}
          onClassChange={(value) => { setExportError(null); setClassId(value); }}
        />
        <div className="toolbar-actions">
          <button type="button" onClick={() => { setExportError(null); setRefresh((v) => v + 1); }}>刷新数据</button>
          <button type="button" disabled={exporting || total === 0} onClick={() => void handleExport()}>
            {exporting ? "导出中…" : "导出当前范围 CSV"}
          </button>
        </div>
      </Toolbar>
      {exportError && <div className="error-box" role="alert">{exportError}</div>}
      <p className="muted list-refreshing" role="status">{studentsStatus === "loading" ? "正在刷新教学概览…" : ""}</p>

      {total === 0 ? (
        <EmptyState
          icon="📊"
          title={allStudents.length ? "当前筛选范围暂无学生" : "暂无学生数据"}
          hint={allStudents.length ? "请切换学期或班级筛选" : "请先在“学生与进度”中添加或批量导入学生"}
        />
      ) : (
        <>
          <div className="kpi-row" aria-label="教学核心指标">
            <div className="kpi-card">
              <span className="kpi-ic indigo" aria-hidden="true">👥</span>
              <div className="kpi-body">
                <div className="kpi-num">{total}</div>
                <div className="kpi-label">学生人数</div>
                <div className="kpi-sub">已开始 {startedCount} 人（{round1((startedCount / total) * 100)}%）</div>
              </div>
            </div>
            <div className="kpi-card">
              <span className="kpi-ic indigo" aria-hidden="true">🧭</span>
              <div className="kpi-body">
                <div className="kpi-num">{avgSteps}<span className="kpi-unit">/15</span></div>
                <div className="kpi-label">平均完成步数</div>
                <div className="kpi-sub">15 步全完成 {allStepsCompletedCount} 人</div>
              </div>
            </div>
            <div className="kpi-card">
              <span className="kpi-ic green" aria-hidden="true">📤</span>
              <div className="kpi-body">
                <div className="kpi-num">{submittedCount}</div>
                <div className="kpi-label">已提交报告</div>
                <div className="kpi-sub">提交率 {round1((submittedCount / total) * 100)}%</div>
              </div>
            </div>
            <div className="kpi-card">
              <span className="kpi-ic amber" aria-hidden="true">⏳</span>
              <div className="kpi-body">
                <div className="kpi-num">{summary.pending}</div>
                <div className="kpi-label">待评阅报告</div>
                <div className="kpi-sub">
                  {summary.pending > 0 && onGoToReports ? (
                    <button
                      type="button"
                      className="link-inline"
                      onClick={() => onGoToReports({ semesterId, classId, state: "pending" })}
                    >
                      去评阅 →
                    </button>
                  ) : "已全部评阅"}
                </div>
              </div>
            </div>
            <div className="kpi-card">
              <span className="kpi-ic green" aria-hidden="true">⭐</span>
              <div className="kpi-body">
                <div className="kpi-num">{scoreStats.avg ?? "—"}</div>
                <div className="kpi-label">已评阅平均分</div>
                <div className="kpi-sub">
                  {scoreStats.count > 0
                    ? `中位数 ${scoreStats.median} · 及格率 ${scoreStats.passRate}%`
                    : "暂无已评阅报告"}
                </div>
              </div>
            </div>
          </div>

          <div className="panel-grid">
            <section className="panel wide" aria-label="15 步完成漏斗">
              <div className="panel-head">
                <span className="panel-ic" aria-hidden="true">🧭</span>
                <span>15 步完成漏斗</span>
                <span className="panel-tag">步骤 1–14 理解题通过 / 步骤 15 已提交报告</span>
              </div>
              {bottleneck && (
                <div className="overview-bottleneck" role="note">
                  <span>
                    当前主要卡点：<b>步骤 {bottleneck.step} · {bottleneck.title}</b>（已完成 {bottleneck.completed}/{total} 人，未完成 {bottleneck.missing} 人）
                  </span>
                  {onInspectStudents && (
                    <button
                      type="button"
                      className="sm"
                      onClick={() => onInspectStudents({ semesterId, classId, statusFilter: "all", stepMissing: bottleneck.step })}
                    >
                      查看未完成学生
                    </button>
                  )}
                </div>
              )}
              <StepFunnelChart
                items={funnelItems}
                total={total}
                bottleneckStep={bottleneck?.step ?? null}
                onSelectStep={onInspectStudents ? (step) => onInspectStudents({ semesterId, classId, statusFilter: "all", stepMissing: step }) : undefined}
              />
              <p className="muted panel-note">
                步骤 1–14 按当前题库理解题答对计，步骤 15 按已提交报告计；查看单个学生的“报告材料齐全”情况请在“学生与进度”中点击进度条。
              </p>
            </section>

            <section className="panel" aria-label="成绩分布与统计">
              <div className="panel-head">
                <span className="panel-ic" aria-hidden="true">📊</span>
                <span>成绩分布与统计</span>
                <span className="panel-tag">已评阅 {scoreStats.count} 份</span>
              </div>
              {scoreStats.count === 0 ? (
                <p className="muted panel-empty">暂无已评阅成绩</p>
              ) : (
                <>
                  <div className="bucket-bars">
                    {scoreStats.buckets.map((bucket) => (
                      <div key={bucket.label} className="bucket-row">
                        <span className="bucket-label">{bucket.label}</span>
                        <div className="bucket-track">
                          <div className="bucket-bar" style={{ width: `${(bucket.count / maxBucket) * 100}%` }} />
                        </div>
                        <span className="bucket-count">{bucket.count}</span>
                      </div>
                    ))}
                  </div>
                  <dl className="score-stat-grid">
                    <div><dt>平均分</dt><dd>{scoreStats.avg}</dd></div>
                    <div><dt>中位数</dt><dd>{scoreStats.median}</dd></div>
                    <div><dt>最低 / 最高</dt><dd>{scoreStats.min} / {scoreStats.max}</dd></div>
                    <div><dt>及格率（≥60）</dt><dd>{scoreStats.passRate}%（{scoreStats.passCount}人）</dd></div>
                    <div><dt>优秀率（≥85）</dt><dd>{scoreStats.excellentRate}%（{scoreStats.excellentCount}人）</dd></div>
                  </dl>
                </>
              )}
            </section>

            <section className="panel" aria-label="报告提交与评阅进度">
              <div className="panel-head">
                <span className="panel-ic" aria-hidden="true">🖊️</span>
                <span>报告提交与评阅进度</span>
                <span className="panel-tag">已提交 {submittedCount} / {total}</span>
              </div>
              <GradingDonut total={total} submitted={submittedCount} graded={summary.graded} />
              {onInspectStudents && (
                <div className="overview-quick-links">
                  <button type="button" className="sm" onClick={() => onInspectStudents({ semesterId, classId, statusFilter: "not_started", stepMissing: null })}>
                    未开始（{summary.notStarted}）
                  </button>
                  <button type="button" className="sm" onClick={() => onInspectStudents({ semesterId, classId, statusFilter: "in_progress", stepMissing: null })}>
                    已开始未提交（{summary.inProgress}）
                  </button>
                  <button type="button" className="sm" onClick={() => onInspectStudents({ semesterId, classId, statusFilter: "pending", stepMissing: null })}>
                    待评阅（{summary.pending}）
                  </button>
                  <button type="button" className="sm" onClick={() => onInspectStudents({ semesterId, classId, statusFilter: "graded", stepMissing: null })}>
                    已评阅（{summary.graded}）
                  </button>
                </div>
              )}
            </section>

            {classId == null && comparisonRows.length > 0 && (
              <section className="panel wide" aria-label="班级进度与成绩对比">
                <div className="panel-head">
                  <span className="panel-ic" aria-hidden="true">🏫</span>
                  <span>班级进度与成绩对比</span>
                  <span className="panel-tag">共 {comparisonRows.length} 个分组</span>
                </div>
                <ScrollableRegion className="table-wrap" label="班级进度与成绩对比表">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th>班级</th>
                        <th>人数</th>
                        <th>已开始率</th>
                        <th>平均步数</th>
                        <th>报告提交率</th>
                        <th>已评阅</th>
                        <th>平均分</th>
                        <th>中位数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparisonRows.map((row) => (
                        <tr key={row.key}>
                          <td>
                            {onInspectStudents && row.semesterId != null ? (
                              <button
                                type="button"
                                className="link-inline"
                                onClick={() => onInspectStudents({
                                  semesterId: row.semesterId,
                                  classId: row.classId,
                                  statusFilter: "all",
                                  stepMissing: null,
                                })}
                              >
                                {row.label}
                              </button>
                            ) : row.label}
                          </td>
                          <td>{row.total}</td>
                          <td>{row.startedRate}%</td>
                          <td>
                            <span className="step-cell">
                              <span className="mini-track"><span className="mini-bar" style={{ width: `${(row.avgSteps / 15) * 100}%` }} /></span>
                              {row.avgSteps}/15
                            </span>
                          </td>
                          <td>{row.submittedRate}%（{row.submittedCount}）</td>
                          <td>{row.gradedCount}</td>
                          <td>{row.avgScore ?? "—"}</td>
                          <td>{row.medianScore ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableRegion>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
