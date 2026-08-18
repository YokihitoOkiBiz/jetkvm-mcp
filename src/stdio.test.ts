import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

describe("stdio entry point compatibility", () => {
  it("supports MCP initialize and tools/list over real process stdio without calling a PC tool", async () => {
    const serverModule = pathToFileURL(resolve("src/server.ts")).href;
    const childProgram = `
      import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
      import { createServer } from ${JSON.stringify(serverModule)};
      const server = createServer({});
      const transport = new StdioServerTransport();
      transport.onclose = () => void server.close();
      await server.connect(transport);
    `;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "--input-type=module", "--eval", childProgram],
      cwd: process.cwd(),
      stderr: "pipe",
    });
    const client = new Client({ name: "hermes-stdio-compatibility-test", version: "1.0.0" });

    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toContain("take_screenshot");
      expect(tools.map(tool => tool.name)).toContain("ensure_unlocked");
    } finally {
      await client.close();
    }
  });
});
