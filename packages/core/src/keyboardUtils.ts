type KeyEventLike = {
  keyCode: number;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  /** Legacy, non-standard; only present on very old Chrome. */
  keyIdentifier?: string;
};

const specialKeys = [
  "Esc",
  "Space",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  "Enter",
  "Tab",
  "Delete",
  "End",
  "Home",
  "Insert",
  "NumLock",
  "PageDown",
  "PageUp",
  "Pause",
  "ScrollLock",
  "CapsLock",
  "PrintScreen",
  "Escape",
  "Hyper",
];

function detectPlatform(): string {
  if (typeof navigator !== "undefined") {
    if (navigator.platform.includes("Mac")) {
      return "Mac";
    }
    if (navigator.userAgent.includes("Linux")) {
      return "Linux";
    }
  }
  return "Windows";
}

const platform = detectPlatform();

const keyCodesMac = new Map<string, [string, string]>([
  ["Minus", ["-", "_"]],
  ["Equal", ["=", "+"]],
  ["BracketLeft", ["[", "{"]],
  ["BracketRight", ["]", "}"]],
  ["Backslash", ["\\", "|"]],
  ["Semicolon", [";", ":"]],
  ["Quote", ["'", '"']],
  ["Comma", [",", "<"]],
  ["Period", [".", ">"]],
  ["Slash", ["/", "?"]],
]);

const keyCodes = {
  ESC: 27,
  backspace: 8,
  deleteKey: 46,
  enter: 13,
  ctrlEnter: 10,
  space: 32,
  shiftKey: 16,
  ctrlKey: 17,
  f1: 112,
  f12: 123,
  comma: 188,
  tab: 9,
  downArrow: 40,
  upArrow: 38,
} as const;

const modifierKeys = new Map<number, string>([
  [16, "Shift"],
  [17, "Ctrl"],
  [18, "Alt"],
  [91, "Meta"],
  [92, "Meta"],
  [93, "ContextMenu"],
  [229, "Process"],
]);

const keyNames = new Map<number, string>([
  [8, "Backspace"],
  [9, "Tab"],
  [12, "NumLock"],
  [27, "Esc"],
  [32, "Space"],
  [46, "Delete"],
]);

const keyIdentifierCorrectionMap = new Map<string, [string, string]>([
  ["U+00C0", ["U+0060", "U+007E"]],
  ["U+0030", ["U+0030", "U+0029"]],
  ["U+0031", ["U+0031", "U+0021"]],
  ["U+0032", ["U+0032", "U+0040"]],
  ["U+0033", ["U+0033", "U+0023"]],
  ["U+0034", ["U+0034", "U+0024"]],
  ["U+0035", ["U+0035", "U+0025"]],
  ["U+0036", ["U+0036", "U+005E"]],
  ["U+0037", ["U+0037", "U+0026"]],
  ["U+0038", ["U+0038", "U+002A"]],
  ["U+0039", ["U+0039", "U+0028"]],
  ["U+00BD", ["U+002D", "U+005F"]],
  ["U+00BB", ["U+003D", "U+002B"]],
  ["U+00DB", ["U+005B", "U+007B"]],
  ["U+00DD", ["U+005D", "U+007D"]],
  ["U+00DC", ["U+005C", "U+007C"]],
  ["U+00BA", ["U+003B", "U+003A"]],
  ["U+00DE", ["U+0027", "U+0022"]],
  ["U+00BC", ["U+002C", "U+003C"]],
  ["U+00BE", ["U+002E", "U+003E"]],
  ["U+00BF", ["U+002F", "U+003F"]],
]);

// <flag: always 1><flag: 1 bit, 0 for visible keys, 1 for invisible keys><key: 8 bits><mod: 4 bits>
const ENCODED_BASE = 8192;
const KEY_LIMIT = 256;
// A special key is stored as its position in specialKeys, so that array is the only way back from a
// code and this map is derived from it rather than written out beside it.
const specialKeyCodes = new Map(specialKeys.map((key, at) => [key, KEY_LIMIT + at]));

/**
 * The packed code for a key, or undefined for a character past the 256 single-character codes and
 * for a name that is not a special key.
 */
function encodeKey(k: string): number | undefined {
  if (k.length > 1) {
    return specialKeyCodes.get(k);
  }
  const code = k.charCodeAt(0);
  return code < KEY_LIMIT ? code : undefined;
}

/** The key a packed code stands for, or undefined when the code is not one {@link encodeKey} makes. */
function decodeKey(packed: number): string | undefined {
  if (packed < 0) {
    return undefined;
  }
  const key = packed >> 4;
  return key < KEY_LIMIT ? String.fromCharCode(key) : specialKeys[key - KEY_LIMIT];
}

