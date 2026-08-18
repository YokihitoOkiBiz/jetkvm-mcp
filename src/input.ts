import type { Page } from "playwright";
import { hidUsageForCode, normalizeKey, textToKeyboardEvents, type TextKeyboardEvent } from "./keyboard.js";

export { hidUsageForCode, normalizeKey, textToKeyboardEvents } from "./keyboard.js";
export type { TextKeyboardEvent } from "./keyboard.js";

export type MouseButton = "left" | "right" | "middle";

export interface InputDriver {
  moveMouse(page: Page, x: number, y: number): Promise<void>;
  click(page: Page, x: number, y: number, button: MouseButton): Promise<void>;
  doubleClick(page: Page, x: number, y: number): Promise<void>;
  scroll(page: Page, dx: number, dy: number): Promise<void>;
  pressKey(page: Page, key: string): Promise<void>;
  hotkey(page: Page, keys: string[]): Promise<void>;
  typeText(page: Page, text: string): Promise<void>;
  typeSecretText(page: Page, text: string): Promise<void>;
}

type BrowserAction =
  | { kind: "move"; x: number; y: number }
  | { kind: "click"; x: number; y: number; button: MouseButton; count: number }
  | { kind: "scroll"; dx: number; dy: number }
  | { kind: "keypress"; code: string; hidUsage: number }
  | { kind: "hotkey-hid"; keys: Array<{ code: string; hidUsage: number }> }
  | { kind: "keyboard"; keys: string[] }
  | { kind: "text"; events: TextKeyboardEvent[] }
  | { kind: "text-hid"; events: Array<{ code: string; hidUsage: number; shift: boolean }> };

interface MoveDiagnostics {
  route: "official-e2e-hid-hook" | "official-video-event-fallback";
  video: { x: number; y: number; width: number; height: number };
  hid: { x: number; y: number };
  hidReady: boolean;
  rpcDataChannelState: string | null;
  webRtcConnected: boolean;
}

interface KeyDiagnostics {
  route: "official-e2e-keypress-hook" | "official-document-keyboard-fallback";
  code: string;
  hidUsage: number;
  downSent: boolean;
  upSent: boolean;
  hidReady: boolean;
  rpcDataChannelState: string | null;
  webRtcConnected: boolean;
}

interface TextDiagnostics {
  route: "official-e2e-keypress-hook" | "official-document-keyboard-fallback";
  characterCount: number;
  keyDownCount: number;
  keyUpCount: number;
  shiftDownCount: number;
  shiftUpCount: number;
  hidReady: boolean;
  rpcDataChannelState: string | null;
  webRtcConnected: boolean;
}

interface ScrollDiagnostics {
  route: "official-video-wheel-rpc";
  input: { dx: number; dy: number };
  normalizedWheel: { x: number; y: number };
  eventSent: boolean;
  hidReady: boolean;
  rpcDataChannelState: string | null;
  webRtcConnected: boolean;
}

interface HotkeyDiagnostics {
  route: "official-e2e-keypress-hook" | "official-document-keyboard-fallback";
  sequence: Array<{ code: string; hidUsage: number; action: "down" | "up" }>;
  hidReady: boolean;
  rpcDataChannelState: string | null;
  webRtcConnected: boolean;
}

