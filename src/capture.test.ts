import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { captureVideoFrame, resolveOutputPath, savePageDebug } from "./capture.js";

describe("resolveOutputPath", () => {
  it("creates a PNG path under the configured screenshot directory", () => {
    const result = resolveOutputPath("./shots", "current-screen.png", "/workspace");
    expect(result).toBe(path.resolve("/workspace", "shots/current-screen.png"));
  });

  it("rejects output paths outside the configured directory", () => {
    expect(() => resolveOutputPath("./shots", "../secret.png", "/workspace")).toThrow(
      /inside JETKVM_SCREENSHOT_DIR/,
    );
  });

  it("requires a png extension", () => {
    expect(() => resolveOutputPath("./shots", "screen.jpg", "/workspace")).toThrow(/\.png/);
  });
});

describe("captureVideoFrame", () => {
  it("waits for a live video frame and returns its PNG bytes", async () => {
    const png = Buffer.from("png-data");
    const locator = {
      first: vi.fn(),
      waitFor: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue(png.toString("base64")),
    };
    locator.first.mockReturnValue(locator);
    const page = {
      locator: vi.fn().mockReturnValue(locator),
      waitForFunction: vi.fn().mockResolvedValue(undefined),
    };

    await expect(captureVideoFrame(page as never, 1234)).resolves.toEqual(png);
    expect(page.locator).toHaveBeenCalledWith("video");
    expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), undefined, {
      timeout: 1234,
    });
  });
});

describe("savePageDebug", () => {
  it("writes page diagnostics and reports all requested element counts", async () => {
    const counts = new Map([
      ["video", 1],
      ['input[type="password"]', 0],
      ["form", 0],
      ["#root", 1],
      ["text=JetKVM", 2],
    ]);
    const page = {
      url: vi.fn().mockReturnValue("http://192.0.2.10/"),
      title: vi.fn().mockResolvedValue("JetKVM"),
      evaluate: vi.fn().mockResolvedValue("KVM body text"),
      content: vi.fn().mockResolvedValue("<html>debug</html>"),
      screenshot: vi.fn().mockResolvedValue(undefined),
      locator: vi.fn((selector: string) => ({
        count: vi.fn().mockResolvedValue(counts.get(selector)),
      })),
    };
    const write = vi.fn().mockResolvedValue(undefined);
    const ensureDirectory = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();

    const info = await savePageDebug(page as never, "/shots", {
      write,
      ensureDirectory,
      log,
    });

    expect(info).toMatchObject({
      url: "http://192.0.2.10/",
      title: "JetKVM",
      bodyText: "KVM body text",
      counts: { video: 1, passwordInput: 0, form: 0, root: 1, jetKvmText: 2 },
    });
    expect(write).toHaveBeenCalledWith("/shots/debug-page.html", "<html>debug</html>", "utf8");
    expect(page.screenshot).toHaveBeenCalledWith({
      path: "/shots/debug-page.png",
      fullPage: true,
    });
    expect(log).toHaveBeenCalledOnce();
  });
});
