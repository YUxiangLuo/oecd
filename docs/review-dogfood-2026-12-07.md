# 演示版全面深度 Dogfood 测试报告（最终版 · 经二次独立核验）

- **测试对象**：基于全球生产网络的国际供应链冲击虚拟仿真系统（`oecd-icio-analysis` v0.1.0，分支 `cc`，HEAD `f052d7f`）
- **执行与复核时间**：2026-12-07 16:52 – 17:45（+09:00；含第 1–3 阶段实测与第 4 阶段独立代码/像素/指标二次核验）
- **数据与契约基线**：Release `4421c9966d4d45a98a7a941b63587f08`（OECD ICIO 2023，2016–2020，Contract v17，Teaching DGP `step10-tariff-teaching-v13`，Session `experiment-session-simple-v4`，DB Schema `gvcsim-teaching-db-v15`）
- **总体结论**：**PASS（可演示 / 可进入课堂交付前运维验收）** —— 学生 15 步全链路、教师 5 Tab、题库热修改闭环、PDF 打印、API 安全与计量双实现核对全部通过，全程零崩溃、零后端报错/5xx、零浏览器控制台报错。

> [!IMPORTANT]
> **二次核验后的最终缺陷统计**：**0 P0 · 0 P1 · 1 P2 · 7 P3 · 4 项观察项**（另有 2 项初报 P3 经源码复核确认符合设计并归入观察项）。所有源码行号、像素截图表现、修复方案的测试兼容性以及测试未覆盖边界均已完成二次独立确认。

---

## 1. 在线演示环境与基线状态（实时在线复验通过）

| 项目 | 实时状态 / 核验值 |
|---|---|
| **演示版 Web UI** | `http://127.0.0.1:14173`（Vite preview PID `219399`，`200 OK`；宿主机 `4173` 被无关进程占用，自动回退至 `14173`） |
| **后端 API** | `http://127.0.0.1:8000`（Uvicorn single-worker PID `219416`，`GVCSIM_ENV=development`、`GVCSIM_DEMO_MODE=1`、`GVCSIM_FILE_CACHE_MODE=notify` 且内核 `fd 3 -> anon_inode:inotify` 活跃） |
| **独立一次性数据库** | PostgreSQL 一次性库 `gvclab_dogfood_20261207`（本地回环 `127.0.0.1:5432`，仅用于本次测试，未触碰任何其他库） |
| **演示账号与口令** | 默认演示账号/口令（教师 `teacher`，学生 `student`、`student02`–`student50`，见 [README.md](../README.md)） |
| **构建与发布基线** | `verify-release --check` **PASS**（136/136 模型、61/61 QC、52/52 阻塞项）；`preflight` **PASS**；`bun run build:demo` **PASS**（415 模块，1.84s） |
| **全程健康与日志** | `dogfood-output/dogfood-20261207-demo/ops/backend.log` 截至实测结束共 **997 行日志（含 4 行启动日志 + 993 条 HTTP 请求：856×200、17×400、28×401、15×403、9×404、13×409、55×422；二次在线复验后再增 2 条 `/health*` 200，共 999 行 / 995 条请求）**，全程 **0 `Traceback` / 0 `ERROR` / 0 `WARNING` / 0 `5xx`**；所有浏览器会话 **0 控制台错误 / 0 未捕获 JS 异常** |
| **仓库与 DB 终态** | `git status --short` 100% 干净；DB 终态：`accounts=55`（54 学生 + 1 教师）、`academic_terms=2`（1 活跃）、`class_groups=3`（2 活跃）、`class_enrollments=4`、`experiment_sessions=11`、`reports=5`（`draft=1`, `pending=1`, `graded=3`）、`quiz_config.revision=2`（Step 1 已恢复默认题干） |

---

## 2. 六大维度测试覆盖矩阵

