/** Capture the student-manual screenshots from a running local classroom (1280×960).
 *
 * Accounts come from the environment (never committed):
 *   MANUAL_BASE_URL            default http://127.0.0.1:5173 (Vite dev server proxying /api)
 *   MANUAL_STUDENT / _PASSWORD  a student whose Steps 1–14 are complete and who has no report yet
 *   MANUAL_GATE_STUDENT / _PASSWORD  a student with an incomplete course (material-gate image),
 *                                    whose Step 12 regression has not been run (pre-run image)
 *   MANUAL_TEACHER / _PASSWORD  grades the report for the "graded" image
 *   MANUAL_ONLY_REG=1           re-shoot only figures 13–16 (steps 10–12); the report images are kept
 * The script saves a step-11 workbench model (放入报告), generates and submits MANUAL_STUDENT's report and grades
 * it, so use a test account.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { launchChrome, type Page } from "./manual-chrome";

const root = resolve(import.meta.dir, "../..");
const outDir = resolve(root, "docs/student-manual/screenshots");
const base = (process.env.MANUAL_BASE_URL ?? "http://127.0.0.1:5173").replace(/\/$/, "");
const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
/** MANUAL_ONLY_VIZ=1 re-shoots only the step 6–9 figures (06–09) for MANUAL_STUDENT: no gate student,
 *  no teacher, no report generated. For releases where only the visualization steps changed. */
const onlyViz = process.env.MANUAL_ONLY_VIZ === "1";
const student = { username: need("MANUAL_STUDENT"), password: need("MANUAL_STUDENT_PASSWORD") };
/** MANUAL_ONLY_REG=1 re-shoots only figures 13–16 (steps 10–12) for MANUAL_STUDENT and MANUAL_GATE_STUDENT:
 *  no login page, no steps 1–9, no report generated. */
const onlyReg = process.env.MANUAL_ONLY_REG === "1";
const gate = onlyViz ? student : { username: need("MANUAL_GATE_STUDENT"), password: need("MANUAL_GATE_STUDENT_PASSWORD") };
const teacher = onlyViz || onlyReg ? null : { username: need("MANUAL_TEACHER"), password: need("MANUAL_TEACHER_PASSWORD") };

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const login = async (account: { username: string; password: string }) =>
  (await api("POST", "/api/auth/login", undefined, account)).token as string;

/** Page helpers installed before the app boots; the token makes the tab signed in without the intro. */
const helpers = (token: string | null) => `
  ${token ? `sessionStorage.setItem("gvcsim_token", ${JSON.stringify(token)});` : ""}
  window.__find = (text, scope) => [...(scope || document).querySelectorAll("body *")]
    .filter((el) => el.innerText && el.innerText.includes(text))
    .sort((a, b) => a.innerText.length - b.innerText.length)[0] || null;
  window.__scroll = (el, offset) => {
    const scroller = el.closest(".content") || document.scrollingElement;
    const top = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset;
    scroller.scrollTo(0, Math.max(0, top));
  };
  window.__select = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.__type = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
`;

class DoneEarly extends Error {}

const shots: { file: string; account: string; note: string }[] = [];
async function save(file: string, png: Buffer, account: string, note: string) {
  await writeFile(resolve(outDir, file), png);
  shots.push({ file, account, note });
  console.log(`captured ${file}`);
}

async function signedIn(token: string | null) {
  const page = await chrome.cdp.newPage();
  await page.addInitScript(helpers(token));
  return page;
}
/** Automatic material recording saves shortly after a page mounts (later still when its data is
 *  slow to load); wait for the outline to settle so no figure shows a transient "材料保存中" or
 *  "材料未保存" badge. */
