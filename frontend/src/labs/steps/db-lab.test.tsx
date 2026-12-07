import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../../api";
import type { DbMeta, DbSlice, Meta } from "../../types";
import { DatabaseGuide, DbLab, type DbStepState } from "./db-lab";

afterEach(() => { cleanup(); mock.restore(); });

test("R24-04 saves the card sentence for each year/table and zero cell without migrating old material", async () => {
  spyOn(api, "dbMeta").mockResolvedValue({ ...DB_META, years: [2019, 2020] });
  spyOn(api, "dbSlice").mockImplementation(async ({ year, table }) => {
    const column = table === "accounts" ? "VA" : table === "y" ? "USA_HFCE" : "USA_D01T02";
    return { ...SLICE, year, table, columns: [column], rows: [{ row: "CHN_D01T02", [column]: 0 }] };
  });
  const oldObservation = { row: "CHN_D01T02", column: "USA_D01T02", value: 12, year: 2020, table: "z" };
  const saved: Partial<DbStepState>[] = [];
  function Harness() {
    const [data, setData] = useState<DbStepState>({ observation: oldObservation });
    return <DbLab releaseMeta={null} state={{ data, save: (patch) => {
      saved.push(patch);
      setData((previous) => ({ ...previous, ...patch }));
    }, complete: false, syncing: false, syncError: null, syncNow: () => {} }} />;
  }
  render(<Harness />);
  await screen.findByRole("button", { name: /值 0 百万美元/ });
  const summary = () => document.querySelector(".material-card-summary")!.textContent;
  expect(summary()).toContain("12 百万美元（2020 · 中间投入 Z）");
  expect(saved).toHaveLength(0);
  for (const [year, tableName] of [[2019, "最终需求 Y"], [2020, "账户项"], [2019, "中间投入 Z"]] as const) {
    fireEvent.change(screen.getByLabelText("年份"), { target: { value: String(year) } });
    fireEvent.click(screen.getByRole("button", { name: tableName }));
    const cell = await screen.findByRole("button", { name: /值 0 百万美元/ });
    fireEvent.click(cell);
    await waitFor(() => {
      const patch = saved.filter((item) => item.observation).at(-1)!;
      expect(patch.observation?.year).toBe(year);
      expect(patch.material_label).toBe(summary());
      expect(patch.material_label).toContain(`（${year} · ${tableName}）`);
      expect(patch.material_label).toContain("所选单元格为 0");
    });
    const exit = screen.queryByRole("button", { name: /^退出.*全屏工作区$/ });
    if (exit) fireEvent.click(exit);
  }
});

const DB_META: DbMeta = {
  years: [2020],
  default_year: 2020,
  countries: ["CHN", "USA"],
  sectors: ["D01T02"],
  final_demand_categories: ["HFCE"],
  account_rows: ["TLS", "VA", "OUT"],
  files: [],
  n_rows: 1,
  n_columns: 1,
};

const SLICE: DbSlice = {
  year: 2020,
  table: "z",
  total: 1,
  page: 1,
  page_size: 25,
  columns: ["USA_D01T02"],
  rows: [{ row: "CHN_D01T02", USA_D01T02: 228.0672 }],
  row_summaries: [],
};

