import { describe, expect, it, vi } from "vitest";

import { PNG } from "pngjs";

import { PcUnlockService, classifyMacOsEvidence, classifyMacOsText, createPasswordPromptOcrImage, type ScreenTextObservation } from "./unlock.js";

const locked: ScreenTextObservation[] = [
  { text: "17:24", x: 0.40, y: 0.08, width: 0.20, height: 0.12 },
  { text: "8月18日 (火)", x: 0.42, y: 0.05, width: 0.16, height: 0.04 },
  { text: "Touch ID or Enter Password", x: 0.42, y: 0.91, width: 0.16, height: 0.03 },
];
const unlocked: ScreenTextObservation[] = [
  { text: "Slack", x: 0.03, y: 0.00, width: 0.04, height: 0.02 },
  { text: "File", x: 0.07, y: 0.00, width: 0.03, height: 0.02 },
  { text: "Edit", x: 0.11, y: 0.00, width: 0.03, height: 0.02 },
  { text: "View", x: 0.15, y: 0.00, width: 0.03, height: 0.02 },
];

function setup(states: Array<"locked" | "unlocked" | "unknown">, password: string | null = "pc-secret") {
  const dependencies = {
    capture: vi.fn().mockResolvedValue(Buffer.from("png")),
    save: vi.fn().mockResolvedValue("/project/screenshots/unlock.png"),
    classify: vi.fn(),
    typeSecretText: vi.fn(),
    pressKey: vi.fn(),
    wait: vi.fn(),
  };
  for (const state of states) dependencies.classify.mockResolvedValueOnce(state);
  return { service: new PcUnlockService(password ?? undefined, dependencies), dependencies };
}

describe("macOS screen classification", () => {
  it("requires multiple positioned lock-screen landmarks", () => {
    expect(classifyMacOsText(locked)).toBe("locked");
    expect(classifyMacOsText(unlocked)).toBe("unlocked");
    expect(classifyMacOsText(locked.slice(0, 2))).toBe("unknown");
    expect(classifyMacOsText([])).toBe("unknown");
  });

  it("requires clock, date, and password prompt crops together", () => {
    expect(classifyMacOsEvidence({ clock: "17:24", date: "8月18日", passwordPrompt: "Touch ID or Enter Password", menuBar: "" })).toBe("locked");
    expect(classifyMacOsEvidence({ clock: "17:24", date: "8月18日", passwordPrompt: "", menuBar: "" })).toBe("unknown");
    expect(classifyMacOsEvidence({ clock: "", date: "", passwordPrompt: "", menuBar: "Slack File Edit View Window" })).toBe("unlocked");
    expect(classifyMacOsEvidence({ clock: "12:19", date: "", passwordPrompt: "", menuBar: "Slack File Edit View" })).toBe("unlocked");
    expect(classifyMacOsEvidence({ clock: "23:00", date: "© ⑧ 月 ⑱ 日 令 ー", passwordPrompt: "Touch ID or Enter Pasaword", menuBar: "" })).toBe("locked");
  });

  it("creates a local high-contrast OCR crop without retaining full-frame dimensions", () => {
    const source = new PNG({ width: 100, height: 100 });
    source.data.fill(120);
    for (let index = 3; index < source.data.length; index += 4) source.data[index] = 255;
    const transformed = PNG.sync.read(createPasswordPromptOcrImage(PNG.sync.write(source)));
    expect(transformed.width).toBe(80);
    expect(transformed.height).toBe(28);
    expect(new Set(Array.from(transformed.data).filter((_, index) => index % 4 !== 3))).toEqual(new Set([255]));
  });
});

describe("PcUnlockService", () => {
  it("does not input when the PC password is unset", async () => {
    const { service, dependencies } = setup(["locked"], null);
    await expect(service.unlock({} as never)).rejects.toThrow("JETKVM_PC_PASSWORD is required");
    expect(dependencies.typeSecretText).not.toHaveBeenCalled();
    expect(dependencies.pressKey).not.toHaveBeenCalled();
  });

  it("returns already unlocked without input", async () => {
    const { service, dependencies } = setup(["unlocked"]);
    await expect(service.ensureUnlocked({} as never)).resolves.toMatchObject({ status: "already_unlocked" });
    expect(dependencies.typeSecretText).not.toHaveBeenCalled();
    expect(dependencies.pressKey).not.toHaveBeenCalled();
  });

  it("types the secret and presses Enter exactly once only when locked", async () => {
    const { service, dependencies } = setup(["locked", "unlocked"]);
    const result = await service.unlock({} as never);
    expect(result).toMatchObject({ status: "unlocked" });
    expect(JSON.stringify(result)).not.toContain("pc-secret");
    expect(dependencies.typeSecretText).toHaveBeenCalledTimes(1);
    expect(dependencies.typeSecretText).toHaveBeenCalledWith(expect.anything(), "pc-secret");
    expect(dependencies.pressKey).toHaveBeenCalledOnce();
    expect(dependencies.pressKey).toHaveBeenCalledWith(expect.anything(), "Enter");
  });

  it("refuses input for unknown state", async () => {
    const { service, dependencies } = setup(["unknown"]);
    await expect(service.ensureUnlocked({} as never)).resolves.toMatchObject({ status: "state_unknown" });
    expect(dependencies.typeSecretText).not.toHaveBeenCalled();
    expect(dependencies.pressKey).not.toHaveBeenCalled();
  });

  it("does not retry after unlock failure", async () => {
    const { service, dependencies } = setup(["locked", "locked"]);
    await expect(service.unlock({} as never)).resolves.toMatchObject({ status: "unlock_failed" });
    expect(dependencies.typeSecretText).toHaveBeenCalledOnce();
    expect(dependencies.pressKey).toHaveBeenCalledOnce();
  });

  it("reuses unlock safely from ensure_unlocked", async () => {
    const { service, dependencies } = setup(["locked", "unlocked"]);
    await expect(service.ensureUnlocked({} as never)).resolves.toMatchObject({ status: "unlocked" });
    expect(dependencies.typeSecretText).toHaveBeenCalledOnce();
  });

  it("does not expose the password in errors, responses, or logs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { service, dependencies } = setup(["locked"]);
    dependencies.typeSecretText.mockRejectedValueOnce(new Error("HID input failed: pc-secret"));
    let message = "";
    try { await service.unlock({} as never); } catch (error) { message = String(error); }
    expect(message).not.toContain("pc-secret");
    expect(JSON.stringify(log.mock.calls)).not.toContain("pc-secret");
  });
});
