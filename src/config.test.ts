import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

import { loadConfig } from "./config.js";

describe("unlock configuration", () => {
  it("loads the optional PC password without requiring it at server startup", () => {
    expect(loadConfig({ JETKVM_PASSWORD: "kvm", JETKVM_PC_PASSWORD: "pc" }).pcPassword).toBe("pc");
    expect(loadConfig({ JETKVM_PASSWORD: "kvm" }).pcPassword).toBeUndefined();
  });

  it("keeps .env ignored and documents only an empty PC password example", async () => {
    const [ignore, example] = await Promise.all([readFile(".gitignore", "utf8"), readFile(".env.example", "utf8")]);
    expect(ignore.split(/\r?\n/)).toContain(".env");
    expect(example).toContain("JETKVM_PC_PASSWORD=");
    expect(example).not.toMatch(/JETKVM_PC_PASSWORD=.+/);
  });
});
