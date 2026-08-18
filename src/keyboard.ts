const namedKeys = new Set([
  "Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "Space",
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight",
  "MetaLeft", "MetaRight",
]);

const aliases: Record<string, string> = {
  META: "MetaLeft", CMD: "MetaLeft", COMMAND: "MetaLeft", CTRL: "ControlLeft",
  CONTROL: "ControlLeft", ALT: "AltLeft", OPTION: "AltLeft", SHIFT: "ShiftLeft",
  ESC: "Escape", TAB: "Tab", RETURN: "Enter", SPACE: "Space",
};

export interface TextKeyboardEvent { code: string; key: string; shift: boolean; }

const punctuation: Record<string, TextKeyboardEvent> = {
  " ": { code: "Space", key: " ", shift: false }, "-": { code: "Minus", key: "-", shift: false },
  _: { code: "Minus", key: "_", shift: true }, "=": { code: "Equal", key: "=", shift: false },
  "+": { code: "Equal", key: "+", shift: true }, "[": { code: "BracketLeft", key: "[", shift: false },
  "{": { code: "BracketLeft", key: "{", shift: true }, "]": { code: "BracketRight", key: "]", shift: false },
  "}": { code: "BracketRight", key: "}", shift: true }, "\\": { code: "Backslash", key: "\\", shift: false },
  "|": { code: "Backslash", key: "|", shift: true }, ";": { code: "Semicolon", key: ";", shift: false },
  ":": { code: "Semicolon", key: ":", shift: true }, "'": { code: "Quote", key: "'", shift: false },
  '"': { code: "Quote", key: '"', shift: true }, ",": { code: "Comma", key: ",", shift: false },
  "<": { code: "Comma", key: "<", shift: true }, ".": { code: "Period", key: ".", shift: false },
  ">": { code: "Period", key: ">", shift: true }, "/": { code: "Slash", key: "/", shift: false },
  "?": { code: "Slash", key: "?", shift: true }, "`": { code: "Backquote", key: "`", shift: false },
  "~": { code: "Backquote", key: "~", shift: true },
};

const namedHidUsages: Record<string, number> = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c,
  Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
  Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35,
  Comma: 0x36, Period: 0x37, Slash: 0x38, Home: 0x4a, PageUp: 0x4b,
  Delete: 0x4c, End: 0x4d, PageDown: 0x4e, ArrowRight: 0x4f,
  ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52, ControlLeft: 0xe0,
  ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3, ControlRight: 0xe4,
  ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};

// 🔵 Intent: Normalize MCP-friendly key names to JetKVM browser codes.
// WHY: MCP利用者向けのMETA/CMD等と、公式UIが解釈するKeyboardEvent.codeを境界で統一する。
export function normalizeKey(key: string): string {
  const alias = aliases[key.toUpperCase()];
  if (alias) return alias;
  if (namedKeys.has(key)) return key;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(key)) return key.toUpperCase();
  const printable = textToKeyboardEvents(key);
  if (printable.length === 1) return printable[0].code;
  throw new Error(`Unsupported key: ${key}`);
}

// 🔵 Intent: Match JetKVM's official keyboard mapping with USB HID usage IDs.
// JetKVM公式対応: Web UIのkeyboardMappings.tsと同じUSB HID Usage値を使用する。
export function hidUsageForCode(code: string): number {
  if (/^Key[A-Z]$/.test(code)) return 0x04 + code.charCodeAt(3) - 65;
  if (/^Digit[1-9]$/.test(code)) return 0x1e + Number(code.at(-1)) - 1;
  if (code === "Digit0") return 0x27;
  const functionKey = /^F([1-9]|1[0-2])$/.exec(code);
  if (functionKey) return 0x3a + Number(functionKey[1]) - 1;
  const usage = namedHidUsages[code];
  if (usage === undefined) throw new Error(`Unsupported HID key: ${code}`);
  return usage;
}

// 🔵 Intent: Limit text input to printable ASCII on a US USB keyboard layout.
export function textToKeyboardEvents(text: string): TextKeyboardEvent[] {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new Error("type_text currently supports printable ASCII only");
  const shiftedDigits = ")!@#$%^&*(";
  return [...text].map(character => {
    if (/^[a-z]$/i.test(character)) return { code: `Key${character.toUpperCase()}`, key: character, shift: character !== character.toLowerCase() };
    if (/^[0-9]$/.test(character)) return { code: `Digit${character}`, key: character, shift: false };
    const shiftedIndex = shiftedDigits.indexOf(character);
    if (shiftedIndex >= 0) return { code: `Digit${shiftedIndex}`, key: character, shift: true };
    const mapped = punctuation[character];
    if (!mapped) throw new Error(`Unsupported ASCII character: ${character}`);
    return mapped;
  });
}
