// Test of the http package: every function, the limits, and above all the refusals.
// It needs the test server on a PC in the camera's network:
//   node tests/http-server.mjs 10.0.0.17 28719 key.pem cert.pem
// Set SERVER below to that PC, then run: node scripts/camrun.mjs tests/http.js
// Without the server the refusals and argument checks still run. With `--local` (the stand-in
// on a PC) only the checks that need no network run.
import { test, assert, summary } from "std/test";

const HOST = "10.0.0.17";
const SERVER = "http://" + HOST + ":28719";
const OTHER = "http://" + HOST + ":28720";
const TLS = "https://" + HOST + ":28721";

/**
 * What a call gave, for a message.
 * @param {{ status: number } | null} res
 * @param {{ code: number, message: string } | null} err
 */
const say = (res, err) => (err ? "err " + err.code + " " + err.message : "status " + (res && res.status));
/**
 * A call that must give err with this code and no answer.
 * @param {string} name
 * @param {[any, any]} pair
 * @param {number} code
 */
function refused(name, pair, code) {
  const [res, err] = pair;
  assert.ok(res === null && !!err && err.code === code, name + " must be refused with " + code + ", got " + say(res, err));
}
/**
 * @param {string} name
 * @param {() => unknown} fn
 */
function throwsTypeError(name, fn) {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof TypeError, name + " must throw a TypeError");
}
/**
 * The JSON body of an answer of the test server.
 * @param {string} what
 * @param {[any, any]} pair
 */
function echoOf(what, pair) {
  const [res, err] = pair;
  assert.ok(!err && res, what + ": " + say(res, err));
  return JSON.parse(res.body);
}

// ---- 1. The camera itself is never called (err code 2), in every spelling ----
test("refusals: the camera itself is never called (err 2)", () => {
  for (const url of [
    "http://localhost:2719/api/info",
    "http://LOCALHOST:2719/",
    "http://localhost.:2719/",
    "http://app.localhost:2719/",
    "http://user:pass@localhost:2719/",
    "http://127.0.0.1:2719/api/info",
    "http://127.0.0.12/axis-cgi/param.cgi?action=list&group=Brand",
    "http://127.255.255.254/",
    "http://0.0.0.0:2719/",
    "http://169.254.1.1/",
    "http://[::1]:2719/",
    "http://[::]:2719/",
    "http://[::ffff:127.0.0.1]:2719/",
    "http://[::ffff:7f00:c]/",
    "http://[fe80::1]/",
    "https://127.0.0.1/",
  ]) {
    refused("get " + url, http.get(url), 2);
  }
  const [, err] = http.get("http://127.0.0.12/");
  assert.ok(!!err && err.message.includes("vapix"), "the message names the vapix package, got " + (err && err.message));
  refused("post to localhost", http.post("http://localhost:2719/api/run?file=x.js", "{}", "application/json"), 2);
  refused("request to 127.0.0.12", http.request({ url: "http://127.0.0.12/axis-cgi/pwdgrp.cgi?action=get", method: "GET" }), 2);
  refused("getBytes of 127.0.0.1", http.getBytes("http://127.0.0.1:2719/"), 2);
  refused("requestBytes of localhost", http.requestBytes({ url: "http://localhost:2719/" }), 2);
});

// ---- 2. Only http and https, and well-formed requests (err code 1) ----
test("refusals: only http and https, and well-formed requests (err 1), bodies over 4 MB (err 7)", () => {
  for (const url of ["ftp://example.com/", "file:///etc/passwd", "gopher://example.com/", "example.com", "//example.com/", "http://", "http:///path", "http://exa mple.com/", "http://example.com/\r\nX: 1", "http://example.com\\@127.0.0.1/", "http://example.com:0/", "http://example.com:99999/", "http://[::1/", "http://ex%61mple.com/", "http://bücher.example/"]) {
    refused("get " + JSON.stringify(url), http.get(url), 1);
  }
  refused("method TRACE", http.request({ url: "http://example.com/", method: "TRACE" }), 1);
  refused("method with a line break", http.request({ url: "http://example.com/", method: "GET / HTTP/1.1\r\nX: 1" }), 1);
  refused("GET with a body", http.request({ url: "http://example.com/", body: "x" }), 1);
  refused("header value with a line break", http.get("http://example.com/", { "X-A": "a\r\nX-B: b" }), 1);
  refused("header name with a colon", http.get("http://example.com/", { "X-A: b": "c" }), 1);
  refused("header name with a space", http.get("http://example.com/", { "X A": "c" }), 1);
  refused("header Content-Length", http.post("http://example.com/", "x", "text/plain", { "Content-Length": "1" }), 1);
  refused("content type with a line break", http.post("http://example.com/", "x", "text/plain\r\nX: 1"), 1);
  refused("a header of 9 KB", http.get("http://example.com/", { "X-Long": "a".repeat(9 * 1024) }), 1);
  /** @type {Record<string, string>} */
  const many = {};
  for (let i = 0; i < 33; i++) many["X-H" + i] = "v";
  refused("33 headers", http.get("http://example.com/", many), 1);
  refused("timeoutMs above 300000", http.request({ url: "http://example.com/", timeoutMs: 300001 }), 1);
  refused("a body of 4 MB + 1 byte (bytes)", http.post("http://example.com/", new Uint8Array(4 * 1024 * 1024 + 1), "application/octet-stream"), 7);
  refused("a body of 4 MB + 1 byte (text)", http.request({ url: "http://example.com/", method: "PUT", body: "a".repeat(4 * 1024 * 1024 + 1) }), 7);
});

