// Hashes and encodings with the library "std/encoding".
import { hex, base64, base64url, utf8, sha256, sha1, hmacSha256 } from "std/encoding";

// A hash of text (taken as UTF-8) or of bytes, as hex text.
log.info("sha256 " + sha256("hello"));
log.info("sha1   " + sha1("hello"));

// Sign a message with a secret key, as webhooks and many HTTP APIs ask for.
const body = JSON.stringify({ event: "motion", camera: 1 });
log.info("signature " + hmacSha256("my-secret-key", body));

// Text to bytes, and bytes to hex or base64 and back.
const bytes = utf8.encode("Größe");
log.info("hex " + hex.encode(bytes) + ", base64 " + base64.encode(bytes) + ", URL-safe " + base64url.encode(bytes));

// Decoding text that came from somewhere else can fail: it returns the bytes and the error.
const [decoded, err] = base64.decode("R3LDtsOfZQ==");
if (err) log.error(err.message);
else log.info("decoded " + utf8.decode(decoded));

const [, bad] = hex.decode("12xz");
if (bad) log.warn("as expected: " + bad.message);
