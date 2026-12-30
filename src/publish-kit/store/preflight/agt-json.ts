/** S2：保留 JSON number 的 token 形态，并拒绝同级重复 key / 尾随内容。 */

export type JsonNode =
  | { t: "null" }
  | { t: "bool"; v: boolean }
  | { t: "str"; v: string }
  | { t: "num"; n: number; integer: boolean }
  | { t: "arr"; v: JsonNode[] }
  | { t: "obj"; v: Map<string, JsonNode> };

export class AppJsonDuplicateKeyError extends Error {
  constructor() {
    super("duplicate JSON object key");
    this.name = "AppJsonDuplicateKeyError";
  }
}

export class AppJsonMalformedError extends Error {
  constructor(message = "app.json is not valid JSON") {
    super(message);
    this.name = "AppJsonMalformedError";
  }
}

export function parseAppJsonStrict(text: string): JsonNode {
  const parser = new StrictJsonParser(text);
  const value = parser.parseValue();
  parser.skipWs();
  if (!parser.eof()) {
    throw new AppJsonMalformedError("app.json 根文档后含多余内容");
  }
  return value;
}

export function jsonNodeFromPlain(value: unknown): JsonNode {
  if (value === null || value === undefined) {
    return { t: "null" };
  }
  if (typeof value === "boolean") {
    return { t: "bool", v: value };
  }
  if (typeof value === "string") {
    return { t: "str", v: value };
  }
  if (typeof value === "number") {
    return { t: "num", n: value, integer: Number.isInteger(value) };
  }
  if (Array.isArray(value)) {
    return { t: "arr", v: value.map(jsonNodeFromPlain) };
  }
  if (typeof value === "object") {
    const obj = new Map<string, JsonNode>();
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      obj.set(key, jsonNodeFromPlain(item));
    }
    return { t: "obj", v: obj };
  }
  return { t: "null" };
}

export function jsonNodeToPlain(node: JsonNode): unknown {
  switch (node.t) {
    case "null":
      return null;
    case "bool":
      return node.v;
    case "str":
      return node.v;
    case "num":
      return node.n;
    case "arr":
      return node.v.map(jsonNodeToPlain);
    case "obj": {
      const out: Record<string, unknown> = {};
      for (const [key, item] of node.v) {
        out[key] = jsonNodeToPlain(item);
      }
      return out;
    }
  }
}

export function isObject(node: JsonNode | undefined): node is { t: "obj"; v: Map<string, JsonNode> } {
  return node?.t === "obj";
}

export function isNullish(node: JsonNode | undefined): boolean {
  return node === undefined || node.t === "null";
}

export function objectGet(root: JsonNode, key: string): JsonNode | undefined {
  if (root.t !== "obj") {
    return undefined;
  }
  return root.v.get(key);
}

export function objectHas(root: JsonNode, key: string): boolean {
  return root.t === "obj" && root.v.has(key);
}

export function isIntegralNumber(node: JsonNode | undefined): node is { t: "num"; n: number; integer: true } {
  return node?.t === "num" && node.integer;
}

export function isFiniteInteger(node: JsonNode | undefined): boolean {
  return node?.t === "num" && Number.isFinite(node.n) && node.n === Math.round(node.n);
}

class StrictJsonParser {
  private i = 0;

  constructor(private readonly text: string) {}

  eof(): boolean {
    return this.i >= this.text.length;
  }

  skipWs(): void {
    while (this.i < this.text.length) {
      const c = this.text.charCodeAt(this.i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        this.i += 1;
        continue;
      }
      break;
    }
  }

  parseValue(): JsonNode {
    this.skipWs();
    if (this.eof()) {
      throw new AppJsonMalformedError();
    }
    const c = this.text[this.i];
    if (c === "{") {
      return this.parseObject();
    }
    if (c === "[") {
      return this.parseArray();
    }
    if (c === '"') {
      return { t: "str", v: this.parseString() };
    }
    if (c === "t") {
      this.expectLiteral("true");
      return { t: "bool", v: true };
    }
    if (c === "f") {
      this.expectLiteral("false");
      return { t: "bool", v: false };
    }
    if (c === "n") {
      this.expectLiteral("null");
      return { t: "null" };
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      return this.parseNumber();
    }
    throw new AppJsonMalformedError();
  }