// ---- 3. A wrong argument type is a script bug: TypeError ----
test("a wrong argument type throws a TypeError", () => {
  /** @type {any} The package without its types: every call below is wrong on purpose. */
  const h = http;
  throwsTypeError("get(42)", () => h.get(42));
  throwsTypeError('get(url, "text")', () => h.get("http://example.com/", "Accept: x"));
  throwsTypeError("get(url, { a: 1 })", () => h.get("http://example.com/", { a: 1 }));
  throwsTypeError("getBytes()", () => h.getBytes());
  throwsTypeError("post(url, 42, type)", () => h.post("http://example.com/", 42, "text/plain"));
  throwsTypeError("post(url, body) without a content type", () => h.post("http://example.com/", "x"));
  throwsTypeError("post(url, [1, 2], type)", () => h.post("http://example.com/", [1, 2], "text/plain"));
  throwsTypeError('request("url")', () => h.request("http://example.com/"));
  throwsTypeError("request({})", () => h.request({}));
  throwsTypeError("request({ url, timeout }): not an option", () => h.request({ url: "http://example.com/", timeout: 5 }));
  throwsTypeError('request({ url, timeoutMs: "5" })', () => h.request({ url: "http://example.com/", timeoutMs: "5" }));
  throwsTypeError("request({ url, insecure: 1 })", () => h.request({ url: "http://example.com/", insecure: 1 }));
  throwsTypeError("request({ url, body: {} })", () => h.request({ url: "http://example.com/", method: "POST", body: {} }));
  throwsTypeError("requestBytes(null)", () => h.requestBytes(null));
});