describe("step 1 further-reading card", () => {
  test("distinguishes a synthetic loaded table from the database catalogue", () => {
    const releaseMeta: Meta = {
      years: [2020], countries: ["CHN", "USA"], sectors: ["D01T02"],
      dataset: { years: [2020], data_sources: { ci_synthetic_icio: { production_data: false } } },
    };
    const view = render(<DatabaseGuide meta={DB_META} releaseMeta={releaseMeta} />);
    const copy = view.container.textContent;
    expect(copy).toContain("模拟投入产出数据（教学用）");
    expect(copy).toContain("2 个经济体 · 1 行业");
    expect(view.container.querySelector("p.muted")?.textContent).not.toContain("+ ROW");
    expect(copy).not.toContain("本系统使用 OECD ICIO");
    const oecdRow = view.container.querySelector(".db-guide-default")?.textContent;
    expect(oecdRow).toContain("见下方“当前载入”");
    expect(oecdRow).not.toContain("2 个经济体");
    view.rerender(<DatabaseGuide meta={DB_META} releaseMeta={null} />);
    expect(view.container.textContent).toContain("来源待确认");
  });

  test("reveals its guide content without a second nested disclosure", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue(SLICE);
    const state = {
      data: undefined,
      save: () => {},
      complete: false,
      syncing: false,
      syncError: null,
      syncNow: () => {},
    };

    render(<DbLab state={state} releaseMeta={null as Meta | null} />);

    const summary = await screen.findByText("数据来源与其他投入产出数据库");
    const card = summary.closest("details") as HTMLDetailsElement;
    expect(card).toBeTruthy();
    // 早前这里是外层 details 里再套一个折叠 details，学生需点击两次才能看到正文。
    expect(card.querySelectorAll("details")).toHaveLength(0);
    expect(card.textContent).toContain("全球投入产出数据库一览");
    expect(card.querySelector(".db-guide-table")).toBeTruthy();
  });
});


describe("step 1 cell activation", () => {
  test("clicking a value cell records it and opens the fullscreen table", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue(SLICE);
    const saved: unknown[] = [];
    const state = {
      data: undefined,
      save: (patch: unknown) => { saved.push(patch); },
      complete: false,
      syncing: false,
      syncError: null,
      syncNow: () => {},
    };

    render(<DbLab state={state} releaseMeta={null as Meta | null} />);

    const cell = await screen.findByTitle(/ → .+ 百万美元 · 点击记录这个单元格$/);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Without any click, the largest positive cell is recorded by default and marked as such.
    await waitFor(() => expect(saved).toHaveLength(1));
    const automatic = saved[0] as { observation?: { auto?: boolean; value?: number } };
    expect(automatic.observation?.auto).toBe(true);
    const values = SLICE.rows.flatMap((row) => SLICE.columns.map((column) => row[column]))
      .filter((value): value is number => typeof value === "number" && value > 0);
    expect(automatic.observation?.value).toBe(Math.max(...values));
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => { fireEvent.click(cell); });

    // A click replaces the default with the student's own cell ...
    const recorded = saved.filter((patch) => {
      const observation = (patch as { observation?: { auto?: boolean } }).observation;
      return observation && !observation.auto;
    });
    expect(recorded).toHaveLength(1);
    const patch = recorded[0] as { observation?: { row?: string; column?: string; value?: number; auto?: boolean } };
    expect(patch.observation?.auto).toBeUndefined();
    expect(patch.observation?.row).toBe("CHN_D01T02");
    expect(patch.observation?.column).toBe("USA_D01T02");
    expect(patch.observation?.value).toBeCloseTo(228.0672, 6);

    // ... and the same interaction switches the table to its fullscreen workspace.
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(document.querySelector(".fullscreen-panel--expanded")).toBeTruthy();
  });

  test("the accounts tab records without claiming a fullscreen view it cannot open", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockImplementation(async () => ({
      year: 2020,
      table: "accounts",
      total: 1,
      page: 1,
      page_size: 25,
      columns: ["TLS", "VA", "OUT"],
      rows: [{ row: "CHN_D01T02", TLS: 0, VA: 12.5, OUT: 30 }],
      row_summaries: [],
    }) as DbSlice);
    const saved: unknown[] = [];
    const state = {
      data: undefined,
      save: (patch: unknown) => { saved.push(patch); },
      complete: false,
      syncing: false,
      syncError: null,
      syncNow: () => {},
    };

    render(<DbLab state={state} releaseMeta={null as Meta | null} />);
    fireEvent.click(await screen.findByRole("button", { name: "账户项" }));

    const cells = await screen.findAllByTitle(/点击记录这个单元格$/);
    const cell = cells[0];
    expect(cell.getAttribute("title")).not.toContain("全屏");

    await act(async () => { fireEvent.click(cell); });

    const csaved = saved.filter((patch) => {
      const observation = (patch as { observation?: { auto?: boolean } }).observation;
      return observation && !observation.auto;
    });
    expect(csaved).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".fullscreen-panel--expanded")).toBeNull();
  });
});

