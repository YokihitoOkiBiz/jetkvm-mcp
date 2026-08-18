import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

import { captureVideoFrame, resolveOutputPath, savePageDebug } from "./capture.js";
import type { AppConfig } from "./config.js";
import { BrowserInputDriver, type InputDriver, type MouseButton } from "./input.js";
import { classifyMacOsScreen, PcUnlockService, type PcScreenState, type UnlockResult } from "./unlock.js";
import { analyzeScreenImage, type ScreenVision } from "./vision.js";
import { planScreenAction, type ActionPlan, type ActionPlanRequest, type ActionRisk, type VerifiedActionRequest, type VerifiedActionResult } from "./planner.js";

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
  analyzeScreen: (imagePath: string) => Promise<ScreenVision>;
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
  analyzeScreen: analyzeScreenImage,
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

  // FLOW: browser/context/pageを各1つ生成し、サーバー終了まで共有するJetKVM WebRTCセッションを確立する。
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

  // FLOW: MCP Server終了時に共有page/context/browserを各1回だけcloseする。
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

  // FLOW: 共有WebRTC sessionのvideoWidth/videoHeightを使い、受信frameと同じpixel寸法で取得する。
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

  // FLOW: Capture one WebRTC frame, save it inside screenshots/, then perform local OCR and UI structuring.
  // SECURITY: This is read-only and does not invoke any InputDriver method.
  async analyzeScreen(filename = "vision-current.png"): Promise<{ vision: ScreenVision; outputPath: string }> {
    return this.run(async page => {
      const outputPath = resolveOutputPath(this.config.screenshotDirectory, filename);
      const png = await this.dependencies.captureFrame(page, this.timeoutMs);
      await this.dependencies.makeDirectory(path.dirname(outputPath), { recursive: true });
      await this.dependencies.writeFile(outputPath, png, { flag: "w" });
      return { vision: await this.dependencies.analyzeScreen(outputPath), outputPath };
    });
  }

  // FLOW: Capture → local vision → fail-closed plan. No InputDriver method is reachable from this path.
  async planAction(request: ActionPlanRequest, filename = "vision-plan.png"): Promise<{ plan: ActionPlan; vision: ScreenVision; outputPath: string }> {
    return this.run(async page => {
      const outputPath = resolveOutputPath(this.config.screenshotDirectory, filename);
      const png = await this.dependencies.captureFrame(page, this.timeoutMs);
      await this.dependencies.makeDirectory(path.dirname(outputPath), { recursive: true });
      await this.dependencies.writeFile(outputPath, png, { flag: "w" });
      const vision = await this.dependencies.analyzeScreen(outputPath);
      return { plan: planScreenAction(vision, request), vision, outputPath };
    });
  }

  // FLOW: before frame → local vision → fail-closed plan → one serialized
  // input action → after frame → local vision/diff verification.
  // SECURITY: A caller must explicitly approve at least the computed risk
  // level. A sent input is never reported as successful without an observed
  // frame change; ambiguous results remain executed_unverified.
  async executeAction(request: VerifiedActionRequest, filenamePrefix = "verified-action"): Promise<VerifiedActionResult> {
    return this.run(async page => {
      const capture = async (suffix: string) => {
        const outputPath = resolveOutputPath(this.config.screenshotDirectory, `${filenamePrefix}-${suffix}.png`);
        const png = await this.dependencies.captureFrame(page, this.timeoutMs);
        await this.dependencies.makeDirectory(path.dirname(outputPath), { recursive: true });
        await this.dependencies.writeFile(outputPath, png, { flag: "w" });
        return { png, outputPath, vision: await this.dependencies.analyzeScreen(outputPath) };
      };
      const before = await capture("before");
      const plan = planScreenAction(before.vision, request);
      const riskRank: Record<ActionRisk, number> = { low: 0, medium: 1, high: 2 };
      if (plan.status === "refused" || riskRank[request.approvedRisk] < riskRank[plan.riskLevel]) {
        return {
          status: "refused", plan, beforePath: before.outputPath, screenChanged: false,
          beforeVision: before.vision,
          reason: plan.status === "refused" ? plan.reason : `approvedRisk ${request.approvedRisk} is below required ${plan.riskLevel}`,
        };
      }

      const coordinates = plan.coordinates;
      switch (request.intendedAction) {
        case "move_mouse":
          if (!coordinates) throw new Error("Planned mouse action has no coordinates");
          await this.dependencies.input.moveMouse(page, coordinates.x, coordinates.y);
          break;
        case "click":
          if (!coordinates) throw new Error("Planned click has no coordinates");
          await this.dependencies.input.click(page, coordinates.x, coordinates.y, request.button ?? "left");
          break;
        case "scroll":
          if (request.dx === undefined || request.dy === undefined) throw new Error("scroll requires dx and dy");
          await this.dependencies.input.scroll(page, request.dx, request.dy);
          break;
        case "press_key":
          if (!request.key) throw new Error("press_key requires key");
          await this.dependencies.input.pressKey(page, request.key);
          break;
        case "hotkey":
          if (!request.keys?.length) throw new Error("hotkey requires keys");
          await this.dependencies.input.hotkey(page, request.keys);
          break;
        case "type_text":
          if (!coordinates || !request.focusTarget) throw new Error("type_text requires a matched focus target and focusTarget=true");
          await this.dependencies.input.click(page, coordinates.x, coordinates.y, "left");
          await this.dependencies.input.typeText(page, request.text ?? "");
          break;
      }
      await this.dependencies.wait(750);
      const after = await capture("after");
      const screenChanged = !before.png.equals(after.png);
      return {
        status: screenChanged ? "executed_verified" : "executed_unverified",
        plan,
        beforePath: before.outputPath,
        afterPath: after.outputPath,
        screenChanged,
        beforeVision: before.vision,
        afterVision: after.vision,
        reason: screenChanged ? "A post-action frame change was observed" : "Input was sent but no post-action frame change was observed",
      };
    });
  }

  // FLOW: PC1映像のpixel座標を受け取り、buttonを押さずに絶対座標へpointerを移動する。
  async moveMouse(x: number, y: number): Promise<void> {
    return this.run(page => this.dependencies.input.moveMouse(page, x, y));
  }

  // FLOW: 共有JetKVM UI sessionから、指定buttonのdown/upを1組送る。
  async click(x: number, y: number, button: MouseButton = "left"): Promise<void> {
    return this.run(page => this.dependencies.input.click(page, x, y, button));
  }

  // FLOW: JetKVMのpointer経路からleft buttonのdown/upを正確に2組送る。
  async doubleClick(x: number, y: number): Promise<void> {
    return this.run(page => this.dependencies.input.doubleClick(page, x, y));
  }

  // FLOW: dx/dyをJetKVM公式UIのwheel handlerへ渡し、PC1へscroll RPCを送る。
  async scroll(dx: number, dy: number): Promise<void> {
    return this.run(page => this.dependencies.input.scroll(page, dx, dy));
  }

  // FLOW: 対応するキー1つについてdown/upを公式UIのkeyboard経路へ送る。
  async pressKey(key: string): Promise<void> {
    return this.run(page => this.dependencies.input.pressKey(page, key));
  }

  // FLOW: modifierを含むキーを指定順に押し、逆順に離してキーの取り残しを防ぐ。
  async hotkey(keys: string[]): Promise<void> {
    return this.run(page => this.dependencies.input.hotkey(page, keys));
  }

  // FLOW: printable ASCIIをUS配列のキーイベント列へ変換し、公式UIのkeyboard経路へ送る。
  async typeText(text: string): Promise<void> {
    return this.run(page => this.dependencies.input.typeText(page, text));
  }

  // SECURITY: ロック判定から最大1回の認証試行までを実行キュー内で連続処理し、途中への別Tool割込みを防ぐ。
  async unlockPc(): Promise<UnlockResult> {
    return this.run(page => this.unlockService.unlock(page));
  }

  // SECURITY: 三値判定がlockedを明示した場合だけ入力し、unlocked/unknownでは入力を行わない。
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
    // JetKVM公式実装との対応: login-local UIのpassword formか、認証後のKVM videoのどちらかが現れるまで待つ。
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
