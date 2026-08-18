import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { loadConfig } from "./config.js";
import { JetKvmSession } from "./session.js";

// SECURITY: MCPには画面取得と明示的に許可したHID操作だけを公開し、JetKVMの管理機能は公開しない。
// FLOW: MCP handlerは検証済み引数をsessionへ委譲し、Playwrightや資格情報を公開APIへ漏らさない。
export function createServer(session: JetKvmSession): McpServer {
  const server = new McpServer({ name: "jetkvm", version: "0.2.0" });

  server.registerTool(
    "take_screenshot",
    {
      title: "Take JetKVM screenshot",
      description: "Capture the current native-resolution PC1 video frame from the persistent JetKVM WebRTC session.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        filename: z.string().optional().describe("PNG filename inside JETKVM_SCREENSHOT_DIR"),
      },
    },
    async ({ filename }) => {
      const { png, outputPath } = await session.takeScreenshot(filename);

      return {
        content: [
          { type: "text" as const, text: `Saved PC1 screenshot to ${outputPath}` },
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
        ],
      };
    },
  );

  server.registerTool(
    "analyze_screen",
    {
      title: "Analyze PC1 screen",
      description: "Capture one PC1 frame and use local OCR to return the active application, visible text, major UI regions, and click candidates without sending input.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        filename: z.string().optional().describe("PNG filename inside JETKVM_SCREENSHOT_DIR"),
      },
    },
    async ({ filename }) => {
      const result = await session.analyzeScreen(filename);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  server.registerTool(
    "plan_action",
    {
      title: "Plan a safe PC1 action",
      description: "Capture and analyze the latest PC1 frame, then generate a fail-closed action plan. This tool does not execute input.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        intendedAction: z.enum(["move_mouse", "click", "scroll", "press_key", "hotkey", "type_text"]),
        target: z.string().min(1).max(200),
        expectedResult: z.string().min(1).max(500),
        filename: z.string().optional(),
      },
    },
    async ({ intendedAction, target, expectedResult, filename }) => {
      const result = await session.planAction({ intendedAction, target, expectedResult }, filename);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  server.registerTool(
    "move_mouse",
    {
      description: "Move the PC1 mouse to absolute native video coordinates without clicking.",
      inputSchema: { x: z.number().int().nonnegative(), y: z.number().int().nonnegative() },
    },
    async ({ x, y }) => {
      await session.moveMouse(x, y);
      return { content: [{ type: "text", text: `Moved PC1 mouse to (${x}, ${y})` }] };
    },
  );

  server.registerTool(
    "execute_action",
    {
      description: "Plan, risk-gate, execute, and verify one PC1 action using before/after screenshots. Never reports success from input dispatch alone.",
      inputSchema: {
        intendedAction: z.enum(["move_mouse", "click", "scroll", "press_key", "hotkey", "type_text"]),
        target: z.string().min(1).max(200),
        expectedResult: z.string().min(1).max(500),
        approvedRisk: z.enum(["low", "medium", "high"]),
        button: z.enum(["left", "right", "middle"]).optional(),
        dx: z.number().finite().optional(),
        dy: z.number().finite().optional(),
        key: z.string().min(1).max(32).optional(),
        keys: z.array(z.string().min(1).max(32)).min(2).max(6).optional(),
        text: z.string().max(4096).optional(),
        focusTarget: z.boolean().optional(),
        filenamePrefix: z.string().min(1).max(120).optional(),
      },
    },
    async ({ filenamePrefix, ...request }) => {
      const result = await session.executeAction(request, filenamePrefix);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  server.registerTool(
    "click",
    {
      description: "Click PC1 at native video coordinates.",
      inputSchema: {
        x: z.number().int().nonnegative(),
        y: z.number().int().nonnegative(),
        button: z.enum(["left", "right", "middle"]).default("left"),
      },
    },
    async ({ x, y, button }) => {
      await session.click(x, y, button);
      return { content: [{ type: "text", text: `Clicked ${button} at (${x}, ${y})` }] };
    },
  );

  server.registerTool(
    "double_click",
    {
      description: "Double-click PC1 with the left button at native video coordinates.",
      inputSchema: { x: z.number().int().nonnegative(), y: z.number().int().nonnegative() },
    },
    async ({ x, y }) => {
      await session.doubleClick(x, y);
      return { content: [{ type: "text", text: `Double-clicked at (${x}, ${y})` }] };
    },
  );

  server.registerTool(
    "scroll",
    {
      description: "Scroll PC1 through JetKVM's official wheel event path.",
      inputSchema: { dx: z.number().finite(), dy: z.number().finite() },
    },
    async ({ dx, dy }) => {
      await session.scroll(dx, dy);
      return { content: [{ type: "text", text: `Scrolled PC1 by (${dx}, ${dy})` }] };
    },
  );

  server.registerTool(
    "press_key",
    {
      description: "Press and release one named key on PC1, such as Enter, Escape, Tab, or ArrowUp.",
      inputSchema: { key: z.string().min(1).max(32) },
    },
    async ({ key }) => {
      await session.pressKey(key);
      return { content: [{ type: "text", text: `Pressed ${key}` }] };
    },
  );

  server.registerTool(
    "hotkey",
    {
      description: "Send a PC1 hotkey. META and CMD map to the macOS Command key.",
      inputSchema: { keys: z.array(z.string().min(1).max(32)).min(2).max(6) },
    },
    async ({ keys }) => {
      await session.hotkey(keys);
      return { content: [{ type: "text", text: `Sent hotkey ${keys.join("+")}` }] };
    },
  );

  server.registerTool(
    "type_text",
    {
      description: "Type printable ASCII text on PC1. Direct Japanese IME input is not supported.",
      inputSchema: { text: z.string().max(4096) },
    },
    async ({ text }) => {
      await session.typeText(text);
      return { content: [{ type: "text", text: `Typed ${text.length} ASCII characters` }] };
    },
  );

  server.registerTool(
    "unlock_pc",
    {
      description: "Unlock PC1 only when high-confidence local macOS lock-screen evidence is present. Takes no password argument.",
      inputSchema: {},
    },
    async () => {
      const result = await session.unlockPc();
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  server.registerTool(
    "ensure_unlocked",
    {
      description: "Check PC1 state and perform at most one unlock attempt only when a macOS lock screen is confidently detected.",
      inputSchema: {},
    },
    async () => {
      const result = await session.ensureUnlocked();
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  );

  return server;
}

// SECURITY: TCP listenerを開かず、起動元のローカルMCPクライアントとのstdin/stdoutだけを制御面にする。
async function main(): Promise<void> {
  const session = new JetKvmSession(loadConfig());
  await session.start();
  const server = createServer(session);
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void session.close();
  };

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await session.close();
    await server.close();
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  await server.connect(transport);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
