/**
 * Border-safe 76-economy geographic tile grid layout for OECD ICIO named economies.
 *
 * Uses equal-size schematic tiles arranged in approximate continental positions
 * (18 columns × 10 rows) with NO political borders, coastlines, or administrative
 * boundaries. ROW (Rest of World accounting remainder) is intentionally excluded
 * and disclosed in the chart footnote.
 */
import { COUNTRY_NAMES } from "./shared";

export type GeoGridRegion =
  | "americas"
  | "europe"
  | "me_africa"
  | "se_south_asia"
  | "east_asia"
  | "oceania";

export interface GeoGridTile {
  readonly code: string;
  readonly col: number;
  readonly row: number;
  readonly region: GeoGridRegion;
}

export interface GeoGridRegionLabel {
  readonly region: GeoGridRegion;
  readonly label: string;
  /** Anchor position in grid coordinates (col, row); placed in guaranteed empty space. */
  readonly col: number;
  readonly row: number;
  readonly anchor: "start" | "middle" | "end";
}

export const GEO_GRID_COLS = 18;
export const GEO_GRID_ROWS = 10;

export const GEO_GRID_DEFAULT_CAPTION =
  "OECD ICIO 76 个具名统计经济体地理示意格（不含国界线，非行政区划地图）";

export const GEO_GRID_DEFAULT_FOOTNOTE =
  "说明：示意格仅按统计口径并列展示 76 个具名经济体的相对地理方位，不绘制国界线或海岸线；不含 ROW（世界其他地区余项）。";

/**
 * Deterministic 18×10 schematic placement for all 76 named OECD ICIO economies
 * (`Object.keys(COUNTRY_NAMES)` minus `"ROW"`). Packed to 18 columns so tiles
 * remain ~34–37px wide inside a 1000px viewport card (~682px inner width).
 */
