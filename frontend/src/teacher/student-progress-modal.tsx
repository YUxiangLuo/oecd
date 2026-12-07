import type { ReactNode } from "react";
import { ScrollableRegion } from "../a11y";
import { api } from "../api";
import { useAsync } from "../labs/shared";
import type { AcademicSemester, StudentProgressDetail, StudentRow } from "../types";
import { enrollmentLabel } from "./academic-filter";
import { LoadFailure, Modal, StatusPill } from "./ui";

const fmtTime = (value: string | null | undefined) => (value ? value.slice(0, 16).replace("T", " ") : "—");

function reportPill(state: StudentProgressDetail["report"]["state"]) {
  if (state === "graded") return <StatusPill tone="ok">已评阅</StatusPill>;
  if (state === "pending") return <StatusPill tone="warn">待评阅</StatusPill>;
  if (state === "draft") return <StatusPill tone="muted">草稿（未提交）</StatusPill>;
  return <StatusPill tone="muted">未生成</StatusPill>;
}

export function StudentProgressModal({
  student,
  semesters,
  refreshNotice,
  onClose,
  onOpenReport,
}: {
  student: StudentRow;
  semesters: readonly AcademicSemester[];
  refreshNotice?: ReactNode;
  onClose: () => void;
  onOpenReport?: (accountId: number) => void;
}) {
  const { data, error, retry } = useAsync<StudentProgressDetail>(
    () => api.classroom.studentProgress(student.id),
    [student.id],
  );
  const canOpenReport = Boolean(
    onOpenReport && (data?.report.state === "pending" || data?.report.state === "graded"),
  );
  return (
    <Modal title={`${student.display_name}（${student.username}）· 学习明细`} width={780} onClose={onClose}>
      <div className="progress-modal">
        {refreshNotice}
        {error && <LoadFailure what="学习明细" error={error} onRetry={retry} />}
        {!error && !data && <p className="muted" role="status">正在加载 15 步学习明细…</p>}
        {data && (
          <>
            <div className="progress-modal-meta">
              <div className="progress-modal-identity">
                <span><b>学号：</b>{data.student.student_no || "—"}</span>
                <span>
                  <b>班级：</b>
                  {data.student.enrollments.length
                    ? data.student.enrollments.map((item) => enrollmentLabel(item, semesters)).join("；")
                    : "未分班"}
                </span>
                <span><b>最近操作：</b>{fmtTime(data.student.last_valid_activity)}</span>
              </div>
              <div className="progress-modal-report">
                {reportPill(data.report.state)}
                {data.report.score != null && <span className="progress-modal-score">{data.report.score} 分</span>}
                {data.report.report_outdated && (
                  <small className="report-outdated-note">提交后改过记录，未重交</small>
                )}
                {canOpenReport && (
                  <button
                    type="button"
                    className="primary sm"
                    onClick={() => {
                      onClose();
                      onOpenReport?.(data.student.id);
                    }}
                  >
                    去评阅报告
                  </button>
                )}
              </div>
            </div>

            <ul className="progress-modal-kpis" aria-label="完成汇总">
              <li>
                <span>总进度</span>
                <b>{data.summary.verified_completed_count}/{data.summary.verified_total_steps}</b>
              </li>
              <li>
                <span>理解题（步骤 1–14）</span>
                <b>{data.summary.quiz_passed_count}/{data.summary.quiz_total_steps}</b>
              </li>
              <li>
                <span>报告材料（步骤 1–14）</span>
                <b>{data.summary.material_ready_count}/{data.summary.material_total_steps}</b>
              </li>
              <li>
                <span>步骤 15 分析</span>
                <b>{data.summary.analysis_ready_count}/{data.summary.analysis_total_fields}</b>
              </li>
              <li>
                <span>报告生成门槛</span>
                <b>
                  {data.summary.report_ready
                    ? <StatusPill tone="ok">已满足</StatusPill>
                    : <StatusPill tone="warn">仍有缺项</StatusPill>}
                </b>
              </li>
            </ul>

            <ScrollableRegion className="table-wrap progress-modal-table" label="15 步学习进度明细">
              <table className="data-table compact">
                <thead>
                  <tr>
                    <th>步骤</th>
                    <th>理解题</th>
                    <th>报告材料</th>
                    <th>已选对象 / 模型与缺项</th>
                  </tr>
                </thead>
                <tbody>
                  {data.steps.map((item) => (
                    <tr key={item.step}>
                      <td className="progress-step-col">
                        <span className="progress-step-num">{String(item.step).padStart(2, "0")}</span>
                        <div>
                          <b>{item.title}</b>
                          <small className="muted">{item.stage_name}</small>
                        </div>
                      </td>
                      <td>
                        {item.step === 15 ? (
                          item.complete
                            ? <StatusPill tone="ok">已提交</StatusPill>
                            : <StatusPill tone="muted">未提交</StatusPill>
                        ) : item.quiz_passed ? (
                          <StatusPill tone="ok">通过</StatusPill>
                        ) : (
                          <StatusPill tone="muted">未通过</StatusPill>
                        )}
                      </td>
                      <td>
                        {item.material_ready
                          ? <StatusPill tone="ok">{item.step === 15 ? "已达标" : "已齐全"}</StatusPill>
                          : <StatusPill tone="warn">{item.step === 15 ? "待补充" : "待补齐"}</StatusPill>}
                      </td>
                      <td className="progress-detail-col">
                        {item.material_summary && <div className="progress-summary-line">{item.material_summary}</div>}
                        {item.country_labels.length > 0 && (
                          <div className="progress-tags">
                            {item.country_labels.map((label) => <span key={label} className="progress-tag">{label}</span>)}
                          </div>
                        )}
                        {item.custom_model && (
                          <div className="progress-model-note">
                            <StatusPill tone="info">选做模型</StatusPill>
                            <span>{item.custom_model.name}（Y：{item.custom_model.baseline_label} · {item.custom_model.specification}）</span>
                          </div>
                        )}
                        {(item.quiz_missing.length > 0 || item.material_missing.length > 0) && (
                          <ul className="progress-missing-list">
                            {item.quiz_missing.map((msg) => <li key={`q-${msg}`}>理解题：{msg}</li>)}
                            {item.material_missing.map((msg) => <li key={`m-${msg}`}>{item.step === 15 ? "分析" : "材料"}：{msg}</li>)}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableRegion>

            <section className="progress-reflection" aria-label="步骤 15 原创分析进度">
              <h4>步骤 15 原创分析字数核对</h4>
              <div className="progress-reflection-grid">
                {data.reflection.map((item) => (
                  <div key={item.key} className="progress-reflection-card">
                    <div className="progress-reflection-head">
                      <b>{item.label}</b>
                      <StatusPill tone={item.ready ? "ok" : "warn"}>
                        {item.length} / 最低 {item.min_length} 字
                      </StatusPill>
                    </div>
                    {item.preview ? (
                      <ScrollableRegion className="progress-reflection-preview" label={`${item.label}内容预览`}>
                        {item.preview}
                      </ScrollableRegion>
                    ) : (
                      <p className="muted">尚未填写</p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>关闭</button>
        </div>
      </div>
    </Modal>
  );
}
