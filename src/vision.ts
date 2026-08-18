import { createRequire } from "node:module";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { createWorker, OEM, PSM } from "tesseract.js";

const require = createRequire(import.meta.url);

export interface VisionWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface VisionRegion {
  name: "menu_bar" | "left_sidebar" | "main_content" | "right_panel" | "bottom_area";
  bounds: { x: number; y: number; width: number; height: number };
  visibleText: string;
  confidence: number;
}

export interface ClickableCandidate {
  label: string;
  estimatedCoordinates: { x: number; y: number };
  bounds: { x: number; y: number; width: number; height: number };
  confidence: number;
}

export interface ScreenVision {
  activeApplication: { name: string | null; confidence: number };
  visibleText: string;
  majorUiRegions: VisionRegion[];
  clickableCandidates: ClickableCandidate[];
  dimensions: { width: number; height: number };
  confidence: number;
}

interface LanguagePackage { code: string; langPath: string; }

const applicationNames = [
  "Finder", "Slack", "Chrome", "Google Chrome", "Safari", "Figma", "Code", "Visual Studio Code",
];

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function regionDefinitions(width: number, height: number): Array<Omit<VisionRegion, "visibleText" | "confidence">> {
  return [
    { name: "menu_bar", bounds: { x: 0, y: 0, width, height: Math.round(height * 0.08) } },
    { name: "left_sidebar", bounds: { x: 0, y: Math.round(height * 0.08), width: Math.round(width * 0.25), height: Math.round(height * 0.82) } },
    { name: "main_content", bounds: { x: Math.round(width * 0.25), y: Math.round(height * 0.08), width: Math.round(width * 0.55), height: Math.round(height * 0.82) } },
    { name: "right_panel", bounds: { x: Math.round(width * 0.80), y: Math.round(height * 0.08), width: Math.round(width * 0.20), height: Math.round(height * 0.82) } },
    { name: "bottom_area", bounds: { x: 0, y: Math.round(height * 0.90), width, height: Math.round(height * 0.10) } },
  ];
}

function center(word: VisionWord): { x: number; y: number } {
  return { x: (word.bbox.x0 + word.bbox.x1) / 2, y: (word.bbox.y0 + word.bbox.y1) / 2 };
}

function isInside(word: VisionWord, bounds: VisionRegion["bounds"]): boolean {
  const point = center(word);
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
}

