import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { computeExposureWhatIf, TariffExposureSlider } from "./tariff-exposure-slider";

afterEach(cleanup);

describe("Step 10 exposure-only tariff slider", () => {
  test("computes X = w × τ accurately against the course baseline", () => {
    const base = computeExposureWhatIf({ w: 0.93, tauPercent: 25, taxed: true });
    expect(base.wPercentText).toBe("93.00");
    expect(base.xText).toBe("23.25");
    expect(base.courseXText).toBe("23.25");
    expect(base.deltaText).toBe("0");

    const higher = computeExposureWhatIf({ w: 0.93, tauPercent: 40, taxed: true });
    expect(higher.xText).toBe("37.20");
    expect(higher.deltaText).toBe("+13.95");

    const untaxed = computeExposureWhatIf({ w: 0.2, tauPercent: 25, taxed: false });
    expect(untaxed.courseTauPercent).toBe(0);
    expect(untaxed.courseXText).toBe("0");
    expect(untaxed.xText).toBe("5.00");
    expect(untaxed.deltaText).toBe("+5.00");
  });

  test("matches Step 10 hand-check precision so tiny w × τ never rounds to inconsistent digits", () => {
    // CHN B05_06: w = 0.0985%, X = 0.024625 pp -> must read "0.10% × 25% = 0.025", never "= 0.02".
    const small = computeExposureWhatIf({ w: 0.000985, tauPercent: 25, taxed: true });
    expect(small.wPercentText).toBe("0.10");
    expect(small.xText).toBe("0.025");
    expect(small.courseXText).toBe("0.025");
    expect(small.deltaText).toBe("0");

    const tiny = computeExposureWhatIf({ w: 0.000033, tauPercent: 25, taxed: true });
    expect(tiny.wPercentText).toBe("0.0033");
    expect(tiny.xText).toBe("0.00083");

    const wExtra = computeExposureWhatIf({ w: 0.00896, tauPercent: 25, taxed: true });
    expect(wExtra.wPercentText).toBe("0.896");
    expect(wExtra.xText).toBe("0.22");

    const view = render(<TariffExposureSlider country="CHN" industry="B05_06" w={0.000985} taxed />);
    expect(view.container.textContent).toContain("X = w × τ = 0.10% × 25% = 0.025 个百分点");
    expect(view.container.textContent).toContain("课程默认（τ = 25%）：X = 0.025 个百分点");
    expect(view.container.textContent).not.toContain("= 0.02 个百分点");
  });

  test("drags slider, clicks quick chips and resets to 25% without spoiling regression β̂", () => {
    const view = render(<TariffExposureSlider country="CAN" industry="C29" w={0.93} taxed />);
    expect(screen.getByText(/仅试算 X = w × τ（不改动已保存的 τ = 25% 报告材料）/)).toBeTruthy();
    expect(view.container.textContent).toContain("23.25 个百分点");
    // No regression spoilers (β, ΔY, 置信区间, 95% 区间) on Step 10.
    expect(view.container.textContent).not.toMatch(/β|ΔY|95% 区间|回归/);

    const slider = screen.getByRole("slider", { name: "试算加征税率 τ（%）" }) as HTMLInputElement;
    expect(slider.value).toBe("25");
    const reset = screen.getByRole("button", { name: "恢复 25%" }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);

    fireEvent.change(slider, { target: { value: "40" } });
    expect(slider.value).toBe("40");
    expect(view.container.textContent).toContain("37.20 个百分点");
    expect(view.container.textContent).toContain("+13.95 个百分点");
    expect(reset.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "60%" }));
    expect(slider.value).toBe("60");
    expect(view.container.textContent).toContain("55.80 个百分点");

    fireEvent.click(reset);
    expect(slider.value).toBe("25");
    expect(view.container.textContent).toContain("23.25 个百分点");
    expect(reset.disabled).toBe(true);
  });

  test("disables controls gracefully for USA imposer, service industries, and zero export share with 1-click CAN switch", () => {
    let switched = 0;
    const { rerender } = render(
      <TariffExposureSlider country="USA" industry="C29" w={0} taxed={false} isImposer onQuickSwitchToCanAuto={() => { switched += 1; }} />,
    );
    expect((screen.getByRole("slider") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("加征关税的一方");
    fireEvent.click(screen.getByRole("button", { name: "切换到 CAN 汽车业试算" }));
    expect(switched).toBe(1);

    rerender(<TariffExposureSlider country="CAN" industry="O" w={0.35} taxed isService onQuickSwitchToCanAuto={() => { switched += 1; }} />);
    expect((screen.getByRole("slider") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("非货物行业");

    rerender(<TariffExposureSlider country="BRN" industry="C22" w={0} taxed onQuickSwitchToCanAuto={() => { switched += 1; }} />);
    expect((screen.getByRole("slider") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("w = 0%");

    // Untaxed goods economy with positive w stays enabled with an explicit default τ = 0% note,
    // labels 25% without "默认", and resets to 0% (course default).
    rerender(<TariffExposureSlider country="AUS" industry="C29" w={0.2} taxed={false} />);
    const slider = screen.getByRole("slider") as HTMLInputElement;
    expect(slider.disabled).toBe(false);
    expect(screen.getByRole("note").textContent).toContain("默认 τ = 0%");
    expect(screen.getByRole("button", { name: "25%" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "25% 默认" })).toBeNull();
    const untaxedReset = screen.getByRole("button", { name: "恢复 0%（课程默认）" }) as HTMLButtonElement;
    expect(untaxedReset.disabled).toBe(false);
    fireEvent.click(untaxedReset);
    expect(slider.value).toBe("0");
    expect(untaxedReset.disabled).toBe(true);

    // When taxedKnown is false (overview pending/failed and row τ = 0), suppresses untaxed claim note.
    rerender(<TariffExposureSlider country="AUS" industry="C29" w={0.2} taxed={false} taxedKnown={false} />);
    expect(screen.queryByRole("note")).toBeNull();
    expect(document.body.textContent).not.toContain("在课程默认情景中未被加税");
  });

  test("hides .tariff-exposure-slider in @media print", async () => {
    const css = await Bun.file(new URL("./tariff-exposure-slider.css", import.meta.url)).text();
    const printBlock = css.slice(css.indexOf("@media print"));
    expect(printBlock).toMatch(/\.tariff-exposure-slider\s*\{\s*display:\s*none\s*!important/);
  });
});
