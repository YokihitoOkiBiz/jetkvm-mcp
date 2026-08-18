import { describe, expect, it } from "vitest";

import { structureScreenVision, type VisionWord } from "./vision.js";

const word = (text: string, x: number, y: number, confidence = 90): VisionWord => ({
  text,
  confidence,
  bbox: { x0: x, y0: y, x1: x + Math.max(20, text.length * 10), y1: y + 24 },
});

describe("structureScreenVision", () => {
  it("extracts the active application, regions and candidate coordinates", () => {
    const result = structureScreenVision([
      word("Slack", 25, 15),
      word("File", 100, 15),
      word("channels", 40, 180),
      word("Search", 900, 120),
      word("Send", 1500, 900),
    ], 1920, 1080);

    expect(result.activeApplication).toEqual({ name: "Slack", confidence: 0.9 });
    expect(result.majorUiRegions.find(region => region.name === "left_sidebar")?.visibleText).toContain("channels");
    expect(result.clickableCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Search", estimatedCoordinates: { x: 930, y: 132 } }),
    ]));
    expect(result.confidence).toBeCloseTo(0.9);
  });

  it("returns low-confidence empty structure instead of inventing UI state", () => {
    const result = structureScreenVision([
      word("ー", 800, 600, 95),
      word("Te", 1200, 700, 80),
      word("岩", 1500, 800, 90),
    ], 1920, 1080);
    expect(result.activeApplication).toEqual({ name: null, confidence: 0 });
    expect(result.visibleText).toBe("");
    expect(result.clickableCandidates).toEqual([]);
    expect(result.confidence).toBe(0);
  });
});