async function settled(page: Page) {
  await Bun.sleep(1200);
  await page.waitFor(`![...document.querySelectorAll(".step-row-status")].some((el) => /保存中|未保存/.test(el.innerText))`, 20_000);
  await Bun.sleep(400);
}
async function open(page: Page, step: number | null, ready: string) {
  await page.goto(step == null ? `${base}/` : `${base}/?step=${step}`);
  await page.waitFor(ready, 45_000);
  await settled(page);
}
async function scrollTo(page: Page, finder: string, offset = 12) {
  await page.eval(`(() => { const el = ${finder}; if (!el) throw new Error("not found: " + ${JSON.stringify(finder)}); window.__scroll(el, ${offset}); return true; })()`);
  await Bun.sleep(600);
  await settled(page);
}
async function clipOf(page: Page, finder: string, pad = 12) {
  return page.eval<{ x: number; y: number; width: number; height: number }>(`(() => {
    const el = ${finder}; if (!el) throw new Error("clip target not found");
    window.__scroll(el, 40);
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, r.x - ${pad}), y: Math.max(0, r.y - ${pad}), width: r.width + ${pad * 2}, height: r.height + ${pad * 2} };
  })()`);
}

await mkdir(outDir, { recursive: true });
const chrome = await launchChrome();
try {
  const studentToken = await login(student);
  const gateToken = onlyViz ? "" : await login(gate);

  // Login page: public, nothing typed.
  let page = await signedIn(null);
  if (!onlyViz && !onlyReg) {
  await open(page, null, `window.__find("登录实验台")`);
  await save("00-login.png", await page.screenshot(), "none", "Public login page; demo prefill only in demo builds.");
  }
  await page.close();

  // Incomplete student: material gate and the pre-run regression view.
  page = await signedIn(gateToken);
  if (!onlyViz) {
  if (!onlyReg) {
  await open(page, 15, `window.__find("还不能生成报告")`);
  await scrollTo(page, `window.__find("1 · 检查实验材料")`, 60);
  await save("15-material-gate.png", await page.screenshot(), gate.username, "Incomplete course: checklist and missing-item entry points.");
  }
  await open(page, 12, `document.querySelector(".group-change-chart svg") && document.querySelector(".reg-run-card .run-btn")`);
  await scrollTo(page, `document.querySelector(".reg-run-card")`, 12);
  await save("11-regression-setup.png", await page.screenshot(), gate.username, "Step 12 before running: taxed vs untaxed group chart and run button.");
  }
  await page.close();

  // Complete student: one image per step.
  page = await signedIn(studentToken);
  if (!onlyViz && !onlyReg) {
  await open(page, 1, `document.querySelector(".material-card--recorded") && document.querySelector("button.db-observation-cell")`);
  await scrollTo(page, `document.querySelector(".material-card")`, 300);
  await save("01-icio.png", await page.screenshot(), student.username, "Step 1 recorded cell.");
  await scrollTo(page, `document.querySelector(".quiz-question")?.closest("section") || document.querySelector(".quiz-question")`, 20);
  await save("01-quiz.png", await page.screenshot(), student.username, "Understanding check (completed).");

  await open(page, 2, `window.__find("01 / 计算方法") && document.querySelector('[aria-label="本步报告材料"]')`);
  await save("02-indicators.png", await page.screenshot(), student.username, "Step 2 method intro with task card.");
  await open(page, 3, `window.__find("02 / 动手拆解") && window.__find("分解明细")`);
  await scrollTo(page, `window.__find("02 / 动手拆解")`, 8);
  await save("03-indicators.png", await page.screenshot(), student.username, "Step 3 hands-on decomposition.");
  await open(page, 4, `window.__find("02 / 动手拆解") && window.__find("分解明细")`);
  await scrollTo(page, `window.__find("02 / 动手拆解")`, 8);
  await save("04-indicators.png", await page.screenshot(), student.username, "Step 4 length decomposition.");
  await open(page, 5, `window.__find("02 / 动手查看") && document.querySelector(".fullscreen-panel table tbody tr")`);
  await scrollTo(page, `window.__find("02 / 动手查看")`, 8);
  await save("05-indicators.png", await page.screenshot(), student.username, "Step 5 centrality table.");

  }

  if (!onlyReg) {
  // Steps 6 and 7 open on their theme view (出口构成 / 四类生产活动); figures 9 and 10 show the 历年变化 view.
  const trendView = `[...document.querySelectorAll('[role=group][aria-label="图表视角"] button')].find((b) => b.textContent === "历年变化")`;
  await open(page, 6, `document.querySelector('[aria-label="本步报告材料"]') && ${trendView}`);
  await page.eval(`(() => { ${trendView}.click(); return true; })()`);
  await page.waitFor(`document.querySelector("main svg[role=img]") && document.querySelector('[aria-label="趋势读数"]')`, 45_000);
  await settled(page);
  await scrollTo(page, `window.__find("当前图表范围") || document.querySelector('[aria-label="当前图表范围"]')`, 140);
  await save("06-visualization.png", await page.screenshot(), student.username, "Step 6 trend; materials were seeded through the public API. Browsing does not automatically replace report materials.");
  await open(page, 7, `document.querySelector('[aria-label="本步报告材料"]') && ${trendView}`);
  await page.eval(`(() => { ${trendView}.click(); return true; })()`);
  await page.waitFor(`document.querySelector("main svg[role=img]") && document.querySelector('[aria-label="趋势读数"]')`, 45_000);
  await settled(page);
  await scrollTo(page, `window.__find("当前图表范围") || document.querySelector('[aria-label="当前图表范围"]')`, 140);
  await save("07-visualization.png", await page.screenshot(), student.username, "Step 7 production chart.");
  await open(page, 8, `document.querySelector('[aria-label="本步报告材料"]') && document.querySelector("main svg[role=img]")`);
  await scrollTo(page, `document.querySelector("main svg[role=img]")`, 140);
  await save("08-visualization.png", await page.screenshot(), student.username, "Step 8 forward/backward lengths.");
  // Figure 12 shows the 历年变化 view even when the student last saved the 行业排名 view.
  await open(page, 9, `document.querySelector('section[aria-label="行业网络指标趋势"]') && ${trendView}`);
  await page.eval(`(() => { ${trendView}.click(); return true; })()`);
  await page.waitFor(`document.querySelector('section[aria-label="行业网络指标趋势"] svg[role=img]')`, 45_000);
  await settled(page);
  await scrollTo(page, `document.querySelector('section[aria-label="行业网络指标趋势"]')`, 8);
  await save("09-network.png", await page.screenshot(), student.username, "Step 9 two-country industry comparison.");
  }

  if (!onlyViz) {
  await open(page, 10, `document.querySelectorAll(".shock-workbench select").length >= 3`);
  await page.eval(`(() => { const s = document.querySelectorAll(".shock-workbench select");
    window.__select(s[0], "CAN"); window.__select(s[1], "AUS"); window.__select(s[2], "C29"); return true; })()`);
  await page.waitFor(`window.__find("AUS 澳大利亚 · C29") && document.querySelector(".teaching-example-summary")`);
  await Bun.sleep(2500);
  // The year table is folded under the example: open it, then frame it.
  const yearTable = `[...document.querySelectorAll(".shock-workbench details")].find((d) => d.querySelector("summary")?.textContent.startsWith("逐年表"))`;
  await page.eval(`(() => { const d = ${yearTable}; d.open = true; return true; })()`);
  await Bun.sleep(400);
  await scrollTo(page, `${yearTable}.querySelector("summary")`, 8);
  await save("10-shocks.png", await page.screenshot(), student.username, "Step 10 year table (Canada vs Australia, motor vehicles: w, τ, X, L1.X and the exchange-rate change) under the example, above the ranking of the taxed countries.");

  await open(page, 11, `document.querySelector(".diverging-bars svg") && document.querySelector(".reg-example-effect")`);
  await scrollTo(page, `document.querySelector(".reg-family-bars") ?? document.querySelector(".diverging-bars")`, 12);
  await save("11-regression-result.png", await page.screenshot(), student.username, "Step 11 after the run: one bar per Y and the sustained-X headline with current and lagged terms and first/second-year readings.");

  // 改模型、对比: open the fold, run the 去掉汇率变动 preset, show its column beside the default model, put it in the report.
  await page.eval(`(() => { const d = document.querySelector(".reg-custom-section"); if (d && !d.open) d.querySelector("summary").click(); return true; })()`);
  await page.waitFor(`[...document.querySelectorAll(".reg-custom-presets button")].some((b) => b.textContent.startsWith("去掉汇率变动"))`, 30_000);
  await page.eval(`(() => { [...document.querySelectorAll(".reg-custom-presets button")].find((b) => b.textContent.startsWith("去掉汇率变动")).click(); return true; })()`);
  await page.waitFor(`[...document.querySelectorAll(".reg-custom-compare-table thead th")].some((th) => th.textContent.includes("本次：去掉汇率变动"))`, 90_000);
  await settled(page);
  await scrollTo(page, `[...document.querySelectorAll(".reg-custom-section h4")].find((h) => h.textContent.startsWith("回归结果表"))`, 120);
  await save("11-regression-workbench.png", await page.screenshot(), student.username, "Step 11 改模型、对比: the 去掉汇率变动 preset beside the default model, with the 课程设定值 row.");
  // Put it in the report, so the generated report carries the appendix 模型实验.
  await page.eval(`(() => { [...document.querySelectorAll(".reg-custom-report button")].find((b) => /记入报告/.test(b.textContent)).click(); return true; })()`);
  await page.waitFor(`document.querySelector(".reg-custom-report-chip")`, 20_000);
  await settled(page);
  if (onlyReg) {
    await page.close();
    throw new DoneEarly();
  }

  await open(page, 15, `window.__find("你的分析 · 自动保存")`);
  await scrollTo(page, `window.__find("你的分析 · 自动保存")`, 8);
  await save("15-writing.png", await page.screenshot(), student.username, "Step 15 writing area with sentence starters.");

  // Generate → report; submit → submitted; teacher grades → graded.
  await api("POST", "/api/classroom/report/generate", studentToken, {});
  await open(page, 15, `window.__find("基于全球生产网络的国际供应链冲击虚拟仿真实验报告")`);
  await scrollTo(page, `window.__find("基于全球生产网络的国际供应链冲击虚拟仿真实验报告")`, 12);
  await save("15-report.png", await page.screenshot(), student.username, "Generated report (draft).");
  await api("POST", "/api/classroom/report/submit", studentToken);
  await open(page, 15, `window.__find("等待教师评阅")`);
  const submitted = await clipOf(page, `[...document.querySelectorAll("main *")].filter((el) => /提交于 .*等待教师评阅/.test(el.innerText || "")).sort((a, b) => a.innerText.length - b.innerText.length)[0]`);
  await save("15-submitted.png", await page.screenshot(submitted), student.username, "Submitted status line.");
  const teacherToken = await login(teacher!);
  const list = await api("GET", "/api/classroom/reports", teacherToken);
  const row = (list.reports ?? list).find((item: { username: string }) => item.username === student.username);
  const detail = await api("GET", `/api/classroom/reports/${row.account_id}`, teacherToken);
  await api("POST", `/api/classroom/reports/${row.account_id}/grade`, teacherToken, {
    score: 90, feedback: "能引用具体数字说明方向与区间；局限部分可以再结合样本范围展开。", expected_updated_at: detail.updated_at,
  });
  await open(page, 15, `window.__find("教师评语")`);
  const graded = await clipOf(page, `[...document.querySelectorAll("main *")].filter((el) => /已评阅 · \\d+ 分/.test(el.innerText || "") && (el.innerText || "").includes("教师评语")).sort((a, b) => a.innerText.length - b.innerText.length)[0]`);
  await save("15-graded.png", await page.screenshot(graded), student.username, "Graded status with feedback.");
  }
  await page.close();
} catch (error) {
  if (!(error instanceof DoneEarly)) throw error;
} finally {
  await chrome.close();
}

const manifest = await Promise.all(shots.map(async (shot) => {
  const bytes = Buffer.from(await Bun.file(resolve(outDir, shot.file)).arrayBuffer());
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  return { ...shot, width, height, sha256: createHash("sha256").update(bytes).digest("hex") };
}));
await writeFile(resolve(root, "dogfood-output/student-manual/capture.json"), JSON.stringify(manifest, null, 2)).catch(async () => {
  await mkdir(resolve(root, "dogfood-output/student-manual"), { recursive: true });
  await writeFile(resolve(root, "dogfood-output/student-manual/capture.json"), JSON.stringify(manifest, null, 2));
});
console.log(JSON.stringify(manifest.map(({ file, width, height }) => `${file} ${width}x${height}`)));