describe("step 1 after the report is submitted", () => {
  test("a click only marks the cell; the material changes when the student asks", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue({
      ...SLICE,
      columns: ["USA_D01T02", "CHN_D01T02"],
      rows: [{ row: "CHN_D01T02", USA_D01T02: 228.0672, CHN_D01T02: 10 }],
    });
    const recorded = { row: "CHN_D01T02", column: "USA_D01T02", value: 228.0672, year: 2020, table: "z", row_country: "CHN", col_country: "USA" };
    const saved: unknown[] = [];
    const state = {
      data: { observation: recorded },
      save: (patch: unknown) => { saved.push(patch); },
      complete: true,
      syncing: false,
      syncError: null,
      syncNow: () => {},
      materialLocked: true,
    };

    render(<DbLab state={state} releaseMeta={null as Meta | null} />);
    const other = await screen.findByRole("button", { name: /→ CHN 中国·D01T02[^（]*（列·使用方），值 10 百万美元，未记录$/ });
    await act(async () => { fireEvent.click(other); });

    // Nothing is saved; the clicked cell is marked as chosen and the recorded one keeps its tick.
    expect(saved.filter((patch) => (patch as { observation?: unknown }).observation)).toHaveLength(0);
    expect(other.className).toContain("picked");
    expect(other.getAttribute("aria-label")).toContain("已选中，尚未改为报告材料");
    expect(screen.getByRole("button", { name: /→ USA 美国·D01T02[^（]*（列·使用方）.*已记录$/ }).className).toContain("selected");

    // The card's one button names the picked cell and warns about step 15.
    const card = document.getElementById("step-material-action")!;
    expect(card.className).toContain("material-card--recorded");
    expect(card.querySelector(".material-card-how")!.textContent).toContain("点击单元格只会选中，要换成报告材料请点下面的按钮。");
    // The line above the table points down to the same button: it is under the table, not above it (round 6).
    const actionLine = document.querySelector(".db-reading > span")!.textContent;
    expect(actionLine).toContain("要换成报告材料，请再点表格下方出现的“改为记录”按钮。");
    expect(actionLine).not.toContain("上方");
    expect(card.querySelector(".material-card-how")!.textContent).toContain("报告已提交：浏览不再自动改动报告材料。");
    const replaceButton = screen.getByRole("button", { name: /^改为记录 .*→ CHN 中国·D01T02[^（]*（列·使用方） = 10 百万美元（之后需在步骤 15 更新报告）$/ });
    expect(replaceButton.className).toContain("material-card-action");
    await act(async () => { fireEvent.click(replaceButton); });
    const replaced = saved.find((patch) => (patch as { observation?: unknown }).observation) as { observation: { column: string; value: number }; material_label?: string };
    expect(replaced.observation.column).toBe("CHN_D01T02");
    expect(replaced.observation.value).toBe(10);
    expect(replaced.material_label).toMatch(/→ CHN 中国·D01T02[^（]*（列·使用方） = 10 百万美元（2020 · 中间投入 Z）$/);
    // The card confirms the switch and says what to do next, as step 13 does; the button is gone.
    expect(card.querySelector(".material-card-how")!.textContent).toContain("请到步骤 15 更新报告并重新提交给老师。");
    expect(card.querySelector(".material-card-action")).toBeNull();
  });

  test("clicking the already-recorded ✓ cell (including auto: true) under materialLocked never offers 改为记录 or strips auto: true", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue({
      ...SLICE,
      columns: ["USA_D01T02", "CHN_D01T02"],
      rows: [{ row: "CHN_D01T02", USA_D01T02: 228.0672, CHN_D01T02: 10 }],
    });
    const autoRecorded = {
      row: "CHN_D01T02",
      column: "USA_D01T02",
      value: 228.0672,
      year: 2020,
      table: "z",
      row_country: "CHN",
      col_country: "USA",
      row_sector: "",
      col_sector: "",
      auto: true,
    };
    const saved: unknown[] = [];
    render(
      <DbLab
        state={{
          data: { observation: autoRecorded },
          save: (patch) => { saved.push(patch); },
          complete: true,
          syncing: false,
          syncError: null,
          syncNow: () => {},
          materialLocked: true,
        }}
        releaseMeta={null}
      />,
    );

    const recordedBtn = await screen.findByRole("button", { name: /→ USA 美国·D01T02[^（]*（列·使用方）.*已记录$/ });
    const otherBtn = screen.getByRole("button", { name: /→ CHN 中国·D01T02[^（]*（列·使用方），值 10 百万美元，未记录$/ });
    const card = document.getElementById("step-material-action")!;

    // Clicking the already-recorded ✓ cell directly must NOT offer "改为记录..."
    await act(async () => { fireEvent.click(recordedBtn); });
    expect(card.querySelector(".material-card-action")).toBeNull();
    expect(recordedBtn.className).toContain("selected");
    expect(recordedBtn.className).not.toContain("picked");

    // Clicking another cell stages pickedCell, then clicking the ✓ cell clears pickedCell and hides "改为记录..."
    await act(async () => { fireEvent.click(otherBtn); });
    expect(card.querySelector(".material-card-action")).not.toBeNull();
    await act(async () => { fireEvent.click(recordedBtn); });
    expect(card.querySelector(".material-card-action")).toBeNull();
    expect(otherBtn.className).not.toContain("picked");
    expect(saved.filter((patch) => (patch as { observation?: unknown }).observation)).toHaveLength(0);
  });
});

