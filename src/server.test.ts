import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import { createServer } from "./server.js";

describe("MCP transport", () => {
  it("completes MCP initialization and exposes screenshot and unlock-state tools", async () => {
    const session = {
      takeScreenshot: vi.fn(),
      analyzeScreen: vi.fn(),
      planAction: vi.fn(),
      ensureUnlocked: vi.fn(),
    };
    const server = createServer(session as never);
    const client = new Client({ name: "stdio-compatibility-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      const names = tools.map(tool => tool.name);

      expect(names).toContain("take_screenshot");
      expect(names).toContain("analyze_screen");
      expect(names).toContain("plan_action");
      expect(names).toContain("ensure_unlocked");
      expect(session.takeScreenshot).not.toHaveBeenCalled();
      expect(session.analyzeScreen).not.toHaveBeenCalled();
      expect(session.ensureUnlocked).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("keeps the Hermes allowlist limited to screenshot and conservative lock-state handling", async () => {
    const config = await readFile("examples/hermes/config.yaml", "utf8");
    const includeLine = config.match(/^\s*include:\s*\[([^\]]+)]/m)?.[1] ?? "";
    const includedTools = includeLine.split(",").map(name => name.trim()).filter(Boolean);

    expect(includedTools).toEqual(["take_screenshot", "analyze_screen", "plan_action", "ensure_unlocked"]);
    expect(includedTools).not.toEqual(expect.arrayContaining([
      "move_mouse",
      "click",
      "double_click",
      "scroll",
      "press_key",
      "hotkey",
      "type_text",
      "unlock_pc",
    ]));
  });
});
