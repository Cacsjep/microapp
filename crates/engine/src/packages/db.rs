//! db: local SQLite databases. Script side of wit/deps/db/db.wit.

use super::{answer, bytes, take_bytes, Package};
use crate::host::db::sqlite;
use rquickjs::{Array, Ctx, Function, Object, Value};

pub const PACKAGE: Package = Package { name: "db", install, glue: include_str!("db.js") };

fn error(e: sqlite::Error) -> (u32, String) {
    (e.code, e.message)
}

/// The values of the placeholders, or nothing for null. The glue has checked the type of each.
fn params<'js>(value: &Value<'js>) -> rquickjs::Result<Option<Vec<sqlite::Value>>> {
    let Some(array) = value.as_array() else { return Ok(None) };
    let mut list = Vec::with_capacity(array.len());
    for item in array.iter::<Value>() {
        let item = item?;
        list.push(if let Some(text) = item.as_string() {
            sqlite::Value::Text(text.to_string()?)
        } else if let Some(number) = item.as_number() {
            sqlite::Value::Number(number)
        } else if let Some(data) = item.as_object().and_then(|o| o.as_typed_array::<u8>()) {
            sqlite::Value::Bytes(take_bytes(data))
        } else {
            sqlite::Value::Nothing
        });
    }
    Ok(Some(list))
}

/// The rows of a result as an array of objects with the column names as keys.
fn rows<'js>(ctx: &Ctx<'js>, list: Vec<sqlite::Row>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx.clone())?;
    for (i, row) in list.into_iter().enumerate() {
        let o = Object::new(ctx.clone())?;
        for (name, value) in row {
            match value {
                sqlite::Value::Text(text) => o.set(name, text)?,
                sqlite::Value::Number(number) => o.set(name, number)?,
                sqlite::Value::Bytes(data) => o.set(name, bytes(ctx.clone(), data)?)?,
                sqlite::Value::Nothing => o.set(name, Value::new_null(ctx.clone()))?,
            }
        }
        a.set(i, o)?;
    }
    Ok(a)
}

fn install<'js>(ctx: &Ctx<'js>, host: &Object<'js>) -> rquickjs::Result<()> {
    // A call without a value answers `true`, so the glue always has something at index 1.
    host.set("dbOpen", Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String| answer(ctx, sqlite::open(&name).map(|()| true).map_err(error)))?)?;
    host.set(
        "dbExec",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String, sql: String, p: Value<'js>| -> rquickjs::Result<Array<'js>> {
            let p = params(&p)?;
            match sqlite::exec(&name, &sql, p.as_deref()) {
                Ok(done) => {
                    let o = Object::new(ctx.clone())?;
                    o.set("changes", done.changes)?;
                    o.set("lastId", done.last_id)?;
                    answer(ctx, Ok(o))
                }
                Err(e) => answer::<Object>(ctx, Err(error(e))),
            }
        })?,
    )?;
    host.set(
        "dbQuery",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String, sql: String, p: Value<'js>| -> rquickjs::Result<Array<'js>> {
            let p = params(&p)?;
            match sqlite::query(&name, &sql, p.as_deref()) {
                Ok(list) => {
                    let list = rows(&ctx, list)?;
                    answer(ctx, Ok(list))
                }
                Err(e) => answer::<Array>(ctx, Err(error(e))),
            }
        })?,
    )?;
    host.set("dbClose", Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String| answer(ctx, sqlite::close(&name).map(|()| true).map_err(error)))?)?;
    host.set(
        "dbList",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| -> rquickjs::Result<Array<'js>> {
            match sqlite::list() {
                Ok(list) => {
                    let a = Array::new(ctx.clone())?;
                    for (i, database) in list.into_iter().enumerate() {
                        let o = Object::new(ctx.clone())?;
                        o.set("name", database.name)?;
                        o.set("size", database.size)?;
                        a.set(i, o)?;
                    }
                    answer(ctx, Ok(a))
                }
                Err(e) => answer::<Array>(ctx, Err(error(e))),
            }
        })?,
    )?;
    host.set("dbRemove", Function::new(ctx.clone(), move |ctx: Ctx<'js>, name: String| answer(ctx, sqlite::remove(&name).map(|()| true).map_err(error)))?)?;
    Ok(())
}
