//! storage: files in the app's folder on the SD card or the network share. Script side of
//! wit/deps/storage/storage.wit.

use super::{answer, bytes, take_bytes, Package};
use crate::host::storage::storages;
use rquickjs::{Array, Ctx, Function, Object, TypedArray};

pub const PACKAGE: Package = Package { name: "storage", install, glue: include_str!("storage.js") };

fn error(e: storages::Error) -> (u32, String) {
    (e.code, e.message)
}

/// The storages as an array of { id, available, writable, full }.
fn disks<'js>(ctx: &Ctx<'js>, list: Vec<storages::Disk>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx.clone())?;
    for (i, d) in list.into_iter().enumerate() {
        let o = Object::new(ctx.clone())?;
        o.set("id", d.id)?;
        o.set("available", d.available)?;
        o.set("writable", d.writable)?;
        o.set("full", d.full)?;
        a.set(i, o)?;
    }
    Ok(a)
}

/// The files as an array of { name, size }.
fn files<'js>(ctx: &Ctx<'js>, list: Vec<storages::File>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx.clone())?;
    for (i, f) in list.into_iter().enumerate() {
        let o = Object::new(ctx.clone())?;
        o.set("name", f.name)?;
        o.set("size", f.size)?;
        a.set(i, o)?;
    }
    Ok(a)
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    host.set(
        "storageDisks",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| match storages::disks() {
            Ok(list) => {
                let list = disks(&ctx, list)?;
                answer(ctx, Ok(list))
            }
            Err(e) => answer::<Array>(ctx, Err(error(e))),
        })?,
    )?;
    // A call without a value answers `true`, so the glue always has something at index 1.
    host.set(
        "storageWrite",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String, text: String| {
            answer(ctx, storages::write(&id, &name, &text).map(|()| true).map_err(error))
        })?,
    )?;
    host.set(
        "storageAppend",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String, text: String| {
            answer(ctx, storages::append(&id, &name, &text).map(|()| true).map_err(error))
        })?,
    )?;
    host.set("storageRead", Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String| answer(ctx, storages::read(&id, &name).map_err(error)))?)?;
    host.set(
        "storageFiles",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String| match storages::files(&id) {
            Ok(list) => {
                let list = files(&ctx, list)?;
                answer(ctx, Ok(list))
            }
            Err(e) => answer::<Array>(ctx, Err(error(e))),
        })?,
    )?;
    host.set(
        "storageRemove",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String| answer(ctx, storages::remove(&id, &name).map(|()| true).map_err(error)))?,
    )?;
    host.set("storageFree", Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String| answer(ctx, storages::free(&id).map_err(error)))?)?;
    host.set(
        "storageReadBytes",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String| match storages::read_bytes(&id, &name) {
            Ok(data) => {
                let data = bytes(ctx.clone(), data)?;
                answer(ctx, Ok(data))
            }
            Err(e) => answer::<TypedArray<u8>>(ctx, Err(error(e))),
        })?,
    )?;
    host.set(
        "storageWriteBytes",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: String, name: String, data: TypedArray<'js, u8>| {
            answer(ctx, storages::write_bytes(&id, &name, &take_bytes(&data)).map(|()| true).map_err(error))
        })?,
    )?;
    Ok(())
}
