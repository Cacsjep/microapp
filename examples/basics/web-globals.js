// Things known from browsers that work here too: URL, URLSearchParams, crypto, btoa and atob,
// TextEncoder and TextDecoder, structuredClone.

// Build a query without escaping anything by hand.
const query = new URLSearchParams({ action: "list", group: "Brand.ProdShortName" });
query.append("note", "a b&c");
const url = new URL("/axis-cgi/param.cgi?" + query, "http://192.168.0.90");
log.info(url.href);
log.info("host " + url.host + ", path " + url.pathname + ", group " + url.searchParams.get("group"));

// A random id, from the device's random numbers.
log.info("id " + crypto.randomUUID());

// Base64, for example for a Basic authorization header. btoa takes one character per byte, so
// text with other characters goes through TextEncoder first.
const header = "Basic " + btoa("user:secret");
log.info(header + " is " + atob(header.slice(6)));
const bytes = new TextEncoder().encode("Größe: 5 µm");
const encoded = btoa(String.fromCharCode(...bytes));
const decoded = new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
log.info(encoded + " is " + decoded);

// A deep copy: changing the copy leaves the original alone.
const settings = { name: "door", zones: [{ id: 1, on: true }], since: new Date(0) };
const copy = structuredClone(settings);
copy.zones[0].on = false;
log.info("original " + settings.zones[0].on + ", copy " + copy.zones[0].on);
