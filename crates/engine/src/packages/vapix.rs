//! vapix: the camera's own VAPIX HTTP API. Script side of wit/deps/vapix/vapix.wit.

use super::{answer, bytes, take_bytes, Package};
use crate::host::vapix::http;
use rquickjs::{Array, Ctx, Function, Object, TypedArray};

pub const PACKAGE: Package = Package { name: "vapix", install, glue: include_str!("vapix.js") };

/// The response record as a script object, in the pair the glue expects.
fn response<'js>(ctx: Ctx<'js>, result: Result<http::Response, http::Error>) -> rquickjs::Result<Array<'js>> {
    match result {
        Ok(r) => {
            let o = Object::new(ctx.clone())?;
            o.set("status", r.status)?;
            o.set("contentType", r.content_type)?;
            o.set("body", r.body)?;
            answer(ctx, Ok(o))
        }
        Err(e) => answer::<Object>(ctx, Err((e.code, e.message))),
    }
}

/// The same with the body as a Uint8Array.
fn bytes_response<'js>(ctx: Ctx<'js>, result: Result<http::BytesResponse, http::Error>) -> rquickjs::Result<Array<'js>> {
    match result {
        Ok(r) => {
            let o = Object::new(ctx.clone())?;
            o.set("status", r.status)?;
            o.set("contentType", r.content_type)?;
            o.set("bytes", bytes(ctx.clone(), r.bytes)?)?;
            answer(ctx, Ok(o))
        }
        Err(e) => answer::<Object>(ctx, Err((e.code, e.message))),
    }
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    host.set("vapixGet", Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String| response(ctx, http::get(&path)))?)?;
    host.set(
        "vapixPost",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String, body: String, content_type: String| response(ctx, http::post(&path, &body, &content_type)))?,
    )?;
    host.set(
        "vapixPostBytes",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String, body: TypedArray<'js, u8>, content_type: String| response(ctx, http::post_bytes(&path, &take_bytes(&body), &content_type)))?,
    )?;
    host.set("vapixGetBytes", Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String| bytes_response(ctx, http::get_bytes(&path)))?)?;
    Ok(())
}
