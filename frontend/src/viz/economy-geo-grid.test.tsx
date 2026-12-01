import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  EconomyGeoGrid,
  GEO_DIV_PALETTE,
  GEO_SEQ_PALETTE,
  hexContrastRatio,
  inkForTileFill,
  type EconomyGeoTileDatum,
} from "./economy-geo-grid";
import {
  GEO_GRID_BY_CODE,
  GEO_GRID_COLS,
  GEO_GRID_DEFAULT_CAPTION,
  GEO_GRID_ROWS,
  GEO_GRID_TILES,
  NAMED_ICIO_ECONOMIES,
  nextGeoGridCode,
} from "./geo-grid-layout";
import { COUNTRY_NAMES } from "./shared";

afterEach(cleanup);

describe("geo-grid-layout (76 named OECD ICIO economies)", () => {
  test("covers all 76 named economies from COUNTRY_NAMES (excluding ROW) with zero coordinate collisions", () => {
    expect(NAMED_ICIO_ECONOMIES).toHaveLength(76);
    expect(GEO_GRID_TILES).toHaveLength(76);
    expect(GEO_GRID_COLS).toBeGreaterThanOrEqual(18);
    expect(GEO_GRID_COLS).toBeLessThanOrEqual(20);
    expect(GEO_GRID_ROWS).toBeGreaterThanOrEqual(10);
    expect(GEO_GRID_ROWS).toBeLessThanOrEqual(11);

    const tileCodes = new Set(GEO_GRID_TILES.map((t) => t.code));
    expect(tileCodes.size).toBe(76);
    expect(tileCodes.has("ROW")).toBe(false);
    for (const code of NAMED_ICIO_ECONOMIES) {
      expect(tileCodes.has(code)).toBe(true);
      expect(COUNTRY_NAMES[code]).toBeTruthy();
    }

    const occupied = new Set<string>();
    for (const tile of GEO_GRID_TILES) {
      expect(tile.col).toBeGreaterThanOrEqual(0);
      expect(tile.col).toBeLessThan(GEO_GRID_COLS);
      expect(tile.row).toBeGreaterThanOrEqual(0);
      expect(tile.row).toBeLessThan(GEO_GRID_ROWS);
      const coord = `${tile.col},${tile.row}`;
      expect(occupied.has(coord)).toBe(false);
      occupied.add(coord);
    }
  });

  test("2D arrow navigation moves spatially across full 76-economy grid and skips missing cells on partial datasets", () => {
    const all = new Set(NAMED_ICIO_ECONOMIES);
    expect(nextGeoGridCode(all, "USA", "ArrowUp")).toBe("CAN");
    expect(nextGeoGridCode(all, "USA", "ArrowDown")).toBe("MEX");
    expect(nextGeoGridCode(all, "CHN", "ArrowRight")).toBe("KOR");
    expect(nextGeoGridCode(all, "KOR", "ArrowRight")).toBe("JPN");
    expect(nextGeoGridCode(all, "CHN", "ArrowDown")).toBe("HKG");
    expect(nextGeoGridCode(all, "HKG", "ArrowRight")).toBe("TWN");
    expect(nextGeoGridCode(all, "USA", "Home")).toBe("CAN");
    expect(nextGeoGridCode(all, "USA", "End")).toBe("NZL");

    // 14-economy CI synthetic dataset subset
    const synthetic14 = new Set([
      "CHN", "USA", "DEU", "JPN", "KOR", "GBR", "FRA",
      "CAN", "MEX", "VNM", "IND", "BRA", "AUS", "SGP",
    ]);
    expect(nextGeoGridCode(synthetic14, "USA", "ArrowUp")).toBe("CAN");
    expect(nextGeoGridCode(synthetic14, "USA", "ArrowDown")).toBe("MEX");
    expect(nextGeoGridCode(synthetic14, "CHN", "ArrowRight")).toBe("KOR");
    expect(nextGeoGridCode(synthetic14, "CHN", "ArrowLeft")).toBe("DEU");
    expect(nextGeoGridCode(synthetic14, "CHN", "Home")).toBe("CAN");
    expect(nextGeoGridCode(synthetic14, "CHN", "End")).toBe("AUS");
    // Missing economies in the same column (HKG/LAO/KHM below CHN; TWN below KOR) are skipped cleanly
    expect(nextGeoGridCode(synthetic14, "CHN", "ArrowDown")).toBe("SGP");
    expect(nextGeoGridCode(synthetic14, "KOR", "ArrowDown")).toBe("VNM");
    expect(GEO_GRID_BY_CODE.HKG).toBeTruthy();
  });
});

