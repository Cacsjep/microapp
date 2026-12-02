/**
 * Waits, blocking the script. Stop ends the wait at once.
 *
 * @param ms How long to wait, in milliseconds.
 * @example
 * sleep(1000);
 */
declare function sleep(ms: number): void;
/**
 * Calls a function once, after a delay. The run goes on until every timer has fired or was cleared.
 *
 * @param fn The function to call.
 * @param ms Delay in milliseconds.
 * @param args Passed to the function.
 * @returns An id for `clearTimeout`.
 */
declare function setTimeout(fn: (...args: any[]) => void, ms?: number, ...args: any[]): number;
/**
 * Calls a function again and again, with a fixed time between calls, until `clearInterval` or Stop.
 *
 * @param fn The function to call.
 * @param ms Time between calls in milliseconds.
 * @param args Passed to the function.
 * @returns An id for `clearInterval`.
 */
declare function setInterval(fn: (...args: any[]) => void, ms?: number, ...args: any[]): number;
/** Cancels a timer made with `setTimeout`. */
declare function clearTimeout(id: number): void;
/** Cancels a timer made with `setInterval`. */
declare function clearInterval(id: number): void;

// Web-standard globals (crates/engine/src/web.js). The editor checks scripts without the browser's
// own typings, so what a script has of them is declared here.

/** What `atob`, `btoa`, `crypto` and `structuredClone` throw, as on the web. `name` says which error it is. */
declare class DOMException extends Error {
  constructor(message?: string, name?: string);
  /** For example "InvalidCharacterError", "DataCloneError", "QuotaExceededError". */
  readonly name: string;
  /** The old numeric code of the error, 0 when it has none. */
  readonly code: number;
}

/** Turns text into UTF-8 bytes. */
declare class TextEncoder {
  /** Always "utf-8". */
  readonly encoding: string;
  /**
   * The UTF-8 bytes of a text.
   *
   * @param text The text.
   * @example
   * const bytes = new TextEncoder().encode("hello");
   */
  encode(text?: string): Uint8Array;
  /**
   * Writes the UTF-8 bytes of a text into an array you already have. Only whole characters are written.
   *
   * @param text The text.
   * @param into Where the bytes go.
   * @returns How many UTF-16 units of the text were read and how many bytes were written.
   */
  encodeInto(text: string, into: Uint8Array): { read: number; written: number };
}

/** Turns UTF-8 bytes into text. Only UTF-8 is supported. */
declare class TextDecoder {
  /**
   * @param label "utf-8" (the default) or "utf8". Any other encoding throws a RangeError.
   * @param options `fatal: true` makes `decode` throw a TypeError on bytes that are not UTF-8 (otherwise
   *   each wrong sequence becomes U+FFFD). `ignoreBOM: true` keeps a byte order mark at the start.
   */
  constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
  /** Always "utf-8". */
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  /**
   * The text of UTF-8 bytes.
   *
   * @param data The bytes: an ArrayBuffer or any typed array.
   * @param options `stream: true` when more bytes follow in a later call: a character that is cut
   *   off at the end of `data` then waits for them.
   * @example
   * const text = new TextDecoder().decode(new Uint8Array([104, 105])); // "hi"
   */
  decode(data?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }): string;
}

/**
 * Base64 text of a "binary string": text in which every character stands for one byte (0 to 255).
 * Throws a DOMException named InvalidCharacterError for a character above 255; encode other text
 * as UTF-8 first.
 *
 * @param data The binary string.
 * @example
 * btoa("user:secret"); // "dXNlcjpzZWNyZXQ="
 */
declare function btoa(data: string): string;
/**
 * The "binary string" of base64 text: one character per byte. Spaces and line breaks are skipped and
 * the padding may be left out. Throws a DOMException named InvalidCharacterError when the text is not base64.
 *
 * @param data The base64 text.
 * @example
 * atob("aGVsbG8="); // "hello"
 */
declare function atob(data: string): string;

