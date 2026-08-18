import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

import { captureVideoFrame, resolveOutputPath, savePageDebug } from "./capture.js";
import type { AppConfig } from "./config.js";
import { BrowserInputDriver, type InputDriver, type MouseButton } from "./input.js";
import { classifyMacOsScreen, PcUnlockService, type PcScreenState, type UnlockResult } from "./unlock.js";

export interface VideoDimensions {
  width: number;
  height: number;
}

export interface SessionDependencies {
  launchBrowser: () => Promise<Browser>;
  captureFrame: (page: Page, timeoutMs?: number) => Promise<Buffer>;
  saveDebug: (page: Page, directory: string) => Promise<unknown>;
  writeFile: typeof writeFile;
  makeDirectory: typeof mkdir;
  isVideoReady: (page: Page) => Promise<boolean>;
  waitForVideoReady: (page: Page, timeoutMs: number) => Promise<VideoDimensions>;
  input: InputDriver;
  classifyScreen: (imagePath: string) => Promise<PcScreenState>;
  wait: (ms: number) => Promise<void>;
}

const concurrentSessionMessage =
  "JetKVM video did not become ready within 30 seconds. Another JetKVM WebRTC session may exist; close the regular browser JetKVM tab and retry.";

function isAlreadyClosedError(error: unknown): boolean {
  const message = String(error);
  return message.includes("Failed to find context") || message.includes("Target page, context or browser has been closed");
}

async function defaultIsVideoReady(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const video = document.querySelector("video");
    return (
      video instanceof HTMLVideoElement &&
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    );
  });
}

async function defaultWaitForVideoReady(page: Page, timeoutMs: number): Promise<VideoDimensions> {
  await page.waitForFunction(
    () => {
      const video = document.querySelector("video");
      return (
        video instanceof HTMLVideoElement &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      );
    },
    undefined,
    { timeout: timeoutMs },
  );
  return page.locator("video").first().evaluate(video => ({
    width: (video as HTMLVideoElement).videoWidth,
    height: (video as HTMLVideoElement).videoHeight,
  }));
}

