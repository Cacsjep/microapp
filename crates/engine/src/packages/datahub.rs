//! datahub: topics of the Device Data Hub. Script side of wit/deps/datahub/datahub.wit.

use super::{answer, Package};
use crate::host::datahub::hub;
use rquickjs::{Ctx, Function, Object, Value};

pub const PACKAGE: Package = Package { name: "datahub", install, glue: include_str!("datahub.js") };

/// A number from the script as an unsigned integer: fractions are cut, out of range is clamped.
fn whole(n: f64) -> u32 {
    n.clamp(0.0, u32::MAX as f64) as u32
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    let error = |e: hub::Error| (e.code, e.message);
    host.set("datahubTopics", Function::new(ctx.clone(), move |ctx: Ctx<'js>| answer(ctx, hub::topics().map_err(error)))?)?;
    host.set("datahubDescribe", Function::new(ctx.clone(), move |ctx: Ctx<'js>, topic: String| answer(ctx, hub::describe(&topic).map_err(error)))?)?;
    host.set("datahubSubscribe", Function::new(ctx.clone(), move |ctx: Ctx<'js>, topic: String| answer(ctx, hub::subscribe(&topic).map_err(error)))?)?;
    host.set(
        "datahubWait",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, sub: f64, ms: f64| {
            // No message in time is `null`, not an error.
            let value = match hub::wait(whole(sub), whole(ms)) {
                Ok(Some(m)) => {
                    let o = Object::new(ctx.clone())?;
                    o.set("topic", m.topic)?;
                    o.set("data", m.data)?;
                    o.set("time", m.time)?;
                    o.set("dropped", m.dropped)?;
                    o.into_value()
                }
                Ok(None) => Value::new_null(ctx.clone()),
                Err(e) => return answer::<Value>(ctx, Err(error(e))),
            };
            answer(ctx, Ok(value))
        })?,
    )?;
    host.set(
        "datahubUnsubscribe",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, sub: f64| answer(ctx, hub::unsubscribe(whole(sub)).map(|()| true).map_err(error)))?,
    )?;
    host.set("datahubWriter", Function::new(ctx.clone(), move |ctx: Ctx<'js>, topic: String| answer(ctx, hub::writer(&topic).map_err(error)))?)?;
    host.set(
        "datahubPublish",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, writer: f64, data: String| answer(ctx, hub::publish(whole(writer), &data).map(|()| true).map_err(error)))?,
    )?;
    host.set(
        "datahubClose",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, writer: f64| answer(ctx, hub::close(whole(writer)).map(|()| true).map_err(error)))?,
    )?;
    Ok(())
}