function encodeOne(s: string, k: string): string {
  let mod = 0;
  if (s.includes("Ctrl-")) mod |= 1;
  if (s.includes("Alt-")) mod |= 2;
  if (s.includes("Meta-")) mod |= 4;
  if (s.includes("Shift-")) mod |= 8;

  const code = encodeKey(k);
  // Packing a key that does not fit would name some other key, so an unencodable token is left as
  // it was written; both ends of this pair then treat it as ordinary text.
  if (code == null) {
    return s;
  }
  return String.fromCharCode(ENCODED_BASE + (code << 4) + mod);
}

function encodeKeystroke(s: string): string {
  const keyNameRegex = /<(?:Ctrl-)?(?:Alt-)?(?:Meta-)?(?:Shift-)?([^>]+|.)>/g;
  let matches: RegExpExecArray | null;
  let ret = "";
  let lastIndex = 0;
  while ((matches = keyNameRegex.exec(s)) !== null) {
    const captured = matches[1];
    if (captured == null) {
      continue;
    }
    ret += s.slice(lastIndex, matches.index);
    ret += encodeOne(matches[0], captured);
    lastIndex = keyNameRegex.lastIndex;
  }
  ret += s.slice(lastIndex);
  return ret;
}

function decodeKeystroke(s: string): string {
  let ret = "";
  for (const char of s) {
    const packed = char.charCodeAt(0) - ENCODED_BASE;
    let decoded = decodeKey(packed);
    if (decoded == null) {
      ret += char;
      continue;
    }
    const mod = packed & 15;
    if (mod & 8) decoded = "Shift-" + decoded;
    if (mod & 4) decoded = "Meta-" + decoded;
    if (mod & 2) decoded = "Alt-" + decoded;
    if (mod & 1) decoded = "Ctrl-" + decoded;
    ret += "<" + decoded + ">";
  }
  return ret;
}

function getKeyChar(event: KeyEventLike): string {
  let character: string;
  if (modifierKeys.has(event.keyCode)) {
    return "";
  }
  const namedKey = keyNames.get(event.keyCode);
  if (namedKey != null) {
    character = namedKey;
  } else {
    character = event.key || "";
    if (["Shift", "Meta", "Alt", "Ctrl", "AltGraph"].includes(character)) {
      character = "";
    }
    if (!character) {
      if (event.keyIdentifier) {
        // keep for chrome version below 52
        if (event.keyIdentifier.slice(0, 2) !== "U+") {
          character = event.keyIdentifier;
        } else {
          let keyIdentifier = event.keyIdentifier;
          const corrected = keyIdentifierCorrectionMap.get(keyIdentifier);
          if ((platform === "Windows" || platform === "Linux") && corrected) {
            keyIdentifier = event.shiftKey ? corrected[1] : corrected[0];
          }
          const unicodeKeyInHex = "0x" + keyIdentifier.slice(2);
          character = String.fromCharCode(Number.parseInt(unicodeKeyInHex));
          character = event.shiftKey ? character : character.toLowerCase();
        }
      }
    } else if (
      character.charCodeAt(0) > 127 || // Alt-s is ß under Mac
      character === "Dead" //            Alt-i is Dead under Mac
    ) {
      if (event.keyCode < 127) {
        character = String.fromCharCode(event.keyCode);
        character = event.shiftKey ? character : character.toLowerCase();
      } else if (event.code != null) {
        const macCodes = keyCodesMac.get(event.code);
        if (macCodes) {
          character = macCodes[event.shiftKey ? 1 : 0];
        }
      }
    } else if (character === "Unidentified") {
      // for IME on
      character = "";
    }
  }
  if (event.shiftKey && character.length > 1) {
    character = "Shift-" + character;
  }
  if (character.length > 0) {
    if (event.metaKey) character = "Meta-" + character;
    if (event.altKey) character = "Alt-" + character;
    if (event.ctrlKey) character = "Ctrl-" + character;
  }
  if (character.length > 1) {
    character = `<${character}>`;
  }
  if (decodeKeystroke(encodeKeystroke(character)) === character) {
    character = encodeKeystroke(character);
  }
  return character;
}

function isWordChar(event: { keyCode: number }): boolean {
  return (
    (event.keyCode < 123 && event.keyCode >= 97) ||
    (event.keyCode < 91 && event.keyCode >= 65) ||
    (event.keyCode < 58 && event.keyCode >= 48)
  );
}

const KeyboardUtils = {
  specialKeys,
  platform,
  keyCodesMac,
  keyCodes,
  modifierKeys,
  keyNames,
  keyIdentifierCorrectionMap,
  getKeyChar,
  isWordChar,
  encodeKeystroke,
  decodeKeystroke,
};

export default KeyboardUtils;