const defaultDependencies: SessionDependencies = {
  launchBrowser: () => chromium.launch({ headless: true }),
  captureFrame: captureVideoFrame,
  saveDebug: savePageDebug,
  writeFile,
  makeDirectory: mkdir,
  isVideoReady: defaultIsVideoReady,
  waitForVideoReady: defaultWaitForVideoReady,
  input: new BrowserInputDriver(),
  classifyScreen: classifyMacOsScreen,
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

export class JetKvmSession {
  // FLOW: start()で一度だけ生成し、全ToolをoperationQueueで直列化し、close()でまとめて破棄する。
  // WHY: JetKVMのWebRTC/HID状態はpageに保持されるため、Toolごとの再起動は接続競合と遅延を生む。
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private closePromise: Promise<void> | null = null;
  private operationQueue: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs = 30_000;
  private readonly unlockService: PcUnlockService;

  constructor(
    private readonly config: AppConfig,
    private readonly dependencies: SessionDependencies = defaultDependencies,
  ) {
    this.unlockService = new PcUnlockService(config.pcPassword, {
      capture: page => this.dependencies.captureFrame(page, this.timeoutMs),
      save: async (filename, png) => {
        const outputPath = resolveOutputPath(this.config.screenshotDirectory, filename);
        await this.dependencies.makeDirectory(path.dirname(outputPath), { recursive: true });
        await this.dependencies.writeFile(outputPath, png, { flag: "w" });
        return outputPath;
      },
      classify: imagePath => this.dependencies.classifyScreen(imagePath),
      typeSecretText: (page, secret) => this.dependencies.input.typeSecretText(page, secret),
      pressKey: (page, key) => this.dependencies.input.pressKey(page, key),
      wait: ms => this.dependencies.wait(ms),
    });
  }

  // 🔵 Intent: Start one browser/context/page and establish the single persistent JetKVM WebRTC session.
  async start(): Promise<void> {
    if (this.page) return;
    this.browser = await this.dependencies.launchBrowser();
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();
    try {
      await this.connect(false);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  // 🔵 Intent: Close the persistent browser resources exactly once when the MCP server exits.
  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      const context = this.context;
      const browser = this.browser;
      this.page = null;
      this.context = null;
      this.browser = null;
      if (context) {
        await context.close().catch(error => {
          if (!isAlreadyClosedError(error)) {
            console.error(`[JetKVM session] BrowserContext close warning: ${String(error)}`);
          }
        });
      }
      if (browser) {
        await browser.close().catch(error => {
          if (!isAlreadyClosedError(error)) {
            console.error(`[JetKVM session] Browser close warning: ${String(error)}`);
          }
        });
      }
    })();
    return this.closePromise;
  }

  // 🔵 Intent: Capture the native decoded video dimensions from the shared WebRTC session.
  async takeScreenshot(filename?: string): Promise<{ png: Buffer; outputPath: string }> {
    return this.run(async page => {
      const outputPath = resolveOutputPath(
        this.config.screenshotDirectory,
        filename ?? `jetkvm-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
      );
      const png = await this.dependencies.captureFrame(page, this.timeoutMs);
      await this.dependencies.makeDirectory(path.dirname(outputPath), { recursive: true });
      await this.dependencies.writeFile(outputPath, png, { flag: "w" });
      return { png, outputPath };
    });
  }

  // 🔵 Intent: Move the PC1 pointer in its native video coordinate system without clicking.
  async moveMouse(x: number, y: number): Promise<void> {
    return this.run(page => this.dependencies.input.moveMouse(page, x, y));
  }

  // 🔵 Intent: Perform one requested button click through the shared JetKVM UI session.
  async click(x: number, y: number, button: MouseButton = "left"): Promise<void> {
    return this.run(page => this.dependencies.input.click(page, x, y, button));
  }

  // 🔵 Intent: Perform exactly two left clicks through JetKVM's pointer event route.
  async doubleClick(x: number, y: number): Promise<void> {
    return this.run(page => this.dependencies.input.doubleClick(page, x, y));
  }

  // 🔵 Intent: Send scroll deltas through JetKVM's existing wheel handler.
  async scroll(dx: number, dy: number): Promise<void> {
    return this.run(page => this.dependencies.input.scroll(page, dx, dy));
  }

  // 🔵 Intent: Press and release one supported key through the official UI keyboard handler.
  async pressKey(key: string): Promise<void> {
    return this.run(page => this.dependencies.input.pressKey(page, key));
  }

  // 🔵 Intent: Send a macOS-compatible modifier combination while preventing stuck modifiers.
  async hotkey(keys: string[]): Promise<void> {
    return this.run(page => this.dependencies.input.hotkey(page, keys));
  }

  // 🔵 Intent: Type printable ASCII through the official UI keyboard event route.
  async typeText(text: string): Promise<void> {
    return this.run(page => this.dependencies.input.typeText(page, text));
  }

  // 🔵 Intent: Keep lock assessment and the single permitted authentication attempt atomic in the session queue.
  async unlockPc(): Promise<UnlockResult> {
    return this.run(page => this.unlockService.unlock(page));
  }

  // 🔵 Intent: Refuse all input unless the tri-state classifier positively identifies the lock screen.
  async ensureUnlocked(): Promise<UnlockResult> {
    return this.run(page => this.unlockService.ensureUnlocked(page));
  }

  private async connect(reload: boolean): Promise<void> {
    const page = this.requirePage();
    if (reload) {
      await page.reload({ waitUntil: "domcontentloaded", timeout: this.timeoutMs });
    } else {
      await page.goto(this.config.jetKvmUrl, {
        waitUntil: "domcontentloaded",
        timeout: this.timeoutMs,
      });
    }

    const passwordInput = page.locator('input[name="password"]');
    // JetKVM公式対応: login-local UIが描画するpassword formか、認証済みKVM videoのどちらかを待つ。
    await page.waitForFunction(
      () =>
        document.querySelector('input[name="password"]') !== null ||
        document.querySelector("video") !== null,
      undefined,
      { timeout: this.timeoutMs },
    );
    if (await passwordInput.isVisible().catch(() => false)) {
      // SECURITY: fill対象をJetKVM公式login-local formに限定し、値はログや例外へ含めない。
      await passwordInput.fill(this.config.password);
      await page.locator('form button[type="submit"]').click();
      await page.waitForURL(url => !url.pathname.includes("login-local"), {
        timeout: this.timeoutMs,
      });
    }

    try {
      const dimensions = await this.dependencies.waitForVideoReady(page, this.timeoutMs);
      await this.logVideoState(dimensions);
    } catch (error) {
      await this.saveFailureDebug();
      throw new Error(concurrentSessionMessage, { cause: error });
    }
  }

  private async run<T>(operation: (page: Page) => Promise<T>): Promise<T> {
    // FLOW: 先行Tool完了 → video健全性確認 → 必要なら再接続1回 → Tool実行。
    // WHY: 同じHID DataChannelへ並行送信するとbutton/key順序が壊れ得るため、常に直列化する。
    const scheduled = this.operationQueue.then(async () => {
      const page = this.requirePage();
      if (!(await this.dependencies.isVideoReady(page))) {
        try {
          await this.connect(true);
        } catch (error) {
          throw new Error(`JetKVM WebRTC reconnect failed: ${concurrentSessionMessage}`, {
            cause: error,
          });
        }
      }
      return operation(page);
    });
    this.operationQueue = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("JetKVM session is not started");
    return this.page;
  }

  private async saveFailureDebug(): Promise<void> {
    const page = this.requirePage();
    const directory = path.resolve(this.config.screenshotDirectory);
    await this.dependencies.saveDebug(page, directory).catch(error => {
      console.error(`[JetKVM debug] Failed to save diagnostics: ${String(error)}`);
    });
    await this.logVideoState().catch(() => undefined);
  }

  private async logVideoState(dimensions?: VideoDimensions): Promise<void> {
    const page = this.requirePage();
    const state = await page.evaluate(() => {
      const video = document.querySelector("video") as HTMLVideoElement | null;
      return {
        url: window.location.href,
        title: document.title,
        videoCount: document.querySelectorAll("video").length,
        readyState: video?.readyState ?? null,
        videoWidth: video?.videoWidth ?? 0,
        videoHeight: video?.videoHeight ?? 0,
      };
    });
    console.error(`[JetKVM session] ${JSON.stringify({ ...state, dimensions })}`);
  }
}
