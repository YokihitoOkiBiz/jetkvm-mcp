import path from "node:path";

export interface AppConfig {
  jetKvmUrl: string;
  password: string;
  pcPassword?: string;
  screenshotDirectory: string;
}

// 🔵 Intent: Require the local password at runtime so credentials never enter source control.
// SECURITY: JetKVMとPC1の資格情報は用途を分離し、PC1側はunlock Tool内部だけへ渡す。
export function loadConfig(environment = process.env): AppConfig {
  const password = environment.JETKVM_PASSWORD;
  if (!password) throw new Error("JETKVM_PASSWORD is required");

  const jetKvmUrl = environment.JETKVM_URL ?? "http://jetkvm.local";
  const parsed = new URL(jetKvmUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("JETKVM_URL must use http or https");
  }

  const projectScreenshotDirectory = path.resolve(process.cwd(), "screenshots");
  const requestedScreenshotDirectory = path.resolve(
    process.cwd(),
    environment.JETKVM_SCREENSHOT_DIR ?? "./screenshots",
  );
  if (requestedScreenshotDirectory !== projectScreenshotDirectory) {
    // SECURITY: 任意パスへの画像書込みを許すと、MCPクライアントから既存ファイルを上書きできるため拒否する。
    throw new Error("JETKVM_SCREENSHOT_DIR must resolve to this project's screenshots directory");
  }

  return {
    jetKvmUrl: parsed.toString(),
    password,
    pcPassword: environment.JETKVM_PC_PASSWORD || undefined,
    screenshotDirectory: projectScreenshotDirectory,
  };
}
