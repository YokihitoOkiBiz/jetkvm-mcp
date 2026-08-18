import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { JetKvmSession, type SessionDependencies } from "./session.js";

const config = {
  jetKvmUrl: "http://192.0.2.10/",
  password: "secret",
  screenshotDirectory: "./screenshots",
};

function setup(overrides: Partial<SessionDependencies> = {}) {
  const page = {
    goto: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    waitForURL: vi.fn().mockResolvedValue(undefined),
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValue({
      url: "http://192.0.2.10/",
      title: "JetKVM",
      videoCount: 1,
      readyState: 4,
      videoWidth: 1920,
      videoHeight: 1080,
    }),
    locator: vi.fn().mockReturnValue({
      isVisible: vi.fn().mockResolvedValue(false),
      fill: vi.fn().mockResolvedValue(undefined),
      click: vi.fn().mockResolvedValue(undefined),
    }),
  };
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const browser = {
    newContext: vi.fn().mockResolvedValue(context),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const input = {
    moveMouse: vi.fn(),
    click: vi.fn(),
    doubleClick: vi.fn(),
    scroll: vi.fn(),
    pressKey: vi.fn(),
    hotkey: vi.fn(),
    typeText: vi.fn(),
    typeSecretText: vi.fn(),
  };
  const dependencies: SessionDependencies = {
    launchBrowser: vi.fn().mockResolvedValue(browser as never),
    captureFrame: vi.fn().mockResolvedValue(Buffer.from("png")),
    saveDebug: vi.fn().mockResolvedValue({}),
    writeFile: vi.fn().mockResolvedValue(undefined),
    makeDirectory: vi.fn().mockResolvedValue(undefined),
    isVideoReady: vi.fn().mockResolvedValue(true),
    waitForVideoReady: vi.fn().mockResolvedValue({ width: 1920, height: 1080 }),
    input,
    classifyScreen: vi.fn().mockResolvedValue("unknown"),
    analyzeScreen: vi.fn().mockResolvedValue({
      activeApplication: { name: "Slack", confidence: 0.9 },
      visibleText: "Slack",
      majorUiRegions: [],
      clickableCandidates: [],
      dimensions: { width: 1920, height: 1080 },
      confidence: 0.9,
    }),
    wait: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { session: new JetKvmSession(config, dependencies), dependencies, browser, context, page, input };
}

describe("JetKvmSession", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reuses one browser, context and page for repeated screenshots", async () => {
    const { session, dependencies, browser, context } = setup();
    await session.start();
    await session.takeScreenshot("one.png");
    await session.takeScreenshot("two.png");

    expect(dependencies.launchBrowser).toHaveBeenCalledOnce();
    expect(browser.newContext).toHaveBeenCalledOnce();
    expect(context.newPage).toHaveBeenCalledOnce();
    expect(dependencies.captureFrame).toHaveBeenCalledTimes(2);
    expect(dependencies.writeFile).toHaveBeenNthCalledWith(
      1,
      path.resolve("screenshots/one.png"),
      Buffer.from("png"),
      { flag: "w" },
    );
  });

  it("routes mouse and keyboard tools through the shared input driver", async () => {
    const { session, input } = setup();
    await session.start();

    await session.moveMouse(100, 200);
    await session.click(300, 400, "right");
    await session.pressKey("Enter");
    await session.hotkey(["META", "L"]);
    await session.typeText("Hello 123");

    expect(input.moveMouse).toHaveBeenCalledWith(expect.anything(), 100, 200);
    expect(input.click).toHaveBeenCalledWith(expect.anything(), 300, 400, "right");
    expect(input.pressKey).toHaveBeenCalledWith(expect.anything(), "Enter");
    expect(input.hotkey).toHaveBeenCalledWith(expect.anything(), ["META", "L"]);
    expect(input.typeText).toHaveBeenCalledWith(expect.anything(), "Hello 123");
  });

  it("captures and analyzes a screen without invoking the input driver", async () => {
    const { session, dependencies, input } = setup();
    await session.start();
    const result = await session.analyzeScreen("vision.png");

    expect(dependencies.captureFrame).toHaveBeenCalledOnce();
    expect(dependencies.analyzeScreen).toHaveBeenCalledWith(path.resolve("screenshots/vision.png"));
    expect(result.vision.activeApplication.name).toBe("Slack");
    expect(input.moveMouse).not.toHaveBeenCalled();
    expect(input.click).not.toHaveBeenCalled();
  });

  it("creates a fail-closed action plan without invoking the input driver", async () => {
    const { session, input } = setup();
    await session.start();
    const result = await session.planAction({
      intendedAction: "click",
      target: "Search",
      expectedResult: "Search becomes focused",
    });

    expect(result.plan.status).toBe("refused");
    expect(input.click).not.toHaveBeenCalled();
    expect(input.typeText).not.toHaveBeenCalled();
  });

  it("executes a risk-approved plan and verifies a post-action frame change", async () => {
    const captureFrame = vi.fn()
      .mockResolvedValueOnce(Buffer.from("before"))
      .mockResolvedValueOnce(Buffer.from("after"));
    const analyzeScreen = vi.fn().mockResolvedValue({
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
    });
    const { session, input } = setup({ captureFrame, analyzeScreen });
    await session.start();
    const result = await session.executeAction({
      intendedAction: "click",
      target: "Search",
      expectedResult: "Search becomes focused",
      approvedRisk: "medium",
    }, "test-action");

    expect(result.status).toBe("executed_verified");
    expect(result.screenChanged).toBe(true);
    expect(input.click).toHaveBeenCalledWith(expect.anything(), 900, 120, "left");
    expect(captureFrame).toHaveBeenCalledTimes(2);
    expect(analyzeScreen).toHaveBeenCalledTimes(2);
  });

  it("refuses execution when approved risk is below the planned risk", async () => {
    const analyzeScreen = vi.fn().mockResolvedValue({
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
    });
    const { session, input } = setup({ analyzeScreen });
    await session.start();
    const result = await session.executeAction({
      intendedAction: "click",
      target: "Search",
      expectedResult: "Search becomes focused",
      approvedRisk: "low",
    });
    expect(result.status).toBe("refused");
    expect(input.click).not.toHaveBeenCalled();
  });

  it("automatically reconnects once when WebRTC is disconnected", async () => {
    const isVideoReady = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { session, page, input } = setup({ isVideoReady });
    await session.start();
    await session.moveMouse(10, 20);

    expect(page.reload).toHaveBeenCalledOnce();
    expect(input.moveMouse).toHaveBeenCalledOnce();
  });

  it("returns a clear concurrent-session error after one failed reconnect", async () => {
    const isVideoReady = vi.fn().mockResolvedValue(false);
    const waitForVideoReady = vi
      .fn()
      .mockResolvedValueOnce({ width: 1920, height: 1080 })
      .mockRejectedValueOnce(new Error("timeout"));
    const { session, page } = setup({ isVideoReady, waitForVideoReady });
    await session.start();

    await expect(session.takeScreenshot("failed.png")).rejects.toThrow(
      /another JetKVM WebRTC session/i,
    );
    expect(page.reload).toHaveBeenCalledOnce();
  });

  it("closes page context and browser cleanly", async () => {
    const { session, browser, context } = setup();
    await session.start();
    await session.close();
    expect(context.close).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it("coalesces concurrent close requests", async () => {
    const { session, browser, context } = setup();
    await session.start();
    await Promise.all([session.close(), session.close()]);
    expect(context.close).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledOnce();
  });
});
