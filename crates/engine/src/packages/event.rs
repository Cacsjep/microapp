//! event: events of the device. Script side of wit/deps/event/event.wit.

use super::{answer, Package};
use crate::host::event::events;
use rquickjs::{Array, Ctx, Function, Object, Value};

pub const PACKAGE: Package = Package { name: "event", install, glue: include_str!("event.js") };

type Values = Vec<(String, Option<events::Value>)>;

/// The keys and values of a script object. The glue has checked the types of the values.
fn values<'js>(object: &Object<'js>) -> rquickjs::Result<Values> {
    let mut list = Vec::new();
    for property in object.props::<String, Value>() {
        let (key, v) = property?;
        let value = if let Some(flag) = v.as_bool() {
            Some(events::Value::Flag(flag))
        } else if let Some(number) = v.as_number() {
            Some(events::Value::Number(number))
        } else if let Some(text) = v.as_string() {
            Some(events::Value::Text(text.to_string()?))
        } else {
            None
        };
        list.push((key, value));
    }
    Ok(list)
}

/// A received event as a script object, or null when none came.
fn event<'js>(ctx: &Ctx<'js>, event: Option<events::Event>) -> rquickjs::Result<Value<'js>> {
    let Some(event) = event else { return Ok(Value::new_null(ctx.clone())) };
    let values = Object::new(ctx.clone())?;
    for (key, value) in event.values {
        match value {
            Some(events::Value::Text(text)) => values.set(key, text)?,
            Some(events::Value::Number(number)) => values.set(key, number)?,
            Some(events::Value::Flag(flag)) => values.set(key, flag)?,
            None => values.set(key, Value::new_null(ctx.clone()))?,
        }
    }
    let object = Object::new(ctx.clone())?;
    object.set("time", event.time)?;
    object.set("values", values)?;
    Ok(object.into_value())
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    fn error(e: events::Error) -> (u32, String) {
        (e.code, e.message)
    }
    // Ids and times cross as plain numbers. A call without a value answers `true`.
    host.set(
        "eventDeclare",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, v: Object<'js>, stateless: bool| -> rquickjs::Result<Array<'js>> {
            let v = values(&v)?;
            answer(ctx, events::declare(&v, stateless).map(|id| id as f64).map_err(error))
        })?,
    )?;
    host.set(
        "eventSend",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: f64, v: Object<'js>| -> rquickjs::Result<Array<'js>> {
            let v = values(&v)?;
            answer(ctx, events::send(id as u32, &v).map(|()| true).map_err(error))
        })?,
    )?;
    host.set(
        "eventUndeclare",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: f64| answer(ctx, events::undeclare(id as u32).map(|()| true).map_err(error)))?,
    )?;
    host.set(
        "eventSubscribe",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, filter: Object<'js>| -> rquickjs::Result<Array<'js>> {
            let filter = values(&filter)?;
            answer(ctx, events::subscribe(&filter).map(|sub| sub as f64).map_err(error))
        })?,
    )?;
    host.set(
        "eventWait",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, sub: f64, ms: f64| -> rquickjs::Result<Array<'js>> {
            match events::wait(sub as u32, ms as u32) {
                Ok(e) => {
                    let e = event(&ctx, e)?;
                    answer(ctx, Ok(e))
                }
                Err(e) => answer::<Value>(ctx, Err(error(e))),
            }
        })?,
    )?;
    host.set(
        "eventUnsubscribe",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, sub: f64| answer(ctx, events::unsubscribe(sub as u32).map(|()| true).map_err(error)))?,
    )?;
    Ok(())
}