// FLOW: OCR word boxes → application inference → coarse UI regions → conservative click candidates.
// SECURITY: This function proposes coordinates only; it never sends HID input or claims an action succeeded.
export function structureScreenVision(words: VisionWord[], width: number, height: number): ScreenVision {
  const usable = words
    .map(word => ({ ...word, text: normalizeText(word.text) }))
    .filter(word => word.text && word.confidence >= 25)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const menuWords = usable.filter(word => center(word).y < height * 0.08);
  const menuText = menuWords.map(word => word.text).join(" ");
  const activeName = applicationNames.find(name => new RegExp(`\\b${name.replace(/ /g, "\\s+")}\\b`, "i").test(menuText)) ?? null;
  const activeConfidence = activeName ? Math.min(1, Math.max(...menuWords.filter(word => menuText.toLowerCase().includes(activeName.toLowerCase())).map(word => word.confidence / 100), 0.65)) : 0;
  const allText = normalizeText(usable.map(word => word.text).join(" "));
  const lockEvidence = /(?:enter password|touch id|password required|パスワード)/i.test(allText)
    && /\b\d{1,2}:\d{2}\b/.test(allText);
  const uiEvidence = menuWords.length >= 2 || activeName !== null || lockEvidence;

  // SECURITY: Natural images can produce high-confidence single-glyph OCR hallucinations.
  // Without independent UI evidence, return no actionable text or coordinates.
  if (!uiEvidence) {
    return {
      activeApplication: { name: null, confidence: 0 },
      visibleText: "",
      majorUiRegions: regionDefinitions(width, height).map(region => ({ ...region, visibleText: "", confidence: 0 })),
      clickableCandidates: [],
      dimensions: { width, height },
      confidence: 0,
    };
  }

  const regions = regionDefinitions(width, height).map(region => {
    const members = usable.filter(word => isInside(word, region.bounds));
    return {
      ...region,
      visibleText: normalizeText(members.map(word => word.text).join(" ")).slice(0, 3000),
      confidence: members.length ? Math.min(1, members.reduce((sum, word) => sum + word.confidence, 0) / members.length / 100) : 0,
    };
  });

  const clickableCandidates = usable
    .filter(word => {
      const boxWidth = word.bbox.x1 - word.bbox.x0;
      const boxHeight = word.bbox.y1 - word.bbox.y0;
      // SECURITY: Reject isolated glyphs and low-confidence wallpaper OCR.
      // A coordinate candidate must resemble a real multi-character UI label.
      const semanticLabel = /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(word.text);
      return word.confidence >= 65 && semanticLabel && word.text.length <= 80
        && boxWidth >= 8 && boxHeight >= 8 && boxHeight <= height * 0.12;
    })
    .map(word => ({
      label: word.text,
      estimatedCoordinates: { x: Math.round(center(word).x), y: Math.round(center(word).y) },
      bounds: {
        x: word.bbox.x0,
        y: word.bbox.y0,
        width: word.bbox.x1 - word.bbox.x0,
        height: word.bbox.y1 - word.bbox.y0,
      },
      confidence: Math.min(0.95, word.confidence / 100),
    }))
    .slice(0, 100);

  const averageConfidence = usable.length
    ? usable.reduce((sum, word) => sum + word.confidence, 0) / usable.length / 100
    : 0;
  return {
    activeApplication: { name: activeName, confidence: activeConfidence },
    visibleText: allText.slice(0, 12000),
    majorUiRegions: regions,
    clickableCandidates,
    dimensions: { width, height },
    confidence: Math.min(1, averageConfidence),
  };
}

// SECURITY: OCR runs on PC2 with packaged language data; no frame is sent to a cloud vision service.
export async function analyzeScreenImage(imagePath: string): Promise<ScreenVision> {
  const packages = [
    require("@tesseract.js-data/eng") as LanguagePackage,
    require("@tesseract.js-data/jpn") as LanguagePackage,
  ];
  const dataDirectory = path.join(path.dirname(imagePath), ".ocr-data");
  await mkdir(dataDirectory, { recursive: true });
  await Promise.all(packages.map(item => copyFile(
    path.join(item.langPath, `${item.code}.traineddata.gz`),
    path.join(dataDirectory, `${item.code}.traineddata.gz`),
  )));
  const worker = await createWorker(packages.map(item => item.code), OEM.LSTM_ONLY, {
    langPath: dataDirectory,
    gzip: true,
    cacheMethod: "none",
    logger: () => undefined,
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "300" });
    const dimensions = await import("node:fs/promises").then(async ({ readFile }) => {
      const png = await readFile(imagePath);
      if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") throw new Error("Vision input must be a PNG image");
      return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    });
    const extractWords = (blocks: NonNullable<Awaited<ReturnType<typeof worker.recognize>>["data"]["blocks"]>): VisionWord[] =>
      blocks.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.flatMap(line => line.words)))
        .map(word => ({ text: word.text, confidence: word.confidence, bbox: word.bbox }));
    const result = await worker.recognize(imagePath, {}, { text: true, blocks: true });
    const words = extractWords(result.data.blocks ?? []);

    // WHY: Full-frame sparse OCR often misses the small macOS application name.
    // UPSTREAM: This reads the native macOS menu bar rendered in the official
    // JetKVM WebRTC frame; it does not query or modify PC1 state out-of-band.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, user_defined_dpi: "300" });
    const menuResult = await worker.recognize(imagePath, {
      rectangle: { left: 0, top: 0, width: Math.round(dimensions.width * 0.40), height: Math.round(dimensions.height * 0.05) },
    }, { blocks: true });
    words.push(...extractWords(menuResult.data.blocks ?? []));
    return structureScreenVision(words, dimensions.width, dimensions.height);
  } finally {
    await worker.terminate();
  }
}