// ---- 4. With the test server ----
const [probe, probeErr] = http.request({ url: SERVER + "/echo?probe=1", timeoutMs: 5000 });
/** @type {any} */
let probed = null;
if (!probeErr && probe.status === 200) probed = JSON.parse(probe.body);
const standIn = !!probed && probed.standIn === true;
const server = !!probed && !standIn;
if (standIn) {
  test("the stand-in on a PC: canned answers", () => {
    assert.ok(probed.method === "GET" && probed.url === SERVER + "/echo?probe=1", "the stand-in echoes the request, got " + (probe && probe.body));
    const [res, err] = http.post(SERVER + "/status/418", "hello", "text/plain", { "X-Test": "1" });
    assert.noError(err, "stand-in post");
    const echo = echoOf("stand-in post", [res, err]);
    assert.ok(res.status === 418 && echo.method === "POST" && echo.body === "hello" && echo.headers["x-test"] === "1" && echo.headers["content-type"] === "text/plain", "stand-in post, got " + res.body);
    const [bin, binErr] = http.getBytes(SERVER + "/echo");
    assert.ok(!binErr && bin.bytes instanceof Uint8Array && bin.bytes.length > 0 && /** @type {any} */ (bin).body === undefined, "stand-in getBytes: " + say(bin, binErr));
  });
} else if (!server) {
  log.warn("NOTE the test server at " + SERVER + " did not answer (" + say(probe, probeErr) + "): the tests that need it are skipped");
} else {
  const camera = probed.remote.replace(/^::ffff:/, "");
  log.info("--- test server reached, it sees the camera as " + camera);

  test("get: any answer is a value", () => {
    const [res, err] = http.get(SERVER + "/echo?a=1", { "X-Test": "hello", Accept: "application/json" });
    assert.noError(err, "get");
    const echo = echoOf("get", [res, err]);
    assert.ok(res.status === 200 && echo.method === "GET" && echo.url === "/echo?a=1" && echo.headers["x-test"] === "hello", "get, got " + res.body);
    assert.ok(res.url === SERVER + "/echo?a=1" && res.headers["content-type"] === "application/json", "response: url, headers in lower case, got " + JSON.stringify(res.headers));
    assert.equal(res.headers["x-dup"], "one, two", "response: a repeated header is joined");
    assert.ok(Object.isFrozen(res) && Object.isFrozen(res.headers), "response is frozen");
    assert.ok(/^MicroServices\/\d+\.\d+\.\d+$/.test(echo.headers["user-agent"]), "User-Agent is MicroServices/<version>, got " + echo.headers["user-agent"]);
    assert.ok(!("authorization" in echo.headers) && !("cookie" in echo.headers) && !("expect" in echo.headers), "nothing of the host is sent (no Authorization, Cookie, Expect), got " + Object.keys(echo.headers).join(" "));
    for (const status of [204, 400, 404, 500, 503]) {
      const [r, e] = http.get(SERVER + "/status/" + status);
      assert.ok(!e && r.status === status && r.body === (status === 204 ? "" : "status " + status), "status " + status + " is a value: " + say(r, e));
    }
    // No cookie is kept: /echo set one in the calls above.
    assert.ok(!("cookie" in echoOf("get after a cookie was set", http.get(SERVER + "/echo")).headers), "no cookie is kept between calls");
  });

  test("post: text and bytes", () => {
    const echo = echoOf("post text", http.post(SERVER + "/echo", JSON.stringify({ text: "Grüße" }), "application/json", { "X-Hook": "1" }));
    assert.ok(echo.method === "POST" && echo.headers["content-type"] === "application/json" && echo.headers["x-hook"] === "1" && JSON.parse(echo.body).text === "Grüße", "post text, got " + JSON.stringify(echo));
    const data = new Uint8Array(1024 * 1024);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 251;
      sum = (sum + data[i]) % 65536;
    }
    const big = echoOf("post 1 MB of bytes", http.post(SERVER + "/echo", data, "image/jpeg"));
    assert.ok(big.bodyLength === data.length && big.bodySum === sum && big.headers["content-type"] === "image/jpeg", "post 1 MB of bytes, got " + big.bodyLength + " bytes, sum " + big.bodySum + " / " + sum);
    const limit = echoOf("post 4 MB of bytes (the limit)", http.post(SERVER + "/echo", new Uint8Array(4 * 1024 * 1024), "application/octet-stream"));
    assert.equal(limit.bodyLength, 4 * 1024 * 1024, "post 4 MB of bytes (the limit)");
  });

  test("request: methods, default content types, HEAD", () => {
    for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS", "put"]) {
      const echo = echoOf("request " + method + " with a body", http.request({ method, url: SERVER + "/echo", body: "b-" + method }));
      assert.ok(echo.method === method.toUpperCase() && echo.body === "b-" + method && echo.headers["content-type"] === "text/plain; charset=utf-8", "request " + method + " with a body, got " + JSON.stringify(echo));
    }
    const del = echoOf("request DELETE without a body", http.request({ method: "DELETE", url: SERVER + "/echo" }));
    assert.ok(del.method === "DELETE" && del.bodyLength === 0, "request DELETE without a body");
    const post = echoOf("request POST without a body", http.request({ method: "POST", url: SERVER + "/echo" }));
    assert.ok(post.method === "POST" && post.bodyLength === 0, "request POST without a body");
    const bytes = echoOf("request POST with bytes", http.request({ method: "POST", url: SERVER + "/echo", body: new Uint8Array([1, 2, 3]) }));
    assert.equal(bytes.headers["content-type"], "application/octet-stream", "bytes without a content type are application/octet-stream");
    const [res4, err4] = http.request({ method: "HEAD", url: SERVER + "/echo" });
    assert.ok(!err4 && res4.status === 200 && res4.body === "" && res4.headers["content-type"] === "application/json", "request HEAD: " + say(res4, err4));
    const own = echoOf("own User-Agent", http.request({ url: SERVER + "/echo", headers: { "User-Agent": "my-script", "X-Empty": "" } }));
    assert.ok(own.headers["user-agent"] === "my-script" && own.headers["x-empty"] === "", "own User-Agent, empty header value");
  });

  test("bytes: getBytes, requestBytes", () => {
    const [res, err] = http.getBytes(SERVER + "/binary");
    assert.noError(err, "getBytes");
    let ok = res.status === 200 && res.bytes instanceof Uint8Array && res.bytes.length === 256;
    for (let i = 0; ok && i < 256; i++) ok = res.bytes[i] === i;
    assert.ok(ok && res.headers["content-type"] === "image/x-test" && /** @type {any} */ (res).body === undefined, "getBytes: 256 bytes arrive unchanged: " + say(res, err));
    const [text, textErr] = http.get(SERVER + "/binary");
    assert.ok(!textErr && typeof text.body === "string" && text.body.includes("�"), "get of binary data is text with replacement characters: " + say(text, textErr));
    const [res2, err2] = http.requestBytes({ method: "POST", url: SERVER + "/echo", body: res.bytes.subarray(10, 20) });
    assert.ok(!err2 && JSON.parse(String.fromCharCode(...res2.bytes)).bodyLength === 10, "requestBytes, body is a part of a Uint8Array: " + say(res2, err2));
  });

  test("size limits of the answer", () => {
    const n = 4 * 1024 * 1024;
    const [res, err] = http.getBytes(SERVER + "/bytes?n=" + n);
    assert.ok(!err && res.bytes.length === n && res.bytes[n - 1] === (n - 1) % 251, "an answer of 4 MB (the limit): " + (err ? say(res, err) : res.bytes.length + " bytes"));
    refused("an answer of 5 MB", http.get(SERVER + "/bytes?n=" + 5 * 1024 * 1024), 7);
    refused("an answer of 5 MB without Content-Length", http.getBytes(SERVER + "/bytes?chunked=1&n=" + 5 * 1024 * 1024), 7);
    refused("an answer with 150 header lines", http.get(SERVER + "/many-headers"), 7);
  });

  test("redirects", () => {
    const [res, err] = http.get(SERVER + "/redirect/5");
    assert.ok(!err && res.status === 200 && res.url === SERVER + "/echo?end=1", "5 redirects are followed: " + say(res, err) + (res ? " " + res.url : ""));
    refused("6 redirects are too many", http.get(SERVER + "/redirect/6"), 9);
    refused("a redirect to ftp", http.get(SERVER + "/redirect-ftp"), 9);
    for (const [status, method] of /** @type {[number, string][]} */ ([[301, "GET"], [302, "GET"], [303, "GET"], [307, "POST"], [308, "POST"]])) {
      const echo = echoOf("post, redirect " + status, http.post(SERVER + "/redirect-with/" + status, "the body", "text/plain"));
      assert.ok(echo.method === method && echo.bodyLength === (method === "POST" ? 8 : 0), "post, redirect " + status + " goes on as " + method + ", got " + echo.method);
    }
    const [r, e] = http.get(SERVER + "/redirect-other-origin", { Authorization: "Bearer secret", Cookie: "a=b", "X-Keep": "1" });
    assert.noError(e, "a redirect to another origin");
    const echo = echoOf("a redirect to another origin", [r, e]);
    assert.ok(r.url === OTHER + "/echo?origin=other" && !("authorization" in echo.headers) && !("cookie" in echo.headers) && echo.headers["x-keep"] === "1", "a redirect to another origin gets no Authorization and no Cookie");
    const same = echoOf("a redirect on the same origin", http.get(SERVER + "/redirect/1", { Authorization: "Bearer secret" }));
    assert.equal(same.headers.authorization, "Bearer secret", "a redirect on the same origin keeps Authorization");
  });

  // Redirects to the camera itself are refused like a direct call.
  test("refusals: redirects to the camera itself, and its own address", () => {
    refused("redirect to http://127.0.0.1:2719/", http.get(SERVER + "/redirect-loopback"), 2);
    refused("redirect to http://localhost:2719/", http.get(SERVER + "/redirect-localhost"), 2);
    refused("redirect to http://127.0.0.12/ (VAPIX)", http.get(SERVER + "/redirect-vapix"), 2);
    refused("redirect to http://[::ffff:127.0.0.1]:2719/", http.get(SERVER + "/redirect-to?url=" + encodeURIComponent("http://[::ffff:127.0.0.1]:2719/")), 2);
    refused("post, redirect to the VAPIX address", http.post(SERVER + "/redirect-to?url=" + encodeURIComponent("http://127.0.0.12/axis-cgi/param.cgi"), "action=list", "application/x-www-form-urlencoded"), 2);
    // The camera's own network address.
    refused("get of the camera's own address http://" + camera + "/", http.get("http://" + camera + "/axis-cgi/basicdeviceinfo.cgi"), 2);
    refused("https of the camera's own address", http.request({ url: "https://" + camera + "/", insecure: true }), 2);
    refused("redirect to the camera's own address", http.get(SERVER + "/redirect-to?url=" + encodeURIComponent("http://" + camera + "/local/microservices/api/info")), 2);
    // Addresses that only a name lookup turns into loopback (the C library reads these as 127.0.0.1).
    for (const url of ["http://2130706433:2719/", "http://0x7f.0.0.1:2719/", "http://127.1:2719/", "http://0177.0.0.1:2719/"]) {
      refused("get " + url, http.get(url), 2);
    }
  });

  test("timeout, and no connection", () => {
    const t0 = Date.now();
    const [res, err] = http.request({ url: SERVER + "/slow?ms=5000", timeoutMs: 700 });
    const ms = Date.now() - t0;
    assert.ok(res === null && !!err && err.code === 6 && ms >= 600 && ms < 1500, "timeoutMs 700 ends a slow answer: " + say(res, err) + " after " + ms + " ms");
    const [res2, err2] = http.request({ url: "http://" + HOST + ":28799/", timeoutMs: 3000 });
    assert.ok(res2 === null && !!err2 && (err2.code === 4 || err2.code === 6), "a closed port is err 4 (or 6): " + say(res2, err2));
  });

  // https with a self-signed certificate.
  const [tls, tlsErr] = http.get(TLS + "/echo");
  if (tlsErr && tlsErr.code === 4) log.warn("NOTE no https test server at " + TLS + " (" + tlsErr.message + "): start tests/http-server.mjs with a key and a certificate");
  else {
    test("https with a self-signed certificate", () => {
      assert.ok(tls === null && !!tlsErr && tlsErr.code === 5 && tlsErr.message.includes("insecure"), "https, self-signed certificate: err 5: " + say(tls, tlsErr));
      const [res2, err2] = http.request({ url: TLS + "/echo", insecure: true });
      assert.ok(!err2 && res2.status === 200 && JSON.parse(res2.body).method === "GET", "https, self-signed certificate, insecure: true: " + say(res2, err2));
      const [res3, err3] = http.request({ url: TLS + "/echo", insecure: false });
      assert.ok(res3 === null && !!err3 && err3.code === 5, "insecure: false still checks: " + say(res3, err3));
    });
  }

  // ---- Logins: basic and digest, answered by the camera ----
  /** What the server counted since the last call: requests and challenges (401 answers). */
  const counted = () => echoOf("stats", http.get(SERVER + "/auth/stats?reset=1"));
  /**
   * @param {string} path
   * @param {{ user: string, password: string, type?: string }} auth
   * @param {Partial<http.Options>} [more]
   */
  const withLogin = (path, auth, more) => http.request({ url: SERVER + path, auth, ...more });
  const RIGHT = { user: "test", password: 'se"cret' };

  test("auth: digest with MD5, SHA-256, a session key, and the old form without qop", () => {
    for (const query of ["algorithm=MD5", "algorithm=SHA-256", "algorithm=MD5-sess", "algorithm=SHA-256-sess", "qop=0", "named=0", "qop=0&named=0"]) {
      const [res, err] = withLogin("/auth/digest?" + query, RIGHT);
      assert.ok(!err && res.status === 200 && JSON.parse(res.body).user === "test", query + ": " + say(res, err));
    }
  });

  test("auth: the login is kept, so only the first call takes two requests", () => {
    counted();
    for (let i = 1; i <= 4; i++) {
      const [res, err] = withLogin("/auth/digest?kept=1", RIGHT);
      assert.ok(!err && res.status === 200, "call " + i + ": " + say(res, err));
      assert.equal(parseInt(JSON.parse(res.body).nc, 16), i, "the count of the nonce");
    }
    const n = counted();
    assert.equal(n.challenges, 1, "one challenge for four calls");
    assert.equal(n.requests, 6, "four calls, one challenge, one stats request");
  });

  test("auth: a nonce that got too old (stale) is replaced without an error", () => {
    counted();
    for (let i = 1; i <= 5; i++) {
      const [res, err] = withLogin("/auth/digest?uses=2&stale=1", RIGHT);
      assert.ok(!err && res.status === 200, "call " + i + ": " + say(res, err));
    }
    assert.equal(counted().challenges, 3, "a new nonce after every two calls");
  });

  test("auth: a POST with a body logs in too, and the body arrives", () => {
    const [res, err] = withLogin("/auth/digest?post=1", RIGHT, { method: "POST", body: "x".repeat(5000) });
    assert.ok(!err && res.status === 200, say(res, err));
    const answer = JSON.parse(res.body);
    assert.equal(answer.method, "POST");
    assert.equal(answer.bodyLength, 5000);
  });

  test("auth: a wrong password is status 401, not an err, and is not tried again and again", () => {
    counted();
    const [res, err] = withLogin("/auth/digest?wrong=1", { user: "test", password: "wrong" });
    assert.ok(!err && res.status === 401, say(res, err));
    assert.equal(counted().requests, 3, "the question, one try, the stats request");
    const [again, err2] = withLogin("/auth/digest?wrong=1", RIGHT);
    assert.ok(!err2 && again.status === 200, "the right password works after a wrong one: " + say(again, err2));
  });

  test("auth: basic, and auto takes the strongest the server offers", () => {
    const basic = { user: "test", password: "secret" };
    counted();
    let [res, err] = withLogin("/auth/basic", { ...basic, type: "basic" });
    assert.ok(!err && res.status === 200, "basic: " + say(res, err));
    assert.equal(counted().requests, 2, "basic is sent with the first request");
    [res, err] = withLogin("/auth/basic?auto=1", basic);
    assert.ok(!err && res.status === 200 && JSON.parse(res.body).basic === true, "auto, basic only: " + say(res, err));
    [res, err] = withLogin("/auth/basic?digest=1", { ...basic, user: "test2", type: "digest" });
    assert.ok(!err && res.status === 401, "digest only never sends the password to a basic server: " + say(res, err));
    [res, err] = withLogin("/auth/both", RIGHT);
    assert.ok(!err && res.status === 200 && JSON.parse(res.body).user === "test", "auto with basic, MD5 and SHA-256 on offer: " + say(res, err));
  });

  test("auth: the login does not travel to another host with a redirect", () => {
    const seen = echoOf("redirect", withLogin("/auth/redirect", { user: "test", password: "secret", type: "basic" }));
    assert.equal(seen.headers.authorization, undefined, "no Authorization at the other origin");
  });

  test("auth: wrong options", () => {
    refused("a type that does not exist", withLogin("/echo", { ...RIGHT, type: "ntlm" }), 1);
    refused("an empty user", withLogin("/echo", { user: "", password: "x" }), 1);
    refused("auth and an Authorization header", withLogin("/echo", RIGHT, { headers: { Authorization: "Bearer x" } }), 1);
    throwsTypeError("auth without a password", () => http.request({ url: SERVER + "/echo", auth: /** @type {any} */ ({ user: "a" }) }));
    throwsTypeError("an unknown key in auth", () => http.request({ url: SERVER + "/echo", auth: /** @type {any} */ ({ user: "a", password: "b", pass: "c" }) }));
  });
}

