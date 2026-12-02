//! kv: named values that stay between runs. Script side of wit/deps/kv/kv.wit. The values cross
//! as JSON text; kv.js turns them into script values and back.

use super::{answer, Package};
use crate::host::kv::store;
use rquickjs::{Ctx, Function, Object};

pub const PACKAGE: Package = Package { name: "kv", install, glue: include_str!("kv.js") };

fn error(e: store::Error) -> (u32, String) {
    (e.code, e.message)
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    // A missing key answers `false` in place of the JSON text, which is always a string.
    host.set(
        "kvGet",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, key: String| match store::get(&key) {
            Ok(Some(json)) => answer(ctx, Ok(json)),
            Ok(None) => answer(ctx, Ok(false)),
            Err(e) => answer::<bool>(ctx, Err(error(e))),
        })?,
    )?;
    // A call without a value answers `true`, so the glue always has something at index 1.
    host.set(
        "kvSet",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, key: String, json: String| answer(ctx, store::set(&key, &json).map(|()| true).map_err(error)))?,
    )?;
    host.set("kvRemove", Function::new(ctx.clone(), move |ctx: Ctx<'js>, key: String| answer(ctx, store::remove(&key).map(|()| true).map_err(error)))?)?;
    host.set("kvKeys", Function::new(ctx.clone(), move |ctx: Ctx<'js>| answer(ctx, store::keys().map_err(error)))?)?;
    Ok(())
}
