import { describe, expect, it } from "vitest";

import { planScreenAction } from "./planner.js";
import type { ScreenVision } from "./vision.js";

const vision: ScreenVision = {
  activeApplication: { name: "Slack", confidence: 0.9 },
  visibleText: "Slack Search",
  majorUiRegions: [],
  clickableCandidates: [{
    label: "Search",
    estimatedCoordinates: { x: 900, y: 120 },
    bounds: { x: 850, y: 100, width: 100, height: 40 },
    confidence: 0.88,
  }],
  dimensions: { width: 1920, height: 1080 },
  confidence: 0.84,
};

describe("planScreenAction", () => {
  it("plans a matched click without executing it", () => {
    expect(planScreenAction(vision, {
      intendedAction: "click",
      target: "Search",
      expectedResult: "Search field becomes focused",
    })).toEqual(expect.objectContaining({
      status: "planned",
      coordinates: { x: 900, y: 120 },
      riskLevel: "medium",
      confidence: 0.84,
    }));
  });

  it("refuses low-confidence or unmatched plans", () => {
    expect(planScreenAction({ ...vision, confidence: 0.2 }, {
      intendedAction: "click", target: "Search", expectedResult: "focus",
    }).status).toBe("refused");
    expect(planScreenAction(vision, {
      intendedAction: "type_text", target: "Message field", expectedResult: "draft appears",
    }).status).toBe("refused");
  });
});
