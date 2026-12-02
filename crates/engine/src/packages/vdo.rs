//! vdo: the camera's video (channels, snapshots as files, brightness). Script side of
//! wit/deps/vdo/vdo.wit.

use super::{answer, Package};
use crate::host::vdo::video;
use rquickjs::{Array, Ctx, Function, Object};

pub const PACKAGE: Package = Package { name: "vdo", install, glue: include_str!("vdo.js") };

fn error(e: video::Error) -> (u32, String) {
    (e.code, e.message)
}

/// A number of a script as the whole, non-negative number the host expects. Anything else
/// becomes the largest number, which no channel, size or grid has, so the host answers with an
/// error instead of quietly using another value.
fn whole(v: f64) -> u32 {
    if v.fract() == 0.0 && (0.0..u32::MAX as f64).contains(&v) {
        v as u32
    } else {
        u32::MAX
    }
}

/// The glue passes the numbers of a call as one list (it has checked that they are numbers).
fn n(numbers: &[f64], i: usize) -> u32 {
    whole(numbers.get(i).copied().unwrap_or(-1.0))
}

/// The channels as an array of { id, name, width, height, framerate, rotation, resolutions: [{ width, height }] }.
fn channels<'js>(ctx: &Ctx<'js>, list: Vec<video::Channel>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx.clone())?;
    for (i, c) in list.into_iter().enumerate() {
        let o = Object::new(ctx.clone())?;
        o.set("id", c.id)?;
        o.set("name", c.name)?;
        o.set("width", c.width)?;
        o.set("height", c.height)?;
        o.set("framerate", c.framerate)?;
        o.set("rotation", c.rotation)?;
        let sizes = Array::new(ctx.clone())?;
        for (j, s) in c.resolutions.into_iter().enumerate() {
            let size = Object::new(ctx.clone())?;
            size.set("width", s.width)?;
            size.set("height", s.height)?;
            sizes.set(j, size)?;
        }
        o.set("resolutions", sizes)?;
        a.set(i, o)?;
    }
    Ok(a)
}

/// A saved snapshot as { name, size, width, height, type, sequence, time }.
fn picture<'js>(ctx: Ctx<'js>, result: Result<video::Picture, video::Error>) -> rquickjs::Result<Array<'js>> {
    match result {
        Ok(p) => {
            let o = Object::new(ctx.clone())?;
            o.set("name", p.name)?;
            o.set("size", p.size)?;
            o.set("width", p.width)?;
            o.set("height", p.height)?;
            o.set("type", p.type_)?;
            o.set("sequence", p.sequence)?;
            o.set("time", p.time)?;
            answer(ctx, Ok(o))
        }
        Err(e) => answer::<Object>(ctx, Err(error(e))),
    }
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    host.set(
        "vdoChannels",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| match video::channels() {
            Ok(list) => {
                let list = channels(&ctx, list)?;
                answer(ctx, Ok(list))
            }
            Err(e) => answer::<Array>(ctx, Err(error(e))),
        })?,
    )?;
    host.set(
        "vdoSnapshot",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>, name: String| picture(ctx, video::snapshot(n(&v, 0), n(&v, 1), n(&v, 2), &name)))?,
    )?;
    host.set(
        "vdoSnapshotTo",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, disk: String, v: Vec<f64>, name: String| {
            picture(ctx, video::snapshot_to(&disk, n(&v, 0), n(&v, 1), n(&v, 2), &name))
        })?,
    )?;
    host.set(
        "vdoFrame",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, channel: f64| match video::frame(whole(channel)) {
            Ok(f) => {
                let o = Object::new(ctx.clone())?;
                o.set("width", f.width)?;
                o.set("height", f.height)?;
                o.set("size", f.size)?;
                o.set("type", f.type_)?;
                o.set("sequence", f.sequence)?;
                o.set("time", f.time)?;
                o.set("brightness", f.brightness)?;
                answer(ctx, Ok(o))
            }
            Err(e) => answer::<Object>(ctx, Err(error(e))),
        })?,
    )?;
    host.set(
        "vdoGrid",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>| answer(ctx, video::grid(n(&v, 0), n(&v, 1), n(&v, 2)).map_err(error)))?,
    )?;
    Ok(())
}
