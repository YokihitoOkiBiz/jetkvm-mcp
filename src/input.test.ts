import { describe, expect, it, vi } from "vitest";

import { BrowserInputDriver, normalizeKey, textToKeyboardEvents } from "./input.js";

describe("BrowserInputDriver", () => {
  it("dispatches move, click, double click and scroll through page evaluation", async () => {
    const page = {
      evaluate: vi.fn().mockResolvedValue({
        route: "official-e2e-hid-hook",
        video: { x: 10, y: 20, width: 1920, height: 1080 },
        hid: { x: 171, y: 607 },
        hidReady: true,
        rpcDataChannelState: "open",
        webRtcConnected: true,
      }),
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const driver = new BrowserInputDriver();

    await driver.moveMouse(page as never, 10, 20);
    await driver.click(page as never, 30, 40, "left");
    await driver.doubleClick(page as never, 50, 60);
    await driver.scroll(page as never, 1, -2);

    expect(page.evaluate).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM HID move]"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM HID click]"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM HID double-click]"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM RPC scroll]"));
    expect(page.evaluate.mock.calls.map(call => call[1])).toEqual([
      { kind: "move", x: 10, y: 20 },
      { kind: "click", x: 30, y: 40, button: "left", count: 1 },
      { kind: "click", x: 50, y: 60, button: "left", count: 2 },
      { kind: "scroll", dx: 1, dy: -2 },
    ]);
  });

  it("dispatches press_key, hotkey and ASCII type_text through page evaluation", async () => {
    const page = {
      evaluate: vi.fn().mockResolvedValueOnce({
        route: "official-e2e-keypress-hook",
        code: "Enter",
        hidUsage: 0x28,
        downSent: true,
        upSent: true,
        hidReady: true,
        rpcDataChannelState: "open",
        webRtcConnected: true,
      }),
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const driver = new BrowserInputDriver();

    await driver.pressKey(page as never, "Enter");
    await driver.hotkey(page as never, ["META", "L"]);
    await driver.typeText(page as never, "Az!");

    expect(page.evaluate).toHaveBeenCalledTimes(3);
    expect(page.evaluate.mock.calls[0][1]).toEqual({ kind: "keypress", code: "Enter", hidUsage: 0x28 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM HID key]"));
    expect(page.evaluate.mock.calls[1][1]).toMatchObject({
      kind: "hotkey-hid",
      keys: [
        { code: "MetaLeft", hidUsage: 0xe3 },
        { code: "KeyL", hidUsage: 0x0f },
      ],
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[JetKVM HID hotkey]"));
    expect(page.evaluate.mock.calls[2][1]).toEqual({
      kind: "text-hid",
      events: [
        { code: "KeyA", hidUsage: 0x04, shift: true },
        { code: "KeyZ", hidUsage: 0x1d, shift: false },
        { code: "Digit1", hidUsage: 0x1e, shift: true },
      ],
    });
  });
});

describe("keyboard mappings", () => {
  it("maps macOS META/CMD and named keys", () => {
    expect(normalizeKey("META")).toBe("MetaLeft");
    expect(normalizeKey("CMD")).toBe("MetaLeft");
    expect(normalizeKey("TAB")).toBe("Tab");
    expect(normalizeKey("ArrowUp")).toBe("ArrowUp");
    expect(normalizeKey("l")).toBe("KeyL");
  });

  it("maps ASCII text and rejects non-ASCII input", () => {
    expect(textToKeyboardEvents("A1!")).toEqual([
      { code: "KeyA", key: "A", shift: true },
      { code: "Digit1", key: "1", shift: false },
      { code: "Digit1", key: "!", shift: true },
    ]);
    expect(() => textToKeyboardEvents("日本語")).toThrow(/ASCII/);
  });
});