  private parseObject(): JsonNode {
    this.i += 1;
    const obj = new Map<string, JsonNode>();
    this.skipWs();
    if (this.peek() === "}") {
      this.i += 1;
      return { t: "obj", v: obj };
    }
    while (true) {
      this.skipWs();
      if (this.peek() !== '"') {
        throw new AppJsonMalformedError();
      }
      const key = this.parseString();
      if (obj.has(key)) {
        throw new AppJsonDuplicateKeyError();
      }
      this.skipWs();
      if (this.peek() !== ":") {
        throw new AppJsonMalformedError();
      }
      this.i += 1;
      obj.set(key, this.parseValue());
      this.skipWs();
      const next = this.peek();
      if (next === ",") {
        this.i += 1;
        continue;
      }
      if (next === "}") {
        this.i += 1;
        return { t: "obj", v: obj };
      }
      throw new AppJsonMalformedError();
    }
  }

  private parseArray(): JsonNode {
    this.i += 1;
    const arr: JsonNode[] = [];
    this.skipWs();
    if (this.peek() === "]") {
      this.i += 1;
      return { t: "arr", v: arr };
    }
    while (true) {
      arr.push(this.parseValue());
      this.skipWs();
      const next = this.peek();
      if (next === ",") {
        this.i += 1;
        continue;
      }
      if (next === "]") {
        this.i += 1;
        return { t: "arr", v: arr };
      }
      throw new AppJsonMalformedError();
    }
  }

  private parseString(): string {
    this.i += 1;
    let out = "";
    while (!this.eof()) {
      const c = this.text[this.i];
      this.i += 1;
      if (c === '"') {
        return out;
      }
      if (c === "\\") {
        out += this.parseEscape();
        continue;
      }
      if (c.charCodeAt(0) <= 0x1f) {
        throw new AppJsonMalformedError();
      }
      out += c;
    }
    throw new AppJsonMalformedError();
  }

  private parseEscape(): string {
    if (this.eof()) {
      throw new AppJsonMalformedError();
    }
    const c = this.text[this.i];
    this.i += 1;
    switch (c) {
      case '"':
      case "\\":
      case "/":
        return c;
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u": {
        if (this.i + 4 > this.text.length) {
          throw new AppJsonMalformedError();
        }
        const hex = this.text.slice(this.i, this.i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new AppJsonMalformedError();
        }
        this.i += 4;
        return String.fromCharCode(Number.parseInt(hex, 16));
      }
      default:
        throw new AppJsonMalformedError();
    }
  }

  private parseNumber(): JsonNode {
    const start = this.i;
    if (this.peek() === "-") {
      this.i += 1;
    }
    if (this.eof()) {
      throw new AppJsonMalformedError();
    }
    if (this.peek() === "0") {
      this.i += 1;
    } else if (this.peek() >= "1" && this.peek() <= "9") {
      this.i += 1;
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.i += 1;
      }
    } else {
      throw new AppJsonMalformedError();
    }
    let integer = true;
    if (this.peek() === ".") {
      integer = false;
      this.i += 1;
      if (!(this.peek() >= "0" && this.peek() <= "9")) {
        throw new AppJsonMalformedError();
      }
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.i += 1;
      }
    }
    const exp = this.peek();
    if (exp === "e" || exp === "E") {
      integer = false;
      this.i += 1;
      if (this.peek() === "+" || this.peek() === "-") {
        this.i += 1;
      }
      if (!(this.peek() >= "0" && this.peek() <= "9")) {
        throw new AppJsonMalformedError();
      }
      while (this.peek() >= "0" && this.peek() <= "9") {
        this.i += 1;
      }
    }
    const token = this.text.slice(start, this.i);
    const n = Number(token);
    if (!Number.isFinite(n)) {
      throw new AppJsonMalformedError();
    }
    return { t: "num", n, integer };
  }

  private expectLiteral(literal: string): void {
    if (this.text.slice(this.i, this.i + literal.length) !== literal) {
      throw new AppJsonMalformedError();
    }
    this.i += literal.length;
  }

  private peek(): string {
    return this.eof() ? "" : this.text[this.i];
  }
}
