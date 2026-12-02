//! overlay: text, rectangles and lines in the video. Script side of wit/deps/overlay/overlay.wit.

use super::{answer, Package};
use crate::host::overlay::overlays;
use rquickjs::{Ctx, Function, Object};

pub const PACKAGE: Package = Package { name: "overlay", install, glue: include_str!("overlay.js") };

/// The glue passes the numbers of a call as one list (it has checked them), so every native
/// function has few parameters. A missing number counts as 0.
fn n(numbers: &[f64], i: usize) -> f64 {
    numbers.get(i).copied().unwrap_or(0.0)
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    let error = |e: overlays::Error| (e.code, e.message);
    // A call without a value answers `true`, so the glue always has something at index 1.
    let done = move |r: Result<(), overlays::Error>| r.map(|()| true).map_err(error);
    host.set(
        "overlayAdd",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>| answer(ctx, overlays::add(n(&v, 0), n(&v, 1), n(&v, 2) as u32, n(&v, 3) as u32).map_err(error)))?,
    )?;
    host.set(
        "overlayText",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>, text: String, color: String| {
            answer(ctx, done(overlays::text(n(&v, 0) as u32, n(&v, 1), n(&v, 2), &text, n(&v, 3), &color)))
        })?,
    )?;
    host.set(
        "overlayRect",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>, color: String| {
            answer(ctx, done(overlays::rect(n(&v, 0) as u32, n(&v, 1), n(&v, 2), n(&v, 3), n(&v, 4), &color, n(&v, 5))))
        })?,
    )?;
    host.set(
        "overlayLine",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>, color: String| {
            answer(ctx, done(overlays::line(n(&v, 0) as u32, n(&v, 1), n(&v, 2), n(&v, 3), n(&v, 4), &color, n(&v, 5))))
        })?,
    )?;
    host.set("overlayClear", Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: f64| answer(ctx, done(overlays::clear(id as u32))))?)?;
    host.set("overlayShow", Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: f64| answer(ctx, done(overlays::show(id as u32))))?)?;
    host.set(
        "overlayMove",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Vec<f64>| answer(ctx, done(overlays::move_(n(&v, 0) as u32, n(&v, 1), n(&v, 2)))))?,
    )?;
    host.set("overlayRemove", Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: f64| answer(ctx, done(overlays::remove(id as u32))))?)?;
    Ok(())
}