export const GEO_GRID_TILES: readonly GeoGridTile[] = [
  // Americas (9) — cols 0..2, rows 0..6
  { code: "CAN", col: 0, row: 0, region: "americas" },
  { code: "USA", col: 0, row: 1, region: "americas" },
  { code: "MEX", col: 0, row: 2, region: "americas" },
  { code: "CRI", col: 1, row: 3, region: "americas" },
  { code: "COL", col: 1, row: 4, region: "americas" },
  { code: "PER", col: 1, row: 5, region: "americas" },
  { code: "BRA", col: 2, row: 5, region: "americas" },
  { code: "CHL", col: 1, row: 6, region: "americas" },
  { code: "ARG", col: 2, row: 6, region: "americas" },

  // Europe (35) — cols 4..11, rows 0..5
  { code: "ISL", col: 4, row: 0, region: "europe" },
  { code: "NOR", col: 6, row: 0, region: "europe" },
  { code: "SWE", col: 7, row: 0, region: "europe" },
  { code: "FIN", col: 8, row: 0, region: "europe" },
  { code: "RUS", col: 11, row: 0, region: "europe" },

  { code: "IRL", col: 4, row: 1, region: "europe" },
  { code: "GBR", col: 5, row: 1, region: "europe" },
  { code: "NLD", col: 6, row: 1, region: "europe" },
  { code: "DNK", col: 7, row: 1, region: "europe" },
  { code: "EST", col: 8, row: 1, region: "europe" },
  { code: "LVA", col: 9, row: 1, region: "europe" },
  { code: "BLR", col: 10, row: 1, region: "europe" },

  { code: "FRA", col: 5, row: 2, region: "europe" },
  { code: "BEL", col: 6, row: 2, region: "europe" },
  { code: "DEU", col: 7, row: 2, region: "europe" },
  { code: "POL", col: 8, row: 2, region: "europe" },
  { code: "LTU", col: 9, row: 2, region: "europe" },
  { code: "UKR", col: 10, row: 2, region: "europe" },

  { code: "PRT", col: 4, row: 3, region: "europe" },
  { code: "ESP", col: 5, row: 3, region: "europe" },
  { code: "LUX", col: 6, row: 3, region: "europe" },
  { code: "CHE", col: 7, row: 3, region: "europe" },
  { code: "CZE", col: 8, row: 3, region: "europe" },
  { code: "SVK", col: 9, row: 3, region: "europe" },
  { code: "ROU", col: 10, row: 3, region: "europe" },

  { code: "ITA", col: 5, row: 4, region: "europe" },
  { code: "AUT", col: 6, row: 4, region: "europe" },
  { code: "SVN", col: 7, row: 4, region: "europe" },
  { code: "HUN", col: 8, row: 4, region: "europe" },
  { code: "BGR", col: 9, row: 4, region: "europe" },
  { code: "TUR", col: 10, row: 4, region: "europe" },

  { code: "MLT", col: 5, row: 5, region: "europe" },
  { code: "HRV", col: 6, row: 5, region: "europe" },
  { code: "GRC", col: 8, row: 5, region: "europe" },
  { code: "CYP", col: 9, row: 5, region: "europe" },

  // Middle East & Africa (11) — cols 4..11, rows 5..8
  { code: "ISR", col: 10, row: 5, region: "me_africa" },
  { code: "JOR", col: 11, row: 5, region: "me_africa" },
  { code: "MAR", col: 4, row: 6, region: "me_africa" },
  { code: "TUN", col: 6, row: 6, region: "me_africa" },
  { code: "EGY", col: 8, row: 6, region: "me_africa" },
  { code: "SAU", col: 10, row: 6, region: "me_africa" },
  { code: "SEN", col: 4, row: 7, region: "me_africa" },
  { code: "CIV", col: 5, row: 7, region: "me_africa" },
  { code: "NGA", col: 6, row: 7, region: "me_africa" },
  { code: "CMR", col: 7, row: 7, region: "me_africa" },
  { code: "ZAF", col: 7, row: 8, region: "me_africa" },

  // Central, South & Southeast Asia (14: KAZ + 3 South Asia + 10 SE Asia)
  { code: "KAZ", col: 11, row: 1, region: "se_south_asia" },
  { code: "PAK", col: 12, row: 3, region: "se_south_asia" },
  { code: "IND", col: 13, row: 3, region: "se_south_asia" },
  { code: "BGD", col: 13, row: 4, region: "se_south_asia" },
  { code: "MMR", col: 14, row: 4, region: "se_south_asia" },
  { code: "LAO", col: 15, row: 4, region: "se_south_asia" },
  { code: "VNM", col: 16, row: 4, region: "se_south_asia" },
  { code: "PHL", col: 17, row: 4, region: "se_south_asia" },
  { code: "THA", col: 14, row: 5, region: "se_south_asia" },
  { code: "KHM", col: 15, row: 5, region: "se_south_asia" },
  { code: "BRN", col: 16, row: 5, region: "se_south_asia" },
  { code: "MYS", col: 14, row: 6, region: "se_south_asia" },
  { code: "SGP", col: 15, row: 6, region: "se_south_asia" },
  { code: "IDN", col: 15, row: 7, region: "se_south_asia" },

  // East Asia (5) — cols 15..17, rows 2..3
  { code: "CHN", col: 15, row: 2, region: "east_asia" },
  { code: "KOR", col: 16, row: 2, region: "east_asia" },
  { code: "JPN", col: 17, row: 2, region: "east_asia" },
  { code: "HKG", col: 15, row: 3, region: "east_asia" },
  { code: "TWN", col: 16, row: 3, region: "east_asia" },

  // Oceania (2) — cols 16..17, rows 8..9
  { code: "AUS", col: 16, row: 8, region: "oceania" },
  { code: "NZL", col: 17, row: 9, region: "oceania" },
];

export const GEO_GRID_BY_CODE: Readonly<Record<string, GeoGridTile>> = Object.fromEntries(
  GEO_GRID_TILES.map((tile) => [tile.code, tile]),
);

