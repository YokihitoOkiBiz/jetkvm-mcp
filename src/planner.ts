import type { ClickableCandidate, ScreenVision } from "./vision.js";

export type PlannedAction = "move_mouse" | "click" | "scroll" | "press_key" | "hotkey" | "type_text";
export type ActionRisk = "low" | "medium" | "high";

export interface ActionPlanRequest {
  intendedAction: PlannedAction;
  target: string;
  expectedResult: string;
}

export interface ActionPlan {
  status: "planned" | "refused";
  intendedAction: PlannedAction;
  target: string;
  coordinates: { x: number; y: number } | null;
  expectedResult: string;
  riskLevel: ActionRisk;
  confidence: number;
  reason: string;
}

export interface VerifiedActionRequest extends ActionPlanRequest {
  approvedRisk: ActionRisk;
  button?: "left" | "right" | "middle";
  dx?: number;
  dy?: number;
  key?: string;
  keys?: string[];
  text?: string;
  focusTarget?: boolean;
}

export interface VerifiedActionResult {
  status: "refused" | "executed_verified" | "executed_unverified";
  plan: ActionPlan;
  beforePath: string;
  afterPath?: string;
  screenChanged: boolean;
  beforeVision: ScreenVision;
  afterVision?: ScreenVision;
  reason: string;
}

function riskFor(action: PlannedAction): ActionRisk {
  if (action === "move_mouse") return "low";
  if (action === "click" || action === "scroll") return "medium";
  return "high";
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function matchCandidate(candidates: ClickableCandidate[], target: string): ClickableCandidate | undefined {
  const needle = normalized(target);
  return candidates
    .filter(candidate => {
      const label = normalized(candidate.label);
      return label === needle || label.includes(needle) || needle.includes(label);
    })
    .sort((a, b) => b.confidence - a.confidence)[0];
}

// SECURITY: Planning never dispatches HID. Low-confidence or unmatched targets fail closed.
export function planScreenAction(vision: ScreenVision, request: ActionPlanRequest): ActionPlan {
  const riskLevel = riskFor(request.intendedAction);
  if (vision.confidence < 0.55) {
    return { ...request, status: "refused", coordinates: null, riskLevel, confidence: vision.confidence, reason: "Screen understanding confidence is below 0.55" };
  }
  const targetRequired = request.intendedAction === "move_mouse" || request.intendedAction === "click" || request.intendedAction === "type_text";
  const candidate = matchCandidate(vision.clickableCandidates, request.target);
  if (targetRequired && (!candidate || candidate.confidence < 0.55)) {
    return { ...request, status: "refused", coordinates: null, riskLevel, confidence: candidate?.confidence ?? 0, reason: "No sufficiently confident target candidate matched" };
  }
  return {
    ...request,
    status: "planned",
    coordinates: candidate?.estimatedCoordinates ?? null,
    riskLevel,
    confidence: candidate ? Math.min(vision.confidence, candidate.confidence) : vision.confidence,
    reason: "Plan generated from the latest read-only screen analysis; execution still requires post-action verification",
  };
}
