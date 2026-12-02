//! param: device and app parameters. Script side of wit/deps/param/param.wit.

use super::{answer, Package};
use crate::host::param::params;
use rquickjs::{Ctx, Function, Object};

pub const PACKAGE: Package = Package { name: "param", install, glue: include_str!("param.js") };

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    let error = |e: params::Error| (e.code, e.message);
    host.set("paramGet", Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String| answer(ctx, params::get(&name).map_err(error)))?)?;
    host.set(
        "paramSet",
        // A call without a value answers `true`, so the glue always has something at index 1.
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String, value: String| answer(ctx, params::set(&name, &value).map(|()| true).map_err(error)))?,
    )?;
    Ok(())
}