async function dispatch(page: Page, action: BrowserAction): Promise<MoveDiagnostics | KeyDiagnostics | TextDiagnostics | ScrollDiagnostics | HotkeyDiagnostics | undefined> {
  // JetKVM公式対応: __kvmTestHooksは公式UI自身のuseHidRpc/useMouseへ接続された本番E2E入口。
  // WHY: page.mouse/page.keyboardではPC2上のChromiumしか操作できないため、公式HID経路を再利用する。
  return page.evaluate(async currentAction => {
    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const dispatchKey = (type: "keydown" | "keyup", code: string, flags = {}) => {
      document.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, ...flags }));
    };
    const keyFlags = (codes: string[]) => ({
      metaKey: codes.some(code => code.startsWith("Meta")),
      ctrlKey: codes.some(code => code.startsWith("Control")),
      altKey: codes.some(code => code.startsWith("Alt")),
      shiftKey: codes.some(code => code.startsWith("Shift")),
    });
    const videoPoint = (x: number, y: number) => {
      const video = document.querySelector("video");
      if (!(video instanceof HTMLVideoElement) || video.videoWidth <= 0 || video.videoHeight <= 0) {
        throw new Error("JetKVM video is not ready");
      }
      if (x < 0 || y < 0 || x >= video.videoWidth || y >= video.videoHeight) {
        throw new Error(`Coordinates must be inside ${video.videoWidth}x${video.videoHeight}`);
      }
      const rect = video.getBoundingClientRect();
      const elementAspect = rect.width / rect.height;
      const streamAspect = video.videoWidth / video.videoHeight;
      let width = rect.width;
      let height = rect.height;
      let offsetX = 0;
      let offsetY = 0;
      if (elementAspect > streamAspect) {
        width = rect.height * streamAspect;
        offsetX = (rect.width - width) / 2;
      } else if (elementAspect < streamAspect) {
        height = rect.width / streamAspect;
        offsetY = (rect.height - height) / 2;
      }
      return {
        video,
        clientX: rect.left + offsetX + (x / Math.max(1, video.videoWidth - 1)) * width,
        clientY: rect.top + offsetY + (y / Math.max(1, video.videoHeight - 1)) * height,
      };
    };

    if (currentAction.kind === "move" || currentAction.kind === "click") {
      const point = videoPoint(currentAction.x, currentAction.y);
      const hooks = (
        window as typeof window & {
          __kvmTestHooks?: {
            sendAbsMouseMove?: (x: number, y: number, buttons: number) => void;
            isHidRpcReady?: () => boolean;
            isWebRTCConnected?: () => boolean;
            _getRpcDataChannel?: () => RTCDataChannel | null;
          };
        }
      ).__kvmTestHooks;
      const x = Math.round((currentAction.x / Math.max(1, point.video.videoWidth - 1)) * 32767);
      const y = Math.round((currentAction.y / Math.max(1, point.video.videoHeight - 1)) * 32767);
      // JetKVM公式対応: PC1映像pixel座標をabsolute USB HIDの0..32767へ変換する。
      const diagnostics = (route: MoveDiagnostics["route"]): MoveDiagnostics => ({
        route,
        video: {
          x: currentAction.x,
          y: currentAction.y,
          width: point.video.videoWidth,
          height: point.video.videoHeight,
        },
        hid: { x, y },
        hidReady: hooks?.isHidRpcReady?.() ?? false,
        rpcDataChannelState: hooks?._getRpcDataChannel?.()?.readyState ?? null,
        webRtcConnected: hooks?.isWebRTCConnected?.() ?? false,
      });
      if (hooks?.sendAbsMouseMove) {
        hooks.sendAbsMouseMove(x, y, 0);
        if (currentAction.kind === "move") return diagnostics("official-e2e-hid-hook");
        const buttonMasks = { left: 1, right: 2, middle: 4 };
        for (let index = 0; index < currentAction.count; index++) {
          hooks.sendAbsMouseMove(x, y, buttonMasks[currentAction.button]);
          await delay(40);
          hooks.sendAbsMouseMove(x, y, 0);
          await delay(60);
        }
        return diagnostics("official-e2e-hid-hook");
      }
      point.video.dispatchEvent(
        new MouseEvent("mousemove", {
          clientX: point.clientX,
          clientY: point.clientY,
          buttons: 0,
          bubbles: true,
        }),
      );
      if (currentAction.kind === "move") return diagnostics("official-video-event-fallback");
      const buttonNumbers = { left: 0, middle: 1, right: 2 };
      const buttonMasks = { left: 1, right: 2, middle: 4 };
      for (let index = 0; index < currentAction.count; index++) {
        point.video.dispatchEvent(
          new PointerEvent("pointerdown", {
            clientX: point.clientX,
            clientY: point.clientY,
            button: buttonNumbers[currentAction.button],
            buttons: buttonMasks[currentAction.button],
            detail: index + 1,
            bubbles: true,
          }),
        );
        await delay(40);
        point.video.dispatchEvent(
          new PointerEvent("pointerup", {
            clientX: point.clientX,
            clientY: point.clientY,
            button: buttonNumbers[currentAction.button],
            buttons: 0,
            detail: index + 1,
            bubbles: true,
          }),
        );
        await delay(60);
      }
      return diagnostics("official-video-event-fallback");
    }

    if (currentAction.kind === "scroll") {
      const video = document.querySelector("video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("JetKVM video is not available");
      const hooks = (
        window as typeof window & {
          __kvmTestHooks?: {
            isHidRpcReady?: () => boolean;
            isWebRTCConnected?: () => boolean;
            _getRpcDataChannel?: () => RTCDataChannel | null;
          };
        }
      ).__kvmTestHooks;
      const normalize = (delta: number) => delta === 0 ? 0 : Math.max(-127, Math.min(127,
        Math.abs(delta) >= 100 ? Math.trunc(delta / 100) : Math.sign(delta),
      ));
      video.dispatchEvent(
        new WheelEvent("wheel", { deltaX: currentAction.dx, deltaY: currentAction.dy, bubbles: true }),
      );
      return {
        route: "official-video-wheel-rpc",
        input: { dx: currentAction.dx, dy: currentAction.dy },
        // JetKVM's default direction sends vertical wheel with the opposite sign.
        normalizedWheel: { x: normalize(currentAction.dx), y: -normalize(currentAction.dy) },
        eventSent: true,
        hidReady: hooks?.isHidRpcReady?.() ?? false,
        rpcDataChannelState: hooks?._getRpcDataChannel?.()?.readyState ?? null,
        webRtcConnected: hooks?.isWebRTCConnected?.() ?? false,
      } satisfies ScrollDiagnostics;
    }

    if (currentAction.kind === "keypress") {
      const hooks = (
        window as typeof window & {
          __kvmTestHooks?: {
            sendKeypress?: (key: number, press: boolean) => void;
            isHidRpcReady?: () => boolean;
            isWebRTCConnected?: () => boolean;
            _getRpcDataChannel?: () => RTCDataChannel | null;
          };
        }
      ).__kvmTestHooks;
      const diagnostics = (route: KeyDiagnostics["route"]): KeyDiagnostics => ({
        route,
        code: currentAction.code,
        hidUsage: currentAction.hidUsage,
        downSent: true,
        upSent: true,
        hidReady: hooks?.isHidRpcReady?.() ?? false,
        rpcDataChannelState: hooks?._getRpcDataChannel?.()?.readyState ?? null,
        webRtcConnected: hooks?.isWebRTCConnected?.() ?? false,
      });
      if (hooks?.sendKeypress) {
        // FLOW: key downを確実に送ってからkey up。短い間隔は公式UIのreport順序維持用。
        hooks.sendKeypress(currentAction.hidUsage, true);
        await delay(30);
        hooks.sendKeypress(currentAction.hidUsage, false);
        await delay(20);
        return diagnostics("official-e2e-keypress-hook");
      }
      dispatchKey("keydown", currentAction.code);
      await delay(30);
      dispatchKey("keyup", currentAction.code);
      await delay(20);
      return diagnostics("official-document-keyboard-fallback");
    }

    if (currentAction.kind === "hotkey-hid") {
      const hooks = (
        window as typeof window & {
          __kvmTestHooks?: {
            sendKeypress?: (key: number, press: boolean) => void;
            isHidRpcReady?: () => boolean;
            isWebRTCConnected?: () => boolean;
            _getRpcDataChannel?: () => RTCDataChannel | null;
          };
        }
      ).__kvmTestHooks;
      const sequence: HotkeyDiagnostics["sequence"] = [];
      const diagnostics = (route: HotkeyDiagnostics["route"]): HotkeyDiagnostics => ({
        route,
        sequence,
        hidReady: hooks?.isHidRpcReady?.() ?? false,
        rpcDataChannelState: hooks?._getRpcDataChannel?.()?.readyState ?? null,
        webRtcConnected: hooks?.isWebRTCConnected?.() ?? false,
      });
      if (hooks?.sendKeypress) {
        for (const key of currentAction.keys) {
          hooks.sendKeypress(key.hidUsage, true);
          sequence.push({ ...key, action: "down" });
          await delay(30);
        }
        for (const key of [...currentAction.keys].reverse()) {
          hooks.sendKeypress(key.hidUsage, false);
          sequence.push({ ...key, action: "up" });
          await delay(20);
        }
        return diagnostics("official-e2e-keypress-hook");
      }
      const pressed: string[] = [];
      for (const key of currentAction.keys) {
        pressed.push(key.code);
        dispatchKey("keydown", key.code, keyFlags(pressed));
        sequence.push({ ...key, action: "down" });
        await delay(30);
      }
      for (const key of [...currentAction.keys].reverse()) {
        dispatchKey("keyup", key.code, keyFlags(pressed.filter(code => code !== key.code)));
        sequence.push({ ...key, action: "up" });
        await delay(20);
      }
      return diagnostics("official-document-keyboard-fallback");
    }

    if (currentAction.kind === "text-hid") {
      const hooks = (
        window as typeof window & {
          __kvmTestHooks?: {
            sendKeypress?: (key: number, press: boolean) => void;
            isHidRpcReady?: () => boolean;
            isWebRTCConnected?: () => boolean;
            _getRpcDataChannel?: () => RTCDataChannel | null;
          };
        }
      ).__kvmTestHooks;
      let shiftDownCount = 0;
      let shiftUpCount = 0;
      const diagnostics = (route: TextDiagnostics["route"]): TextDiagnostics => ({
        route,
        characterCount: currentAction.events.length,
        keyDownCount: currentAction.events.length,
        keyUpCount: currentAction.events.length,
        shiftDownCount,
        shiftUpCount,
        hidReady: hooks?.isHidRpcReady?.() ?? false,
        rpcDataChannelState: hooks?._getRpcDataChannel?.()?.readyState ?? null,
        webRtcConnected: hooks?.isWebRTCConnected?.() ?? false,
      });
      if (hooks?.sendKeypress) {
        for (const event of currentAction.events) {
          if (event.shift) {
            hooks.sendKeypress(0xe1, true);
            shiftDownCount++;
            await delay(20);
          }
          hooks.sendKeypress(event.hidUsage, true);
          await delay(20);
          hooks.sendKeypress(event.hidUsage, false);
          await delay(20);
          if (event.shift) {
            hooks.sendKeypress(0xe1, false);
            shiftUpCount++;
            await delay(20);
          }
        }
        return diagnostics("official-e2e-keypress-hook");
      }
      for (const event of currentAction.events) {
        if (event.shift) {
          dispatchKey("keydown", "ShiftLeft", { shiftKey: true });
          shiftDownCount++;
        }
        dispatchKey("keydown", event.code, { shiftKey: event.shift });
        await delay(20);
        dispatchKey("keyup", event.code, { shiftKey: event.shift });
        if (event.shift) {
          dispatchKey("keyup", "ShiftLeft");
          shiftUpCount++;
        }
        await delay(20);
      }
      return diagnostics("official-document-keyboard-fallback");
    }

    if (currentAction.kind === "keyboard") {
      const pressed: string[] = [];
      try {
        for (const code of currentAction.keys) {
          pressed.push(code);
          dispatchKey("keydown", code, keyFlags(pressed));
          await delay(30);
        }
      } finally {
        for (const code of pressed.reverse()) {
          dispatchKey("keyup", code, keyFlags(pressed.filter(item => item !== code)));
          await delay(20);
        }
      }
      return;
    }

    for (const event of currentAction.events) {
      if (event.shift) dispatchKey("keydown", "ShiftLeft", { shiftKey: true });
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: event.code,
          key: event.key,
          shiftKey: event.shift,
          bubbles: true,
        }),
      );
      await delay(20);
      document.dispatchEvent(
        new KeyboardEvent("keyup", {
          code: event.code,
          key: event.key,
          shiftKey: event.shift,
          bubbles: true,
        }),
      );
      if (event.shift) dispatchKey("keyup", "ShiftLeft");
      await delay(20);
    }
  }, action);
}

