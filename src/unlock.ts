import { createRequire } from "node:module";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Page } from "playwright";
import { PNG } from "pngjs";
import { createWorker, OEM, PSM } from "tesseract.js";

const require = createRequire(import.meta.url);

export type PcScreenState = "locked" | "unlocked" | "unknown";
export type UnlockStatus = "unlocked" | "already_unlocked" | "not_lock_screen" | "state_unknown" | "unlock_failed";

export interface UnlockResult {
  status: UnlockStatus;
  beforeScreenshot: string;
  afterScreenshot?: string;
}

export interface ScreenTextObservation {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MacOsOcrEvidence {
  clock: string;
  date: string;
  passwordPrompt: string;
  menuBar: string;
}

export interface UnlockDependencies {
  capture(page: Page): Promise<Buffer>;
  save(filename: string, png: Buffer): Promise<string>;
  classify(imagePath: string): Promise<PcScreenState>;
  typeSecretText(page: Page, secret: string): Promise<void>;
  pressKey(page: Page, key: string): Promise<void>;
  wait(ms: number): Promise<void>;
}

function upperCenter(item: ScreenTextObservation): boolean {
  const center = item.x + item.width / 2;
  return center > 0.3 && center < 0.7 && item.y < 0.38;
}

// SECURITY: macOSロック画面に固有の複数要素と配置を要求し、証拠不足の画像は必ずunknownにする。
export function classifyMacOsText(items: ScreenTextObservation[]): PcScreenState {
  const clock = items.some(item => /^\s*\d{1,2}:\d{2}\s*$/.test(item.text) && upperCenter(item));
  const date = items.some(item =>
    upperCenter(item) && (/\d{1,2}月\d{1,2}日/.test(item.text) || /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?\b/i.test(item.text)),
  );
  const passwordPrompt = items.some(item => {
    const center = item.x + item.width / 2;
    return center > 0.3 && center < 0.7 && item.y > 0.65 && /(?:enter password|touch id.*password|password required)/i.test(item.text);
  });
  if (clock && date && passwordPrompt) return "locked";

  if (!clock && !passwordPrompt) {
    const menuWords = new Set<string>();
    const expected = /^(?:Finder|Slack|Chrome|Safari|File|Edit|View|Go|History|Window|Help)$/i;
    for (const item of items.filter(item => item.y < 0.08)) {
      for (const word of item.text.split(/\s+/)) if (expected.test(word)) menuWords.add(word.toLowerCase());
    }
    if (menuWords.size >= 3) return "unlocked";
  }
  return "unknown";
}

// SECURITY: 領域別OCRは複数の証拠を組み合わせ、単独の部分一致だけではlockedと判定しない。
export function classifyMacOsEvidence(evidence: MacOsOcrEvidence): PcScreenState {
  // SECURITY: パスワード欄らしき単独文字列ではlock扱いせず、時計・日付・promptの積集合を要求する。
  const clock = /\b\d{1,2}:\d{2}\b/.test(evidence.clock);
  const date = /月[^\n]{0,20}日/.test(evidence.date) || /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?\b/i.test(evidence.date);
  const prompt = /(?:touch|ouch|enter)/i.test(evidence.passwordPrompt)
    && /(?:password|p[aservowd]{4,})/i.test(evidence.passwordPrompt);
  if (clock && date && prompt) return "locked";

  if (!prompt) {
    const words = evidence.menuBar.split(/\s+/).filter(word =>
      /^(?:Finder|Slack|Chrome|Safari|File|Edit|View|Go|History|Window|Help)$/i.test(word),
    );
    if (new Set(words.map(word => word.toLowerCase())).size >= 3) return "unlocked";
  }
  return "unknown";
}

interface LanguagePackage { code: string; langPath: string; }

// WHY: macOS renders the password hint as small white text over a translucent
// wallpaper-backed control. Raw OCR is unreliable because foreground and
// background have similar luminance. Adaptive thresholding preserves locally
// bright glyph strokes while discarding the slowly changing wallpaper.
// SECURITY: The transform is deterministic and local; it neither persists the
// credential nor sends the frame to an external image service.
export function createPasswordPromptOcrImage(pngBuffer: Buffer): Buffer {
  const source = PNG.sync.read(pngBuffer);
  const left = Math.round(source.width * 0.40);
  const top = Math.round(source.height * 0.88);
  const cropWidth = Math.round(source.width * 0.20);
  const cropHeight = Math.round(source.height * 0.07);
  const scale = 4;
  const output = new PNG({ width: cropWidth * scale, height: cropHeight * scale });

  const luminance = (x: number, y: number): number => {
    const safeX = Math.max(0, Math.min(source.width - 1, x));
    const safeY = Math.max(0, Math.min(source.height - 1, y));
    const offset = (safeY * source.width + safeX) * 4;
    return source.data[offset] * 0.299 + source.data[offset + 1] * 0.587 + source.data[offset + 2] * 0.114;
  };

  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      let localTotal = 0;
      let localSamples = 0;
      for (let dy = -6; dy <= 6; dy += 2) {
        for (let dx = -6; dx <= 6; dx += 2) {
          localTotal += luminance(left + x + dx, top + y + dy);
          localSamples += 1;
        }
      }
      const foreground = luminance(left + x, top + y) > localTotal / localSamples + 16;
      const value = foreground ? 0 : 255;
      for (let scaleY = 0; scaleY < scale; scaleY += 1) {
        for (let scaleX = 0; scaleX < scale; scaleX += 1) {
          const outputX = x * scale + scaleX;
          const outputY = y * scale + scaleY;
          const offset = (outputY * output.width + outputX) * 4;
          output.data[offset] = value;
          output.data[offset + 1] = value;
          output.data[offset + 2] = value;
          output.data[offset + 3] = 255;
        }
      }
    }
  }
  return PNG.sync.write(output);
}