| 测试维度 | 执行方式与隔离账号 | 实际核验内容 | 结果 | 核实缺陷 |
|---|---|---|---|---|
| **1. 环境启动与静态资产** | CLI + HTTP 探针 | `classroom-init --reset`、`preflight`、`verify-release --check`、`bun run build:demo`、`/health*`、全部 14 份 `/readings/*.pdf` 与 28 页 `实验手册.pdf`（`200 application/pdf %PDF-`）、`frontend/dist` 与 API 响应零服务端密钥/DSN 泄漏 | **PASS** | — |
| **2. 学生端：登录、引导、Steps 1–9、多视口与无障碍** | `agent-browser`（`student02`/`student03`；1440×1000、1050×900、900×800） | 演示快捷登录、错密提示、演示账号改密禁用提示、5 场景 `IntroOverlay`、`?step=99/abc` 容错跳转、Step 1 ICIO 表全屏（`inert`）/筛选/分页/自动记录、Steps 2–5 核算分解与网络交互演示及跨步国家继承、Steps 6–9 全图型（含 76 国地理栅格键盘方向键导航、环状网络滑块与大图、显式记录 vs `暂不能记录`、视图态隔离）、447 个网络请求 + A11y DOM 审查 | **PASS** | 1× `P2`, 2× `P3` |
| **3. 学生端：Steps 10–15、工作台、报告闭环与 PDF 打印** | `agent-browser`（`student04`/`student49`；1440×1000、1050×900） | Step 15 门槛拦截与焦点跳转、Step 10 关税暴露计算/滑块/3 Tab/真实 OECD 行业趋势（含 COVID 开关）、Steps 11–14 默认回归 + 预设与换 Y 自定义工作台 + CSV 导出（UTF-8 BOM，含 `课程设定值` 行）+ F5 持久化、Step 15 反思码点计数与围栏/XSS 注入防护、折叠报告生成、提交回执、材料锁定、`report_outdated` 触发与重提、`agent-browser pdf`（23 页，弹窗关闭/开启各 1 份）均通过 [verify_report_pdf.py](../scripts/verify_report_pdf.py) | **PASS** | 2× `P3` |
| **4. 教师端全 5 Tab 工作流** | `agent-browser`（`teacher` + 新建 `df_stu_*` + `student47`/`student48`；1440×1000、1050×900） | 教学概览 KPI/15 步漏斗下钻/环形图/分数分布/班级对比/导出；学期与班级增改归档及全角/大小写归一化判重；学生检索排序、单人创建、批量粘贴预检（支持单次最多 200 人；实测 6 行客户端错行校验 + 3 行服务端判重预检 + 2 人正式导入与凭据 CSV 导出）、批量分班、15 步进度弹窗、CSV 防公式注入（`'+1+1DF2026002,"'=SUM(1,1)注入测试"`）；新建非演示学生 `df_stu_01` 自助改密复登；分栏报告批改（不折叠）、4×25 rubric、`TeacherReviewGuard` 拦截、`Ctrl+Enter` 与队列连批、学生端回看评分 | **PASS** | 2× `P3` |
| **5. 题库热修改 → 失效 → 恢复闭环** | 浏览器 + API 交叉验证（`teacher` + `student02` + `student47`） | 无改动禁保存且直接调用 `PUT` 不升版；编辑 Step 1 仅令 Step 1 升版（`revision 0→1`，Steps 2–14 保持原版）；`student02` Step 1 答题失效（旧提交返回 `409 quiz_changed`）而材料与 Steps 2–9 完好；`student47` 已评阅报告（90 分）完全不受影响；「恢复默认」先回填编辑区不生效、点「保存并生效」后单调升版至 `revision=2` 恢复默认题干 | **PASS** | — |
| **6. API 安全、契约、数值精度与并发单飞** | 自动化探针（232 项检查，`student20`–`student26`） | 49 项鉴权/伪造 Token/学生↔教师越权 `403`；>1MB UTF-8 JSON / `NaN` / `v3` 版本号 / 跨家族 Y / 极端页码边界（0 次 500）；ICIO 会计闭合最大误差 `3.73e-9`、`GVCPs` `4.44e-16`；18/18 回归通过 `linearmodels` 双实现核对（最大系数差 `2.27e-11`，最大标准误差 `2.64e-12`）、波次拆分误差 `≤1.39e-17`、零效应 `3b_FGY_GVC_C_share` CI `[-0.0053, +0.0193]` 含 0；报告服务端重算忽略前端伪造快照 `999.9876`；4 路首存竞态（1×200/3×409）与 `409` 乐观锁；8 并发单飞合并 | **PASS** | 1× `P3` |