export class BrowserInputDriver implements InputDriver {
  // 🔵 Intent: Prefer JetKVM's official E2E HID hook, with its video mouse listener as fallback.
  async moveMouse(page: Page, x: number, y: number): Promise<void> {
    const diagnostics = await dispatch(page, { kind: "move", x, y });
    console.error(`[JetKVM HID move] ${JSON.stringify(diagnostics)}`);
  }

  // 🔵 Intent: Reuse JetKVM pointer listeners so button transitions use its reliable HID path.
  async click(page: Page, x: number, y: number, button: MouseButton): Promise<void> {
    const diagnostics = await dispatch(page, { kind: "click", x, y, button, count: 1 });
    console.error(`[JetKVM HID click] ${JSON.stringify({ button, count: 1, ...diagnostics })}`);
  }

  // 🔵 Intent: Emit two left-button transitions without exposing a separate low-level HID protocol.
  async doubleClick(page: Page, x: number, y: number): Promise<void> {
    const diagnostics = await dispatch(page, { kind: "click", x, y, button: "left", count: 2 });
    console.error(`[JetKVM HID double-click] ${JSON.stringify({
      button: "left",
      count: 2,
      buttonDownCount: 2,
      buttonUpCount: 2,
      ...diagnostics,
    })}`);
  }

