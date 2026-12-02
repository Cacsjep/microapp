//! files: the user's own files, the ones in the editor's file panel. Script side of
//! wit/deps/files/files.wit.

use super::{answer, bytes, take_bytes, Package};
use crate::host::files::user_files;
use rquickjs::{Array, Ctx, Function, Object, TypedArray};

pub const PACKAGE: Package = Package { name: "files", install, glue: include_str!("files.js") };

fn error(e: user_files::Error) -> (u32, String) {
    (e.code, e.message)
}

/// The files as an array of { path, size, modified }.
fn entries<'js>(ctx: &Ctx<'js>, list: Vec<user_files::Entry>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx.clone())?;
    for (i, e) in list.into_iter().enumerate() {
        let o = Object::new(ctx.clone())?;
        o.set("path", e.path)?;
        o.set("size", e.size)?;
        o.set("modified", e.modified)?;
        a.set(i, o)?;
    }
    Ok(a)
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    host.set("filesRead", Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String| answer(ctx, user_files::read(&path).map_err(error)))?)?;
    // A call without a value answers `true`, so the glue always has something at index 1.
    host.set(
        "filesWrite",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String, text: String| answer(ctx, user_files::write(&path, &text).map(|()| true).map_err(error)))?,
    )?;
    host.set(
        "filesAppend",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String, text: String| answer(ctx, user_files::append(&path, &text).map(|()| true).map_err(error)))?,
    )?;
    host.set(
        "filesList",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, folder: String| match user_files::list(&folder) {
            Ok(list) => {
                let list = entries(&ctx, list)?;
                answer(ctx, Ok(list))
            }
            Err(e) => answer::<Array>(ctx, Err(error(e))),
        })?,
    )?;
    host.set("filesRemove", Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String| answer(ctx, user_files::remove(&path).map(|()| true).map_err(error)))?)?;
    host.set(
        "filesReadBytes",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String| match user_files::read_bytes(&path) {
            Ok(data) => {
                let data = bytes(ctx.clone(), data)?;
                answer(ctx, Ok(data))
            }
            Err(e) => answer::<TypedArray<u8>>(ctx, Err(error(e))),
        })?,
    )?;
    host.set(
        "filesWriteBytes",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, path: String, data: TypedArray<'js, u8>| {
            answer(ctx, user_files::write_bytes(&path, &take_bytes(&data)).map(|()| true).map_err(error))
        })?,
    )?;
    Ok(())
}
