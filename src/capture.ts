import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "playwright";

export interface PageDebugInfo {
  url: string;
  title: string;
  bodyText: string;
  counts: {
    video: number;
    passwordInput: number;
    form: number;
    root: number;
    jetKvmText: number;
  };
}

interface DebugDependencies {
  write?: typeof writeFile;
  ensureDirectory?: typeof mkdir;
  log?: (message: string) => void;
}

// SECURITY: MCPクライアントが指定する名前を検証し、生成画像を許可済みscreenshotsディレクトリ内に限定する。
export function resolveOutputPath(
  screenshotDirectory: string,
  filename: string,
  cwd = process.cwd(),
): string {
  if (!filename.toLowerCase().endsWith(".png")) {
    throw new Error("Screenshot filename must end with .png");
  }

  const root = path.resolve(cwd, screenshotDirectory);
  const outputPath = path.resolve(root, filename);
  const relative = path.relative(root, outputPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Screenshot output must stay inside JETKVM_SCREENSHOT_DIR");
  }
  return outputPath;
}

// WHY: JetKVM UI全体の画面キャプチャではなく、PC1から受信した映像frameだけを取得する。
// JetKVM公式実装との対応: WebRTCVideoがsrcObjectを設定したvideoを、videoWidth/videoHeight寸法のcanvasへ描画する。
export async function captureVideoFrame(page: Page, timeoutMs = 30_000): Promise<Buffer> {
  const video = page.locator("video").first();
  await video.waitFor({ state: "attached", timeout: timeoutMs });
  await page.waitForFunction(
    () => {
      const element = document.querySelector("video");
      return (
        element instanceof HTMLVideoElement &&
        element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        element.videoWidth > 0 &&
        element.videoHeight > 0
      );
    },
    undefined,
    { timeout: timeoutMs },
  );

  const base64 = await video.evaluate(element => {
    // WHY: locator.screenshotはCSS上の表示寸法になるため、videoWidth/videoHeightを使って受信frameのpixel寸法を保持する。
    const videoElement = element as HTMLVideoElement;
    const canvas = document.createElement("canvas");
    canvas.width = videoElement.videoWidth;
    canvas.height = videoElement.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create a 2D canvas context");
    context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
  });

  return Buffer.from(base64, "base64");
}

// FLOW: WebRTC video待機前にDOM状態を収集し、HTML → full-page PNG → stderr要約の順で障害証跡を残す。
export async function savePageDebug(
  page: Page,
  directory: string,
  dependencies: DebugDependencies = {},
): Promise<PageDebugInfo> {
  const write = dependencies.write ?? writeFile;
  const ensureDirectory = dependencies.ensureDirectory ?? mkdir;
  const log = dependencies.log ?? console.error;
  const bodyText = await page.evaluate(() => document.body?.innerText.slice(0, 2000) ?? "");
  const selectors = {
    video: "video",
    passwordInput: 'input[type="password"]',
    form: "form",
    root: "#root",
    jetKvmText: "text=JetKVM",
  } as const;
  const countEntries = await Promise.all(
    Object.entries(selectors).map(async ([name, selector]) => [name, await page.locator(selector).count()]),
  );
  const info: PageDebugInfo = {
    url: page.url(),
    title: await page.title(),
    bodyText,
    counts: Object.fromEntries(countEntries) as PageDebugInfo["counts"],
  };

  await ensureDirectory(directory, { recursive: true });
  await write(path.join(directory, "debug-page.html"), await page.content(), "utf8");
  await page.screenshot({ path: path.join(directory, "debug-page.png"), fullPage: true });
  log(
    [
      `[JetKVM debug] URL: ${info.url}`,
      `[JetKVM debug] Title: ${info.title}`,
      `[JetKVM debug] Element counts: ${JSON.stringify(info.counts)}`,
      `[JetKVM debug] Body text (first 2000 chars):\n${info.bodyText}`,
    ].join("\n"),
  );
  return info;
}