// ---- 5. The internet, if the camera has it ----
if (!standIn) {
  log.info("--- internet");
  const [res, err] = http.request({ url: "https://example.com/", timeoutMs: 15000 });
  if (err && (err.code === 3 || err.code === 4 || err.code === 6)) {
    log.warn("NOTE the camera does not reach https://example.com/ (" + say(res, err) + "): the internet tests are skipped");
  } else {
    test("the internet: trusted authorities, names that resolve to 127.0.0.1", () => {
      assert.ok(!err && res.status === 200 && res.body.includes("Example Domain"), "https://example.com/ with the camera's trusted authorities: " + say(res, err) + (res ? ", " + res.body.length + " characters, " + res.headers["content-type"] : ""));
      // Public names that resolve to 127.0.0.1: the check is on the address, not on the name.
      for (const url of ["http://localtest.me:2719/api/info", "http://127.0.0.1.nip.io:2719/api/info"]) {
        const [r, e] = http.request({ url, timeoutMs: 10000 });
        if (e && e.code === 3) log.warn("NOTE " + url + ": the name was not found (" + e.message + ")");
        else refused("a name that resolves to 127.0.0.1: " + url, [r, e], 2);
      }
      refused("a name that does not exist", http.request({ url: "http://no-such-host.invalid/", timeoutMs: 10000 }), 3);
    });
  }
}

const result = summary();
if (!server && !standIn) log.info("(without the test server)");
if (result.failed) throw new Error("http test failed");
