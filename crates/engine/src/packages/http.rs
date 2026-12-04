//! http: requests to other hosts. Script side of wit/deps/http/http.wit.

use super::{answer, bytes, take_bytes, Package};
use crate::host::http::client;
use rquickjs::{Array, Ctx, Function, Object, Value};

pub const PACKAGE: Package = Package { name: "http", install, glue: include_str!("http.js") };

type Headers = Vec<(String, String)>;

/// The names and values of a headers object, or nothing for null. The glue has checked that
/// every value is text.
fn headers<'js>(value: &Value<'js>) -> rquickjs::Result<Option<Headers>> {
    let Some(object) = value.as_object() else { return Ok(None) };
    let mut list = Vec::new();
    for property in object.props::<String, String>() {
        list.push(property?);
    }
    Ok(Some(list))
}

/// A body from the script: text, a Uint8Array, or nothing for null. The glue has checked the type.
fn body<'js>(value: &Value<'js>) -> rquickjs::Result<Option<client::Body>> {
    if let Some(text) = value.as_string() {
        return Ok(Some(client::Body::Text(text.to_string()?)));
    }
    match value.as_object().and_then(|o| o.as_typed_array::<u8>()) {
        Some(array) => Ok(Some(client::Body::Bytes(take_bytes(array)))),
        None => Ok(None),
    }
}

/// The options object as the glue built it: every key is there, null when not given.
fn options<'js>(o: &Object<'js>) -> rquickjs::Result<client::Options> {
    Ok(client::Options {
        url: o.get("url")?,
        method: o.get("method")?,
        headers: headers(&o.get("headers")?)?,
        body: body(&o.get("body")?)?,
        timeout_ms: o.get::<_, Option<f64>>("timeoutMs")?.map(|ms| ms.clamp(0.0, u32::MAX as f64) as u32),
        insecure: o.get("insecure")?,
        auth: match o.get::<_, Option<Object>>("auth")? {
            Some(a) => Some(client::Auth { user: a.get("user")?, password: a.get("password")?, type_: a.get("type")? }),
            None => None,
        },
    })
}

/// The body of an answer: text or bytes.
enum Content {
    Text(String),
    Bytes(Vec<u8>),
}

/// An answer as a script object, in the pair the glue expects.
fn response<'js>(ctx: Ctx<'js>, result: Result<(u32, String, Headers, Content), client::Error>) -> rquickjs::Result<Array<'js>> {
    match result {
        Ok((status, url, list, content)) => {
            let headers = Object::new(ctx.clone())?;
            for (name, value) in list {
                headers.set(name, value)?;
            }
            let o = Object::new(ctx.clone())?;
            o.set("status", status)?;
            o.set("url", url)?;
            o.set("headers", headers)?;
            match content {
                Content::Text(text) => o.set("body", text)?,
                Content::Bytes(data) => o.set("bytes", bytes(ctx.clone(), data)?)?,
            }
            answer(ctx, Ok(o))
        }
        Err(e) => answer::<Object>(ctx, Err((e.code, e.message))),
    }
}

fn text(r: client::Response) -> (u32, String, Headers, Content) {
    (r.status, r.url, r.headers, Content::Text(r.body))
}

fn binary(r: client::BytesResponse) -> (u32, String, Headers, Content) {
    (r.status, r.url, r.headers, Content::Bytes(r.bytes))
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    host.set(
        "httpGet",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, url: String, h: Value<'js>, as_bytes: bool| -> rquickjs::Result<Array<'js>> {
            let h = headers(&h)?;
            let result = if as_bytes { client::get_bytes(&url, h.as_deref()).map(binary) } else { client::get(&url, h.as_deref()).map(text) };
            response(ctx, result)
        })?,
    )?;
    host.set(
        "httpPost",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, url: String, b: Value<'js>, content_type: String, h: Value<'js>| -> rquickjs::Result<Array<'js>> {
            let b = body(&b)?.unwrap_or(client::Body::Text(String::new()));
            let h = headers(&h)?;
            response(ctx, client::post(&url, &b, &content_type, h.as_deref()).map(text))
        })?,
    )?;
    host.set(
        "httpRequest",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, o: Object<'js>, as_bytes: bool| -> rquickjs::Result<Array<'js>> {
            let o = options(&o)?;
            let result = if as_bytes { client::request_bytes(&o).map(binary) } else { client::request(&o).map(text) };
            response(ctx, result)
        })?,
    )?;
    Ok(())
}