describe("step 1 round 10 fixes", () => {
  const idleState = (data?: unknown) => ({
    data: data as never,
    save: () => {},
    complete: false,
    syncing: false,
    syncError: null,
    syncNow: () => {},
  });

  test("Tab reaches 年份 and the table tabs before 全屏查看, which ends the first control row", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue(SLICE);
    render(<DbLab state={idleState()} releaseMeta={null as Meta | null} />);
    const year = await screen.findByLabelText("年份");
    const accounts = screen.getByRole("button", { name: "账户项" });
    const trigger = screen.getByRole("button", { name: /^全屏查看：/ });
    expect(year.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(accounts.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(trigger.closest(".controls")).toBe(year.closest(".controls"));
    // Expanding and leaving again still works from the moved button.
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^退出.*全屏工作区$/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /^全屏查看：/ })).toBeTruthy();
  });

  test("a recorded 0 cell is kept but says that it records no flow", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue(SLICE);
    const observation = {
      row: "CHN_T", column: "USA_C26", value: 0, year: 2020, table: "z",
      row_country: "CHN", col_country: "USA", row_sector: "", col_sector: "",
    };
    render(<DbLab state={idleState({ observation })} releaseMeta={null as Meta | null} />);
    const card = (await screen.findByText("本步报告材料")).closest(".material-card")!;
    expect(card.className).toContain("material-card--recorded");
    expect(card.querySelector(".material-chip")!.textContent).toBe("已记录");
    const summary = card.querySelector(".material-card-summary")!;
    expect(summary.textContent).toContain("= 0 百万美元");
    expect(summary.textContent).toContain("所选单元格为 0（这两个国家×行业之间没有中间投入流量）");
    // The strip above the table is gone: the card under the table is the only place the record is shown.
    expect(document.querySelector(".observation-strip.db-observation")).toBeNull();
  });

  test("account definitions are focusable ⓘ buttons; the column band label is sticky", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockImplementation(async () => ({
      year: 2020, table: "accounts", total: 1, page: 1, page_size: 25,
      columns: ["TLS", "VA", "OUT"],
      rows: [{ row: "CHN_D01T02", TLS: -1, VA: 12.5, OUT: 30 }],
      row_summaries: [],
    }) as DbSlice);
    const view = render(<DbLab state={idleState()} releaseMeta={null as Meta | null} />);
    fireEvent.click(await screen.findByRole("button", { name: "账户项" }));
    const info = await screen.findByRole("button", { name: "TLS 的说明" });
    const tipOf = () => document.getElementById(info.getAttribute("aria-describedby")!)!;
    expect(tipOf().textContent).toContain("产品税减补贴");
    expect(info.closest("th")?.getAttribute("title")).toBeNull();
    // Focus shows the text as a visible box; leaving hides it again.
    act(() => { info.focus(); });
    expect(tipOf().className).toBe("column-info-tip");
    act(() => { info.blur(); });
    expect(tipOf().className).toBe("sr-only");
    const band = view.container.querySelector("th.db-axis-cols > span") as HTMLElement;
    expect(band.textContent).toBe("账户项（列）");
    expect(band.style.position).toBe("sticky");
  });

  test("Z columns keep their code name and hover hint without a tab stop per column", async () => {
    spyOn(api, "dbMeta").mockResolvedValue(DB_META);
    spyOn(api, "dbSlice").mockResolvedValue(SLICE);
    const view = render(<DbLab state={idleState()} releaseMeta={null as Meta | null} />);
    await screen.findByTitle(/点击记录这个单元格$/);
    const header = view.container.querySelector('th[scope="col"][aria-label^="USA"]')!;
    expect(header.getAttribute("title")).toContain("USA");
    expect(header.querySelector("button")).toBeNull();
  });

  test("Step 1 试试看 chips drive table & sector controls without overwriting an existing observation", async () => {
    const richMeta: DbMeta = {
      ...DB_META,
      sectors: ["D01T02", "C26"],
    };
    spyOn(api, "dbMeta").mockResolvedValue(richMeta);
    const sliceSpy = spyOn(api, "dbSlice").mockImplementation(async ({ year, table }) => ({
      year,
      table,
      total: 1,
      page: 1,
      page_size: 25,
      columns: table === "accounts" ? ["TLS", "VA", "OUT"] : ["USA_C26"],
      rows: [table === "accounts" ? { row: "CHN_C26", TLS: -1, VA: 20, OUT: 40 } : { row: "CHN_C26", USA_C26: 99 }],
      row_summaries: [],
    }));
    const saves: Partial<DbStepState>[] = [];
    const existing = { row: "CHN_D01T02", column: "USA_D01T02", value: 12, year: 2020, table: "z" };
    render(
      <DbLab
        releaseMeta={null}
        state={{
          data: { observation: existing },
          save: (patch) => saves.push(patch),
          complete: false,
          syncing: false,
          syncError: null,
          syncNow: () => {},
        }}
      />,
    );
    const zChip = await screen.findByRole("button", { name: /看电子跨国投入/ });
    fireEvent.click(zChip);
    await waitFor(() =>
      expect(sliceSpy).toHaveBeenCalledWith(
        expect.objectContaining({ table: "z", rowCountry: "CHN", colCountry: "USA", rowSector: "C26", colSector: "C26" }),
        expect.anything(),
      ),
    );

    const accChip = screen.getByRole("button", { name: /看 CHN 账户项/ });
    fireEvent.click(accChip);
    await waitFor(() =>
      expect(sliceSpy).toHaveBeenCalledWith(
        expect.objectContaining({ table: "accounts", rowCountry: "CHN", rowSector: "" }),
        expect.anything(),
      ),
    );
    expect(saves.every((patch) => !("observation" in patch))).toBe(true);
  });
});
