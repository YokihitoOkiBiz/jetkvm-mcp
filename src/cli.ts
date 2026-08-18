import { loadConfig } from "./config.js";
import { JetKvmSession } from "./session.js";

// 🔵 Intent: Provide a direct verification command that exercises the same capture path as the MCP tool.
async function main(): Promise<void> {
  const config = loadConfig();
  const session = new JetKvmSession(config);
  await session.start();
  try {
    const { outputPath } = await session.takeScreenshot(process.argv[2]);
    process.stdout.write(`${outputPath}\n`);
  } finally {
    await session.close();
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