// SECURITY: 同梱したWASMと言語データをPC2上で実行し、PC1画像を外部OCRサービスへ送らない。
export async function classifyMacOsScreen(imagePath: string): Promise<PcScreenState> {
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  try {
    const packages = [
      require("@tesseract.js-data/eng") as LanguagePackage,
      require("@tesseract.js-data/jpn") as LanguagePackage,
    ];
    const dataDirectory = path.join(path.dirname(imagePath), ".ocr-data");
    // SECURITY: OCR modelも許可済みscreenshots配下へ置き、ネットワーク取得や外部OCR APIを使わない。
    await mkdir(dataDirectory, { recursive: true });
    await Promise.all(packages.map(item => copyFile(
      path.join(item.langPath, `${item.code}.traineddata.gz`),
      path.join(dataDirectory, `${item.code}.traineddata.gz`),
    )));
    worker = await createWorker(packages.map(item => item.code), OEM.LSTM_ONLY, {
      langPath: dataDirectory,
      gzip: true,
      cacheMethod: "none",
      logger: () => undefined,
    });
    const png = await readFile(imagePath);
    if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") return "unknown";
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const recognize = async (left: number, top: number, regionWidth: number, regionHeight: number, psm: PSM) => {
      await worker!.setParameters({ tessedit_pageseg_mode: psm, user_defined_dpi: "300" });
      const result = await worker!.recognize(imagePath, {
        rectangle: {
          left: Math.round(left * width),
          top: Math.round(top * height),
          width: Math.round(regionWidth * width),
          height: Math.round(regionHeight * height),
        },
      });
      return result.data.text;
    };
    // Tesseract worker parameters are mutable, so crop jobs must remain sequential.
    // FLOW: clock → date → password prompt → menu barを別領域で読み、相互に独立した証拠として集約する。
    const clock = await recognize(0.30, 0.04, 0.40, 0.30, PSM.SPARSE_TEXT);
    const date = await recognize(0.36, 0.03, 0.28, 0.11, PSM.SINGLE_LINE);
    let passwordPrompt = await recognize(0.34, 0.82, 0.32, 0.17, PSM.SPARSE_TEXT);
    if (!/(?:enter|touch).*(?:password|p[aservowd]{4,})/i.test(passwordPrompt)) {
      // FLOW: raw prompt OCR → local adaptive high-contrast fallback → evidence intersection.
      // The fallback is used only as one of three required lock landmarks.
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "300" });
      passwordPrompt = (await worker.recognize(createPasswordPromptOcrImage(png))).data.text;
    }
    const menuBar = await recognize(0.00, 0.00, 0.55, 0.09, PSM.SPARSE_TEXT);
    return classifyMacOsEvidence({ clock, date, passwordPrompt, menuBar });
  } catch {
    return "unknown";
  } finally {
    await worker?.terminate().catch(() => undefined);
  }
}

export class PcUnlockService {
  constructor(
    private readonly pcPassword: string | undefined,
    private readonly dependencies: UnlockDependencies,
  ) {}

  async unlock(page: Page): Promise<UnlockResult> {
    if (!this.pcPassword) throw new Error("JETKVM_PC_PASSWORD is required for PC unlock");
    const assessment = await this.assess(page, "unlock-before.png");
    if (assessment.state === "unlocked") return { status: "not_lock_screen", beforeScreenshot: assessment.path };
    if (assessment.state === "unknown") return { status: "state_unknown", beforeScreenshot: assessment.path };
    return this.attemptOnce(page, assessment.path);
  }

  async ensureUnlocked(page: Page): Promise<UnlockResult> {
    // SECURITY: unlocked/unknownではHID層へ到達しない。lockedだけがattemptOnceへ進める。
    const assessment = await this.assess(page, "ensure-unlocked-before.png");
    if (assessment.state === "unlocked") return { status: "already_unlocked", beforeScreenshot: assessment.path };
    if (assessment.state === "unknown") return { status: "state_unknown", beforeScreenshot: assessment.path };
    if (!this.pcPassword) throw new Error("JETKVM_PC_PASSWORD is required for PC unlock");
    return this.attemptOnce(page, assessment.path);
  }

  private async assess(page: Page, filename: string): Promise<{ state: PcScreenState; path: string }> {
    // FLOW: 受信映像frame取得 → screenshots配下へ保存 → PC2上でOCR。判定前のPC入力は一切ない。
    const png = await this.dependencies.capture(page);
    const imagePath = await this.dependencies.save(filename, png);
    return { state: await this.dependencies.classify(imagePath), path: imagePath };
  }

  // SECURITY: 1回のservice呼び出しで送信できるパスワードとEnterは各1回までとし、自動再試行しない。
  private async attemptOnce(page: Page, beforeScreenshot: string): Promise<UnlockResult> {
    const secret = this.pcPassword;
    if (!secret || !/^[\x20-\x7e]+$/.test(secret)) {
      throw new Error("PC unlock credential must be non-empty printable ASCII");
    }
    try {
      // SECURITY: secret入力はログなし経路を使い、Enterはその直後に正確に1回だけ送信する。
      await this.dependencies.typeSecretText(page, secret);
      await this.dependencies.pressKey(page, "Enter");
    } catch {
      throw new Error("PC unlock HID operation failed");
    }
    await this.dependencies.wait(1_500);
    const after = await this.assess(page, "unlock-after.png");
    return {
      status: after.state === "unlocked" ? "unlocked" : "unlock_failed",
      beforeScreenshot,
      afterScreenshot: after.path,
    };
  }
}