/** The query of a URL as a list of name and value pairs ("a=1&b=2"). */
declare class URLSearchParams implements Iterable<[string, string]> {
  /**
   * @param init A query as text (a leading "?" is dropped), an object, or a list of pairs.
   * @example
   * const query = new URLSearchParams({ camera: "1", resolution: "1280x720" });
   * query.toString(); // "camera=1&resolution=1280x720"
   */
  constructor(init?: string | Record<string, string | number | boolean> | Iterable<[string, string]> | URLSearchParams);
  /** How many pairs there are. */
  readonly size: number;
  /** Adds a pair at the end, also when the name is there already. */
  append(name: string, value: string): void;
  /** Removes every pair with this name (and this value, when one is given). */
  delete(name: string, value?: string): void;
  /** The first value with this name, or null. */
  get(name: string): string | null;
  /** Every value with this name. */
  getAll(name: string): string[];
  /** True when a pair with this name (and this value, when one is given) is there. */
  has(name: string, value?: string): boolean;
  /** Sets the value of the first pair with this name and removes the others; adds the pair when there is none. */
  set(name: string, value: string): void;
  /** Sorts the pairs by name. Pairs with the same name keep their order. */
  sort(): void;
  /** Calls a function for every pair. */
  forEach(fn: (value: string, name: string, params: URLSearchParams) => void, thisArg?: any): void;
  keys(): IterableIterator<string>;
  values(): IterableIterator<string>;
  entries(): IterableIterator<[string, string]>;
  [Symbol.iterator](): IterableIterator<[string, string]>;
  /** The pairs as query text, without "?": spaces become "+", other special characters "%XX". */
  toString(): string;
}

/**
 * A parsed URL, as in browsers (the URL standard). Changing a part changes `href`.
 * Not covered: the special rules of "file:" URLs, and host names with letters outside ASCII are
 * kept as they are (no Punycode).
 */
declare class URL {
  /**
   * @param url An absolute URL, or a relative one when `base` is given. Throws a TypeError when it is not valid.
   * @param base What a relative `url` is resolved against.
   * @example
   * const url = new URL("/axis-cgi/param.cgi?action=list", "http://192.168.0.90");
   * url.searchParams.set("group", "Brand");
   * url.href; // "http://192.168.0.90/axis-cgi/param.cgi?action=list&group=Brand"
   */
  constructor(url: string | URL, base?: string | URL);
  /** True when `new URL(url, base)` would not throw. */
  static canParse(url: string | URL, base?: string | URL): boolean;
  /** Like `new URL(url, base)`, but gives null where that throws. */
  static parse(url: string | URL, base?: string | URL): URL | null;
  /** The whole URL as text. Setting it parses a new URL and throws a TypeError when it is not valid. */
  href: string;
  /** Scheme, host and port, for example "https://example.com:8443"; "null" for schemes without one. */
  readonly origin: string;
  /** The scheme with its colon, for example "https:". */
  protocol: string;
  username: string;
  password: string;
  /** Host name and port, for example "example.com:8080". A default port (80 for http, 443 for https) is left out. */
  host: string;
  /** The host name without the port. An IPv6 address is in brackets. */
  hostname: string;
  /** The port as text, "" when it is the default of the scheme. */
  port: string;
  /** The path, for example "/a/b.html". */
  pathname: string;
  /** The query with its "?", or "". */
  search: string;
  /** The query as pairs. Changes made there change the URL, and the other way round. */
  readonly searchParams: URLSearchParams;
  /** The fragment with its "#", or "". */
  hash: string;
  toString(): string;
  toJSON(): string;
}

/** Random numbers from the device (not from `Math.random`). Only these two functions; there is no `crypto.subtle`. */
declare const crypto: {
  /**
   * Fills an integer typed array with random numbers and returns it. At most 65536 bytes per call.
   *
   * @param array The array to fill, for example a Uint8Array.
   * @example
   * const key = crypto.getRandomValues(new Uint8Array(16));
   */
  getRandomValues<T extends Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | BigInt64Array | BigUint64Array>(array: T): T;
  /**
   * A new random UUID (version 4).
   *
   * @example
   * const id = crypto.randomUUID(); // "3b241101-e2bb-4255-8caf-4136c566a962"
   */
  randomUUID(): string;
};

/**
 * A deep copy of a value: objects, arrays, Date, RegExp, Map, Set, ArrayBuffer, typed arrays and
 * Error objects, with references to the same object (and cycles) kept. A function or a symbol
 * inside throws a DOMException named DataCloneError. The `transfer` option is not supported.
 *
 * @param value What to copy.
 * @example
 * const copy = structuredClone(settings);
 */
declare function structuredClone<T>(value: T): T;
/**
 * Runs a function right after the current code, before any timer.
 *
 * @param fn The function to run.
 */
declare function queueMicrotask(fn: () => void): void;
/** Time measurement on a clock that never jumps, also when the camera's time of day is set. */
declare const performance: {
  /**
   * Milliseconds since the run started, with fractions.
   *
   * @example
   * const t0 = performance.now();
   */
  now(): number;
};