describe("EconomyGeoGrid WCAG contrast and rendering modes", () => {
  test("every sequential and diverging palette fill achieves >= 4.5:1 WCAG AA contrast with chosen ink", () => {
    const fills = [
      ...GEO_SEQ_PALETTE,
      ...GEO_DIV_PALETTE,
      "#f8cba0", "#ed9c4a", "#b3520e",
      "#ebd5be", "#cfa37a", "#7a4010",
      "#e8ecf2", "#2c2a86",
    ];
    for (const fill of fills) {
      const ink = inkForTileFill(fill);
      expect(hexContrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("renders border-safe caption, ROW footnote, sequential tiles, and triggers onSelect on click & keyboard", () => {
    const items: Record<string, EconomyGeoTileDatum> = Object.fromEntries(
      NAMED_ICIO_ECONOMIES.map((code, i) => [
        code,
        { value: i / 100, formatted: `${i}.00%`, statusLabel: `第 ${76 - i}/76 位` },
      ]),
    );
    const onSelect = mock((_code: string) => {});
    const view = render(
      <EconomyGeoGrid
        title="2020 年外国增加值项占比地理分布"
        metricLabel="外国增加值项占比"
        mode="sequential"
        items={items}
        selected={["CHN", "USA"]}
        onSelect={onSelect}
      />,
    );

    expect(view.container.textContent).toContain(GEO_GRID_DEFAULT_CAPTION);
    expect(view.container.textContent).toContain("不含 ROW");

    // Selected CHN tile has roving tabindex=0 and aria-pressed=true
    const chnTile = view.container.querySelector('[data-code="CHN"]') as SVGGElement;
    expect(chnTile.getAttribute("tabindex")).toBe("0");
    expect(chnTile.getAttribute("aria-pressed")).toBe("true");
    expect(chnTile.getAttribute("aria-label")).toContain("CHN 中国");

    // Click DEU to toggle comparison
    const deuTile = view.container.querySelector('[data-code="DEU"]') as SVGGElement;
    fireEvent.click(deuTile);
    expect(onSelect).toHaveBeenCalledWith("DEU");

    // Arrow navigation from CHN right -> KOR, then Enter activates KOR
    fireEvent.keyDown(chnTile, { key: "ArrowRight" });
    const korTile = view.container.querySelector('[data-code="KOR"]') as SVGGElement;
    expect(korTile.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(korTile, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("KOR");

    // Live readout displays Chinese name & formatted metric
    const readout = screen.getByRole("region", { name: "当前经济体读数" });
    expect(readout.textContent).toContain("KOR 韩国");
  });

  test("supports diverging-around-1.0 mode and wave mode (Wave 1, Wave 2 dashed, Untaxed, Imposer USA)", () => {
    const divItems: Record<string, EconomyGeoTileDatum> = {
      AUS: { value: 1.35, formatted: "1.350" },
      CHN: { value: 1.0, formatted: "1.000" },
      VNM: { value: 0.72, formatted: "0.720" },
    };
    const divView = render(
      <EconomyGeoGrid
        title="2020 年 GVC 位置指数地理分布"
        metricLabel="GVC 位置指数 GVCPs"
        mode="diverging"
        pivot={1}
        items={divItems}
      />,
    );
    const ausRect = divView.container.querySelector('[data-code="AUS"] .geo-grid-tile-bg')!;
    const chnRect = divView.container.querySelector('[data-code="CHN"] .geo-grid-tile-bg')!;
    const vnmRect = divView.container.querySelector('[data-code="VNM"] .geo-grid-tile-bg')!;
    expect(ausRect.getAttribute("fill")).toBe(GEO_DIV_PALETTE[6]);
    expect(chnRect.getAttribute("fill")).toBe(GEO_DIV_PALETTE[3]);
    expect(vnmRect.getAttribute("fill")).toBe(GEO_DIV_PALETTE[0]);
    cleanup();

    const waveItems: Record<string, EconomyGeoTileDatum> = {
      USA: { value: 0, formatted: "0", imposer: true, statusLabel: "加税发起国" },
      CHN: { value: 3.2, formatted: "3.20 个百分点", wave: 1 },
      FRA: { value: 1.1, formatted: "1.10 个百分点", wave: 2 },
      JPN: { value: 0, formatted: "0 个百分点", wave: 0 },
    };
    const waveView = render(
      <EconomyGeoGrid
        title="美国关税加征波次与暴露度 X"
        metricLabel="暴露度 X"
        mode="wave"
        items={waveItems}
        onSelect={() => {}}
      />,
    );
    // Wave 2 tile carries a dashed border for CVD redundancy
    const fraRect = waveView.container.querySelector('[data-code="FRA"] .geo-grid-tile-bg')!;
    expect(fraRect.getAttribute("stroke-dasharray")).toBe("3 2");
    // Partial dataset renders absent economies muted & aria-disabled without breaking layout
    const nzlTile = waveView.container.querySelector('[data-code="NZL"]')!;
    expect(nzlTile.getAttribute("aria-disabled")).toBe("true");
    expect(nzlTile.getAttribute("data-missing")).toBe("true");
    expect(waveView.container.textContent).toContain("当前数据集包含 4/76 个具名经济体");

    // Fixed scaleDomain allows wave intensity to respond to external sliders (e.g., Wave 2 Step 10)
    cleanup();
    const lowScale = render(
      <EconomyGeoGrid
        title="固定刻度"
        metricLabel="暴露度 X"
        mode="wave"
        scaleDomain={[0, 10]}
        items={{ CHN: { value: 1, wave: 1 } }}
      />,
    );
    const lowFill = lowScale.container.querySelector('[data-code="CHN"] .geo-grid-tile-bg')!.getAttribute("fill");
    cleanup();
    const highScale = render(
      <EconomyGeoGrid
        title="固定刻度"
        metricLabel="暴露度 X"
        mode="wave"
        scaleDomain={[0, 10]}
        items={{ CHN: { value: 9, wave: 1 } }}
      />,
    );
    const highFill = highScale.container.querySelector('[data-code="CHN"] .geo-grid-tile-bg')!.getAttribute("fill");
    expect(lowFill).not.toBe(highFill);
  });
});