/** Named OECD ICIO economies (excluding the ROW accounting remainder). */
export const NAMED_ICIO_ECONOMIES: readonly string[] = Object.keys(COUNTRY_NAMES).filter(
  (code) => code !== "ROW",
);

/** Subtle orientation labels placed in empty cells/top header strip. */
export const GEO_GRID_REGION_LABELS: readonly GeoGridRegionLabel[] = [
  { region: "americas", label: "美洲", col: 1, row: -0.45, anchor: "middle" },
  { region: "europe", label: "欧洲", col: 7.5, row: -0.45, anchor: "middle" },
  { region: "east_asia", label: "东亚", col: 16, row: 1.55, anchor: "middle" },
  { region: "se_south_asia", label: "南亚·东南亚", col: 12.8, row: 7.5, anchor: "middle" },
  { region: "me_africa", label: "中东·非洲", col: 5.5, row: 9.45, anchor: "middle" },
  { region: "oceania", label: "大洋洲", col: 14.7, row: 9.45, anchor: "middle" },
];

/** Ordered available tiles in row-major reading order (top-left → bottom-right). */
export function orderedAvailableTiles(availableCodes: ReadonlySet<string>): GeoGridTile[] {
  return GEO_GRID_TILES
    .filter((tile) => availableCodes.has(tile.code))
    .sort((a, b) => a.row - b.row || a.col - b.col);
}

/**
 * 2D arrow-key roving focus across available (interactive) tiles.
 * Gracefully skips missing/disabled tiles (e.g., on the 14-economy CI synthetic dataset).
 */
export function nextGeoGridCode(
  availableCodes: ReadonlySet<string>,
  currentCode: string,
  key: string,
): string | null {
  const ordered = orderedAvailableTiles(availableCodes);
  if (!ordered.length) return null;
  if (key === "Home") return ordered[0].code;
  if (key === "End") return ordered[ordered.length - 1].code;

  const current = GEO_GRID_BY_CODE[currentCode];
  if (!current || !availableCodes.has(currentCode)) {
    return key === "ArrowLeft" || key === "ArrowUp"
      ? ordered[ordered.length - 1].code
      : ordered[0].code;
  }

  const idx = ordered.findIndex((tile) => tile.code === currentCode);
  if (key === "ArrowRight") {
    const sameRowRight = ordered.find((tile) => tile.row === current.row && tile.col > current.col);
    return sameRowRight ? sameRowRight.code : ordered[(idx + 1) % ordered.length].code;
  }
  if (key === "ArrowLeft") {
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (ordered[i].row === current.row && ordered[i].col < current.col) return ordered[i].code;
    }
    return ordered[(idx - 1 + ordered.length) % ordered.length].code;
  }
  if (key === "ArrowDown" || key === "ArrowUp") {
    const down = key === "ArrowDown";
    const candidates = ordered.filter((tile) => (down ? tile.row > current.row : tile.row < current.row));
    const pool = candidates.length
      ? candidates
      : ordered.filter((tile) => tile.code !== current.code);
    if (!pool.length) return current.code;
    const score = (tile: GeoGridTile) => {
      const dr = candidates.length
        ? Math.abs(tile.row - current.row)
        : down
          ? tile.row + (GEO_GRID_ROWS - current.row)
          : (GEO_GRID_ROWS - tile.row) + current.row;
      const dc = Math.abs(tile.col - current.col);
      return dr + dc * 2;
    };
    let best = pool[0];
    let bestScore = score(best);
    for (let i = 1; i < pool.length; i += 1) {
      const candidate = pool[i];
      const s = score(candidate);
      if (s < bestScore || (s === bestScore && Math.abs(candidate.col - current.col) < Math.abs(best.col - current.col))) {
        best = candidate;
        bestScore = s;
      }
    }
    return best.code;
  }
  return null;
}