---

## 3. 最终核实缺陷清单（按严重度排序，源码行号与修复约束均已二次确认）

### P2 — 重要视觉 / 可用性问题（1 项）

#### [P2-1] Step 9「全球贸易网络图」低阈值大图模式下欧洲双环节点标签严重重叠
- **触发条件与影响范围**：默认 `15%` 阈值不受影响；仅在将 `显示比例` 滑块拖至低阈值（如 `2%`）或点击「显示全部」并选中节点时触发。
- **复现步骤**：学生端 Step 9 → `全球贸易网络图` → `显示比例` 拖至 `2%` → 点击 `CHN` 打开 `大图模式`。
- **实际表现**：欧洲区域环下方 `DEU` 附近，`DNK`、`CHE`、`AUT`、`POL` 标签直接堆叠成不可读文字团。
- **精确根因**：[trade-network.tsx](../frontend/src/viz/views/trade-network.tsx#L304-L320)、[L349-L350](../frontend/src/viz/views/trade-network.tsx#L349-L350)、[L540](../frontend/src/viz/views/trade-network.tsx#L540) 及 [L608-L614](../frontend/src/viz/views/trade-network.tsx#L608-L614)。L540 在聚焦态对全部可见邻接节点无差别标注（`const labeled = focus ? adj!.has(c) : topLabeled.has(c)`）且缺少碰撞避让；同时欧洲 35 节点双环在 L318–319 用 `(inner ? -1 : 1)` 将 17 个内环节点标签推向圆心（`r≈50px`，与 L317 注释相反），进一步压缩空间。
- **修复建议与注意事项**：聚焦态下仅常驻标注流量 Top-K 邻接节点（其余悬停显示），或引入二维标签碰撞避让/径向引线。**注意**：不可仅将 L318–319 的 `-1` 翻转为 `+1`，否则内环节点（圆周半径 `r≈67px`）的标签叠加 `nodeRadius + 7` 后会落到约 `r≈80–90px`，携文本宽度向外撞到外环节点（`r=108px`）。改动不影响 `trade-network.test.ts`。
- **证据**：`dogfood-output/dogfood-20261207-demo/student-a/41d-step9-global-network-node-selected.png`

---

### P3 — 轻微体验 / 格式 / 纵深防御问题（7 项）

#### [P3-1] 教师端「教学概览」评阅进度环形图在 0% 时出现孤立绿点，且与图例待评阅色编码不一致
- **复现步骤**：打开教师端 `教学概览`（如 `已评阅 0 / 已提交 2` 或 `已评阅 3 / 已提交 4`）。
- **实际表现**：`0% 已评阅` 时 12 点钟位置出现明显的 16px 绿色实心圆点；图例用 `#eda100` 标注 `待评阅`，但环形图仅画灰底轨与绿色已评阅弧段，未评阅部分显示为浅灰（与 `未提交` 图例色撞色）。
- **精确根因**：[overview.tsx](../frontend/src/teacher/overview.tsx#L252-L286)（`GradingDonut`）。L257 以 `submitted` 为环分母；L263 绿色 `<circle>` 条件写成 `submitted > 0` 而非 `graded > 0`，配合 L271 `strokeLinecap="round"` 在弧长为 `0` 时绘出圆点；L281 图例声明 `#eda100` 却无对应 SVG 弧段。
- **修复建议与设计约束**：L263 改为 `graded > 0`。**关键约束**：环形图 100% 基准为 `submitted`（与中心 `{pct}% 已评阅` L258/L276–277 及 `aria-label` L261 一致），切勿改为以 `total` 为分母而不改百分比含义；若在 `submitted` 基准上补绘 `#eda100` 待评阅弧段，两段共存时应改用 `strokeLinecap="butt"` 避免圆帽重叠并移除 `未提交` 上易误导的灰底色块（或保留单弧设计并去掉未绘制的 `#eda100` 图例色块）。
- **证据**：`dogfood-output/dogfood-20261207-demo/teacher/03c_overview_bottom.png`、`dogfood-output/dogfood-20261207-demo/teacher/08b_overview_after_grading_bottom.png`

#### [P3-2] 教师端 `StudentProgressModal` 原创分析预览卡片文本被水平腰斩且无滚动提示
- **复现步骤**：教师端 `学生与进度` → 点击 `student47` 进度条（`15/15`）→ 查看底部 `步骤 15 原创分析字数核对`。
- **实际表现**：`结果解释` 与 `研究局限与后续方向` 卡片第 4 行文字在容器底边从字形中部被裁切，系统隐藏滚动条下无可见提示。
- **精确根因**：[student-progress-modal.tsx](../frontend/src/teacher/student-progress-modal.tsx#L179-L181) 与 [teacher.css](../frontend/src/teacher.css#L571)（`font-size: 11.5px; line-height: 1.55; max-height: 5.5em` → `5.5 / 1.55 ≈ 3.55` 行）。
- **修复建议**：将 `max-height` 调整为 `calc(4 * 1.55em + 2px)`（或 `6.3em`，留出下行字形余量避免 1px 裁边）并增加底部渐隐/滚动提示；不触及 `student-progress-modal.test.tsx:242-247` 的表格 CSS 断言。
- **证据**：`dogfood-output/dogfood-20261207-demo/teacher/05e_student47_progress_modal.png`

#### [P3-3] Steps 11–14 关税模拟滑块在 `τ = 0%` 时显示 `0.0000 个标准差` 与 `[+0.00, +0.00]`
- **复现步骤**：Step 11 跑完默认回归 → 将 `TariffDeltaSlider` 拖至 `0%`（注：快捷按钮为 `10%/25% 默认/40%/60%`，`0%` 通过拖动滑块达到）。
- **实际表现**：显示 `模型隐含 ΔY：0.00 个百分点（约 0.0000 个标准差）` 与 `线性换算 95% 区间：[+0.00, +0.00] 个百分点`（`|sd| ≥ 0.1` 时按 2 位小数展示，如 `60%` 显示 `-20.78 个标准差`）。
- **精确根因**：[tariff-delta-slider.tsx](../frontend/src/regression-step/tariff-delta-slider.tsx#L103-L127) 中 L103–105 已为 `clampedTau === 0` 处理主数值的无符号格式，但 L106–108 `ciText` 遗漏该分支导致 `signed(0)` 冠以 `+`；L125–126 调用共享 [regression-verdict.ts](../frontend/src/regression-verdict.ts#L203-L209) 的 `standardizedDigits(0, [0, 0])`，因 `bounds[0] === bounds[1] === 0` 耗尽差值循环而回退至 4 位小数。
- **修复建议与防回归约束**：**仅在 `tariff-delta-slider.tsx` 局部按 `xPoints === 0`（覆盖 `clampedTau === 0` 与 `safeW === 0` 两种零暴露情形）统一处理**：(1) `digits`、`deltaFormatted` 与 `ciText` 均按零暴露分支处理，其中 `ciText` 必须用 `(0).toFixed(digits)`（不可写死 `0.00`，否则破坏 Step 13 长度/位置指标的 `digits = 4`）；(2) **切勿修改共享函数 `standardizedDigits()`**，以免破坏前端与后端 [report_common.py](../gvcsim/report_common.py#L263-L271)（`standardized_digits`）的跨端一致性约定，仅在滑块处对 `xPoints === 0` 返回 `0.00` 即可（不破坏 `tariff-delta-slider.test.tsx:95-98`）。
- **证据**：实时 DOM 交互复核与源码核实（`student-b/` 未单独截取 `0%` 状态截图；`dogfood-output/dogfood-20261207-demo/student-b/04c-student04-step11-slider60.png` 为 `60%` 两位小数对照）。

#### [P3-4] Step 10 真实 OECD 行业趋势图混用英文 `pp` 与中文 `个百分点`
- **复现步骤**：Step 10 → `实际关税变化后，各行业真实走势怎样？`（指标 `对美出口占比（%）`）。
- **实际表现**：摘要卡片（`-1.9 个百分点`）与横轴标题（`前后期均值变化（个百分点）`）均用中文 `个百分点`，但 10 条柱端读数全部使用英文 `pp`（`-8.3 pp` 等）。
- **精确根因**：[industry-trends.tsx](../frontend/src/viz/regression/industry-trends.tsx#L240-L266) 的 `fmtObservedChangeShort`（L253）输出 `"pp"`，在 [L753](../frontend/src/viz/regression/industry-trends.tsx#L753) 渲染（柱端宽度预算 `valueRoom = 68` 位于 [L592](../frontend/src/viz/regression/industry-trends.tsx#L592)），而 L242 与 L266 使用 `"个百分点"`。
- **修复建议**：柱端省略单位（同 `length` 分支 L259）或在横轴标题注明 `个百分点（pp）` 统一口径，适配 `valueRoom = 68` 且不影响 `industry-trends.test.tsx`。
- **证据**：`dogfood-output/dogfood-20261207-demo/student-b/05g-student49-step10-observed-nocovid.png`

#### [P3-5] Step 9 工具栏在 `1050×900` 视口下将滑块百分比 `15%` 单独折行
- **复现步骤**：视口设为 `1050×900` → Step 9 → `全球贸易网络图`。
- **实际表现**：`显示比例（相对最大边流量）` 与滑块停留在第 1 行，`15%` 单独折行到第 2 行行首，紧挨「显示全部 5700 条」按钮。
- **精确根因**：[trade-network.tsx](../frontend/src/viz/views/trade-network.tsx#L462-L482) 中 `<b>{(edgeThreshold * 100).toFixed(0)}%</b>` 写在 `<LabeledControl>` 外部；同时 [styles.css](../frontend/src/styles.css#L494-L496) 将 `.labeled-control` 默认设为 `display: contents`，而 `.network-toolbar`（[styles.css](../frontend/src/styles.css#L697)）缺少类似 `.controls > .labeled-control` 的 `inline-flex; white-space: nowrap` 规则。
- **修复建议（双改缺一不可）**：将 `<b>` 移入 `<LabeledControl>` 渲染回调内部，**并同时**在 `styles.css` 补充 `.network-toolbar > .labeled-control { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }`（仅移入内部而不加 CSS 规则会因 `display: contents` 导致依然折行）。不影响 `a11y.test.tsx` 与 `trade-network.test.ts`。
- **证据**：`dogfood-output/dogfood-20261207-demo/student-a/48-1050x900-step9-global-ring.png`

#### [P3-6] Step 5 介数中心性小网络演示文案称高亮 2 条最短路，但 SVG 仅高亮 1 条
- **复现步骤**：Step 5 → 展开小网络交互演示 → 切换至 `介数` 标签（默认 `9/9` 边或断开 `USA→DEU` 变为 `8/9` 边均可复现）。
- **实际表现**：文案称 `例如 USA → KOR 的 2 条最短路线都要经过 DEU（已高亮）`；但 SVG 仅高亮其中 1 条路径（默认 `9/9` 状态高亮 `美→德→中→韩`；断开 `USA→DEU` 后的 `8/9` 状态高亮 `美→墨→德→中→韩`），另一条等长路径 `德→日→韩` 始终为灰色。
- **精确根因**：[demos.tsx](../frontend/src/demos.tsx#L1330-L1363) 与 [L1419-L1423, L1560](../frontend/src/demos.tsx#L1419-L1423) 中 `samplePathThrough` 仅沿 `C.preds[from][cur][0]` 取首条前驱路径。
- **修复建议与防回归约束**：**推荐方案**是将 L1419–1423 与 L1560 重构为遍历 `source→v→target` 全部等长最短前驱边的节点/边集合并一并高亮（0 单测冲突）；避免直接改写 `betweennessExampleSentence` 文案，以免破坏 `demos.test.tsx:672,681,691` 对示例句的断言。
- **证据**：断开 `USA→DEU`（`8/9`）见 `dogfood-output/dogfood-20261207-demo/student-a/26-step5-network-demo-betweenness-toggled.png`；默认 `9/9` 状态的同类缺陷经源码 `demos.tsx:1330-1363` 复核成立（`student-a/25-step5-network-demo-before.png` 拍摄时停留在「度」标签，未单独截取默认 `9/9` 的「介数」标签画面）。

#### [P3-7] 后端直连端口在生产模式下未关闭 FastAPI `/docs`、`/redoc` 与 `/openapi.json`（纵深防御）
- **复现与核查方式**：在开发/演示实测端口 `:8000`（`IS_PRODUCTION=False`）未鉴权访问 `/docs`、`/redoc`、`/openapi.json` 均返回 `200`，源码核查确认生产模式同样未关闭。
- **生产实际暴露边界**：按 [nginx-gvcsim.conf](../deploy/nginx-gvcsim.conf#L46-L81) 与 [L108-L116](../deploy/nginx-gvcsim.conf#L108-L116)，Nginx 仅代理 `/api/`、`=/health`、`=/health/live`，显式 `deny all` 拦截 `/docs`（`403`），`/redoc` 与 `/openapi.json` 则落入 SPA `index.html`，**外部公网经 Nginx 无法触达**；后端在生产 systemd 模板 [gvcsim-api.service](../deploy/gvcsim-api.service#L18) 中仅监听本机回环 `127.0.0.1:18000`。但本机直连 `127.0.0.1:18000` 仍可直接拉取完整 OpenAPI Schema。
- **精确根因**：[api.py](../gvcsim/api.py#L77) 实例化 `FastAPI(...)` 时未在 `app_config.IS_PRODUCTION` 条件下关闭 `docs_url`、`redoc_url` 与 `openapi_url`（L166–170 的 Bearer 鉴权中间件仅拦截 `/api/` 前缀）。
- **修复建议**：在 [api.py](../gvcsim/api.py#L77) 按 `app_config.IS_PRODUCTION` 将 `docs_url`/`redoc_url`/`openapi_url` 置为 `None`，提供 Nginx 之外的纵深防御（`tests/` 中 0 用例依赖这三个端点）。

---

### 核实后的观察项（4 项，非缺陷 / 设计约束说明）

1. **教师端快捷评语闭包竞态**：[reports.tsx](../frontend/src/teacher/reports.tsx#L497-L504) 的 `appendFeedbackChip` 从闭包读取 `feedback`（未像 `scoreValueRef`/`subscoresRef` L420–433 使用 ref），正常人工连续点击正常，但同一 JS tick 内双点会丢第一条（若改用 `feedbackValueRef`，需同步更新 L458/L463–471/L663 与 L502）。
2. **两项初报经源码核实符合设计**：
   - 教师概览班级对比表在活跃学期数 `> 1` 时已自动拼接 `${semester.name} · ` 前缀（[overview.tsx](../frontend/src/teacher/overview.tsx#L203-L222)），且 `overview.test.tsx:156,164` 显式断言单活跃学期不加前缀，不可无条件添加。
   - 提交 `bcec6a3` 在 v4 会话重构中有意移除了对历史 v3 残留键（`qualified_run`/`custom_results`）的 `422` 显式拒绝（[routes.py](../gvcsim/classroom/routes.py#L168-L211)、[session.py](../gvcsim/session.py#L57-L84)），`material_gate`/`report_gate` 仍确保无法伪造完成度（需留意 [records.py](../gvcsim/classroom/records.py#L63-L122) 的黑名单投影会将未知键纳入 `report_inputs_fingerprint`）。
3. **待评阅队列末尾不回绕**：[reports.tsx](../frontend/src/teacher/reports.tsx#L121-L125) 在评阅 `待评阅` 队列最后一份时隐藏「保存并评阅下一份」并在提交后返回列表页；此行为由 `reports.test.tsx:563,628-630` 显式约束，属有意设计。
4. **轻微排版、工具脚本与 API 边缘细节**：
   - 登录页提示（[login.tsx](../frontend/src/login.tsx#L451)）与教师 KPI 副标题（[overview.tsx](../frontend/src/teacher/overview.tsx#L553)）偶见中文词内折行（`空/闲`、`及格/率`）。
   - [seed_full_journey.py](../scripts/seed_full_journey.py#L258-L392) 写入的是现行 `v4` 会话，但省略了可选展示键 `material_label`（[records.py](../gvcsim/classroom/records.py#L76)），Step 15 已通过降级文案与动态拼接兼容（[report-lab.tsx](../frontend/src/labs/steps/report-lab.tsx#L133-L155)）。
   - API 细节（`dogfood-output/dogfood-20261207-demo/api-edge/audit_report.md`）：反思清洗会剥离所有双向控制覆盖/隔离符（`U+202A–202E`, `U+2066–2069`）但放行 LRM/RLM（`U+200E/F`）；越界年份（`2015`/`2021`）在各只读接口间返回状态码略有差异（`404`/`422`/`400`/空列表 `200`），均无 500 异常。

---

## 4. 关键性能与并发实测指标（`GVCSIM_FILE_CACHE_MODE=notify`）

| 场景 | 并发度 | 成功率 | 总耗时 / 延迟分布 | 一致性校验 |
|---|---|---|---|---|
| `POST /api/regression/run`（冷未缓存，同参） | 8 并发 | 8/8 `200` | Wall `255.5 ms`（中位 `252.0 ms`，p95 `253.7 ms`） | 单飞合并，8 份响应 SHA-256 完全一致 |
| `POST /api/regression/run`（热缓存命中） | 8 并发 | 8/8 `200` | Wall `84.3 ms`（中位 `77.1 ms`，p95 `83.2 ms`） | 同上 |
| `GET /api/db/slice`（冷读 5 年原始 ICIO） | 6 并发 | 6/6 `200` | Wall `2,961.7 ms`（中位 `1,902.6 ms`，p95 `2,960.1 ms`） | 0 超时 / 0 错误 |
| `GET /api/db/slice`（5 年缓存预热后） | 6 并发 | 6/6 `200` | Wall `137.4 ms`（中位 `101.8 ms`，max `135.5 ms`） | — |
| `GET /api/shocks/panel`（多筛选排序组合） | 6 并发 | 6/6 `200` | Wall `441.5 ms`（中位 `437.8 ms`，p95 `440.0 ms`） | — |

---

## 5. 测试覆盖边界与未验证项（透明披露）

本次 Dogfood 聚焦**本机演示版全功能实操与线上体验**，以下范围不在本次运行实测内，上线目标机前仍需按 [DEPLOY.md](../DEPLOY.md) 单独验收：

1. **生产部署栈**：本次运行于 Vite preview（`:14173`）+ 开发/演示模式 Uvicorn（`:8000`，`GVCSIM_ENV=development`），未在真实 Nginx + TLS + systemd（`127.0.0.1:18000`、`--limit-concurrency 512`、CSP/`frame-ancestors`/2MB 限体）及 `GVCSIM_ENV=production` 启动强校验下实测。
2. **生产构建隔离脚本**：未在本轮重跑 `bun run test:build-modes`（该脚本会覆写 `frontend/dist` 为生产包，会中断当前在线演示环境）。
3. **文件缓存 `hash` 模式与在线文件变更失效**：仅实测了生产推荐的 `notify`（inotify）模式，未实测默认 `hash` 模式高并发退化或非本地文件系统回退。
4. **破坏性故障注入与多页签交错脚本**：为保持在线演示库与服务连续可用，未对当前实例执行 `scripts/dogfood_{process_faults,publication_faults,transaction_abort,sync,workspace_interleavings,token_expiry}.py` 等破坏性脚本。
5. **限流（`429`）与过载保护（`503`）触发**：本次主动将登录（30 次分散）与回归频率控制在限流阈值内，未刻意触发 `429` 或线程池满载 `503`。
6. **持续 50 人课堂压测**：仅实测 6–8 并发短突发，未做 50 名学生持续并发上课的内存/DB 连接池/报告批量生成压测。
7. **浏览器与操作系统矩阵**：仅在 Arch Linux 无头 Chromium（`agent-browser`，1440×1000 / 1050×900 / 900×800）实测；未覆盖 Firefox/Safari、Windows/macOS 字体渲染、真实读屏软件（NVDA/VoiceOver）及系统交互式打印弹窗（仅验证 `agent-browser pdf`）。
8. **全量 CI 门禁重跑**：本次未重跑 `scripts/local_ci.sh`（`ruff`/`mypy`/`pytest --cov`/`bun run test:unit`/Gephi Java 基准）；最近一次提交前 CI 绿灯记录见 `dogfood-output/local-ci/`。
9. **非演示教师账号改密**：演示 `teacher` 账号按设计禁止改密，自助改密闭环已在新建非演示学生 `df_stu_01` 上实测，未另行创建非演示教师账号重复验证。

---

## 6. 证据产物索引（共 209 个文件，均经存在性核验）

所有原始证据保存在 git-ignored 目录 `dogfood-output/dogfood-20261207-demo/`，包含 **168 张浏览器截图 + 6 张 PDF 渲染页图（共 174 张 PNG）、2 份 PDF、4 份 CSV** 及完整日志与脚本：

- **环境与日志**（`dogfood-output/dogfood-20261207-demo/ops/`）：`dogfood-output/dogfood-20261207-demo/ops/demo-env.json`、`dogfood-output/dogfood-20261207-demo/ops/baseline-note.md`、`dogfood-output/dogfood-20261207-demo/ops/backend.log`
- **学生端 Steps 1–9**（`dogfood-output/dogfood-20261207-demo/student-a/`，85 张截图）：涵盖登录、引导、Steps 1–9 全交互、1440/1050/900 视口及 `P2-1`/`P3-5`/`P3-6` 证据
- **学生端 Steps 10–15 & PDF**（`dogfood-output/dogfood-20261207-demo/student-b/`，37 张截图 + 6 张 PDF 页图）：`dogfood-output/dogfood-20261207-demo/student-b/step11-workbench-export.csv`、`dogfood-output/dogfood-20261207-demo/student-b/student49-report-direct-pdf.pdf`、`dogfood-output/dogfood-20261207-demo/student-b/student49-report-with-outro-open.pdf`
- **教师端全流程**（`dogfood-output/dogfood-20261207-demo/teacher/`，40 张截图）：`dogfood-output/dogfood-20261207-demo/teacher/overview_export_initial.csv`、`dogfood-output/dogfood-20261207-demo/teacher/students_dogfood_export.csv`、`dogfood-output/dogfood-20261207-demo/teacher/batch_import_credentials.csv`
- **API / 数值 / 并发**（`dogfood-output/dogfood-20261207-demo/api-edge/`）：`dogfood-output/dogfood-20261207-demo/api-edge/audit_report.md`、`dogfood-output/dogfood-20261207-demo/api-edge/audit_results_part2.json`
- **题库闭环与复核**（`dogfood-output/dogfood-20261207-demo/verifier/`，6 张截图）
- **同内容项目归档副本**：`dogfood-output/dogfood-20261207-demo/DOGFOOD_REPORT.md`