  // 🔵 Intent: Reuse JetKVM's wheel listener and its configured direction/throttling behavior.
  async scroll(page: Page, dx: number, dy: number): Promise<void> {
    const diagnostics = await dispatch(page, { kind: "scroll", dx, dy });
    console.error(`[JetKVM RPC scroll] ${JSON.stringify(diagnostics)}`);
  }

  // 🔵 Intent: Send one named key through JetKVM's official production E2E HID hook.
  async pressKey(page: Page, key: string): Promise<void> {
    const code = normalizeKey(key);
    const diagnostics = await dispatch(page, { kind: "keypress", code, hidUsage: hidUsageForCode(code) });
    console.error(`[JetKVM HID key] ${JSON.stringify(diagnostics)}`);
  }

  // 🔵 Intent: Hold modifiers in order and release in reverse so macOS META/CMD combinations are correct.
  async hotkey(page: Page, keys: string[]): Promise<void> {
    if (keys.length < 2) throw new Error("hotkey requires at least two keys");
    const mapped = keys.map(key => {
      const code = normalizeKey(key);
      return { code, hidUsage: hidUsageForCode(code) };
    });
    const diagnostics = await dispatch(page, { kind: "hotkey-hid", keys: mapped });
    console.error(`[JetKVM HID hotkey] ${JSON.stringify(diagnostics)}`);
  }

  // 🔵 Intent: Type printable ASCII through JetKVM's official E2E HID hook; direct IME input remains excluded.
  async typeText(page: Page, text: string): Promise<void> {
    const diagnostics = await this.dispatchText(page, text);
    console.error(`[JetKVM HID text] ${JSON.stringify(diagnostics)}`);
  }

  // 🔵 Intent: Reuse the same HID path for credentials without logging content, length, or diagnostics.
  // SECURITY: unlock資格情報専用。通常typeTextと違い、成功時も診断オブジェクトを出力しない。
  async typeSecretText(page: Page, text: string): Promise<void> {
    await this.dispatchText(page, text);
  }

  private async dispatchText(page: Page, text: string) {
    const events = textToKeyboardEvents(text).map(event => ({
      code: event.code,
      hidUsage: hidUsageForCode(event.code),
      shift: event.shift,
    }));
    return dispatch(page, { kind: "text-hid", events });
  }
}
