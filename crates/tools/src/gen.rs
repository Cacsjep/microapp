//! The generator: reads the WIT files and writes, for every binding package, what the editor shows
//! about it: `<package>.d.ts` (completion, hover, checks), `<package>.docs.json` (docs panel) and
//! `<package>.version`. The WIT doc comments are the only source, and a function with an
//! incomplete comment fails the build.
//!
//! Doc comment of a function:
//!   first line          one-line summary (required)
//!   further text        description
//!   @param name text    one per parameter (required)
//!   @error text         required when, and only when, the function returns a result with an error
//!   @example code       exactly one (required)
//!   @variadic           the last parameter (a list) is written as separate arguments in a script

use std::fmt::Write as _;
use std::path::Path;
use wit_parser::{Function, Resolve, Type, TypeDefKind};

/// The package of the engine world itself; scripts do not see it.
const ENGINE_PACKAGE: &str = "engine";

pub fn run(wit: &Path, out: &Path) -> Result<(), String> {
    let mut resolve = Resolve::default();
    resolve.push_dir(wit).map_err(|e| format!("{e:?}"))?;
    std::fs::create_dir_all(out).map_err(|e| format!("{}: {e}", out.display()))?;
    let mut problems = Vec::new();
    let mut names = Vec::new();
    for (_, package) in resolve.packages.iter() {
        let name = package.name.name.clone();
        if name == ENGINE_PACKAGE {
            continue;
        }
        let version = package.name.version.as_ref().map(|v| v.to_string()).unwrap_or_default();
        let mut p = Package { name: name.clone(), version, summary: String::new(), types: Vec::new(), functions: Vec::new() };
        for (_, id) in package.interfaces.iter() {
            let interface = &resolve.interfaces[*id];
            let doc = interface.docs.contents.clone().unwrap_or_default();
            if doc.trim().is_empty() {
                problems.push(format!("{name}: the interface has no doc comment"));
            } else if p.summary.is_empty() {
                p.summary = doc.trim().to_string();
            }
            for (type_name, type_id) in interface.types.iter() {
                let def = &resolve.types[*type_id];
                if let TypeDefKind::Record(record) = &def.kind {
                    let fields = record
                        .fields
                        .iter()
                        .map(|f| Field { name: camel(&f.name), ty: ts(&resolve, &f.ty), doc: one_line(f.docs.contents.as_deref()) })
                        .collect();
                    p.types.push(Record { name: pascal(type_name), doc: one_line(def.docs.contents.as_deref()), fields });
                }
            }
            for (_, function) in interface.functions.iter() {
                match describe(&resolve, &name, function) {
                    Ok(f) => p.functions.push(f),
                    Err(mut e) => problems.append(&mut e),
                }
            }
        }
        write(out, &format!("{name}.d.ts"), &p.dts())?;
        write(out, &format!("{name}.docs.json"), &p.docs())?;
        write(out, &format!("{name}.version"), &p.version)?;
        names.push(name);
    }
    if !problems.is_empty() {
        return Err(format!("incomplete doc comments:\n  {}", problems.join("\n  ")));
    }
    names.sort();
    println!("generated bindings and docs for: {}", names.join(", "));
    Ok(())
}

fn write(dir: &Path, name: &str, text: &str) -> Result<(), String> {
    let path = dir.join(name);
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))
}

struct Package {
    name: String,
    version: String,
    summary: String,
    types: Vec<Record>,
    functions: Vec<Func>,
}
struct Record {
    name: String,
    doc: String,
    fields: Vec<Field>,
}
struct Field {
    name: String,
    ty: String,
    doc: String,
}
struct Func {
    /// Name in a script (camelCase).
    name: String,
    summary: String,
    description: String,
    params: Vec<Field>,
    variadic: bool,
    /// TypeScript type of a successful value; None when there is none.
    value: Option<String>,
    /// Name of the error type and the sentence of `@error`, when the call can fail.
    error: Option<(String, String)>,
    example: String,
}

fn describe(resolve: &Resolve, package: &str, function: &Function) -> Result<Func, Vec<String>> {
    let at = format!("{package}.{}", function.name);
    let mut problems = Vec::new();
    let doc = Doc::parse(function.docs.contents.as_deref().unwrap_or(""));
    if doc.summary.is_empty() {
        problems.push(format!("{at}: no one-line summary"));
    }
    let mut params = Vec::new();
    for param in function.params.iter() {
        let (name, ty) = (&param.name, &param.ty);
        match doc.params.iter().find(|(n, _)| n == name) {
            Some((_, text)) if !text.is_empty() => params.push(Field { name: camel(name), ty: ts(resolve, ty), doc: text.clone() }),
            _ => problems.push(format!("{at}: parameter `{name}` has no @param description")),
        }
    }
    for (n, _) in &doc.params {
        if !function.params.iter().any(|p| &p.name == n) {
            problems.push(format!("{at}: @param `{n}` is not a parameter"));
        }
    }
    if doc.variadic {
        let last = function.params.last().map(|p| &p.ty);
        let is_list = matches!(last, Some(Type::Id(id)) if matches!(resolve.types[*id].kind, TypeDefKind::List(_)));
        if !is_list {
            problems.push(format!("{at}: @variadic needs a list as the last parameter"));
        } else if let Some(p) = params.last_mut() {
            p.ty = "unknown".into();
        }
    }
    // A result<value, error> is what makes a call able to fail.
    let (mut value, mut error_type) = (function.result.as_ref().map(|t| ts(resolve, t)), None);
    if let Some(Type::Id(id)) = &function.result {
        if let TypeDefKind::Result(r) = &resolve.types[*id].kind {
            value = r.ok.as_ref().map(|t| ts(resolve, t));
            error_type = Some(r.err.as_ref().map(|t| ts(resolve, t)).unwrap_or_else(|| "null".into()));
        }
    }
    let error = match (error_type, doc.error.is_empty()) {
        (Some(t), false) => Some((t, doc.error.clone())),
        (Some(_), true) => {
            problems.push(format!("{at}: can fail but has no @error"));
            None
        }
        (None, false) => {
            problems.push(format!("{at}: has @error but cannot fail"));
            None
        }
        (None, true) => None,
    };
    match doc.examples.len() {
        1 => {}
        0 => problems.push(format!("{at}: no @example")),
        _ => problems.push(format!("{at}: more than one @example")),
    }
    if !problems.is_empty() {
        return Err(problems);
    }
    Ok(Func {
        name: camel(&function.name),
        summary: doc.summary,
        description: doc.description,
        params,
        variadic: doc.variadic,
        value,
        error,
        example: doc.examples[0].clone(),
    })
}

#[derive(Default)]
struct Doc {
    summary: String,
    description: String,
    params: Vec<(String, String)>,
    error: String,
    examples: Vec<String>,
    variadic: bool,
}

impl Doc {
    fn parse(text: &str) -> Doc {
        enum At {
            Text,
            Param(usize),
            Error,
            Example(usize),
        }
        let mut d = Doc::default();
        let mut at = At::Text;
        let mut paragraphs: Vec<String> = vec![String::new()];
        for line in text.lines() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix('@') {
                let (tag, rest) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
                let rest = rest.trim();
                match tag {
                    "param" => {
                        let (name, text) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
                        d.params.push((name.to_string(), text.trim().to_string()));
                        at = At::Param(d.params.len() - 1);
                    }
                    "error" => {
                        d.error = rest.to_string();
                        at = At::Error;
                    }
                    "example" => {
                        d.examples.push(rest.to_string());
                        at = At::Example(d.examples.len() - 1);
                    }
                    "variadic" => d.variadic = true,
                    _ => {}
                }
                continue;
            }
            match at {
                At::Text if line.is_empty() => paragraphs.push(String::new()),
                At::Text => join(paragraphs.last_mut().unwrap(), line, " "),
                _ if line.is_empty() => {}
                At::Param(i) => join(&mut d.params[i].1, line, " "),
                At::Error => join(&mut d.error, line, " "),
                At::Example(i) => join(&mut d.examples[i], line, "\n"),
            }
        }
        let mut paragraphs = paragraphs.into_iter().filter(|p| !p.is_empty());
        d.summary = paragraphs.next().unwrap_or_default();
        d.description = paragraphs.collect::<Vec<_>>().join("\n\n");
        d
    }
}

fn join(to: &mut String, text: &str, with: &str) {
    if !to.is_empty() {
        to.push_str(with);
    }
    to.push_str(text);
}

impl Func {
    /// The return type as TypeScript, in the Go style of the spec: `[value, err]`, `err` or the value.
    fn returns(&self, ns: bool) -> String {
        match (&self.value, &self.error) {
            (Some(v), Some((e, _))) => format!("[{v}, null] | [null, {e}]"),
            (None, Some((e, _))) => format!("{e} | null"),
            (Some(v), None) => v.clone(),
            (None, None) => if ns { "void".into() } else { String::new() },
        }
    }
    /// The return type as the docs panel words it.
    fn returns_short(&self) -> String {
        match (&self.value, &self.error) {
            (Some(v), Some(_)) => format!("[{v}, err]"),
            (None, Some(_)) => "err".into(),
            (Some(v), None) => v.clone(),
            (None, None) => String::new(),
        }
    }
    fn args(&self) -> String {
        let last = self.params.len().saturating_sub(1);
        self.params
            .iter()
            .enumerate()
            .map(|(i, p)| if self.variadic && i == last { format!("...{}: {}[]", p.name, p.ty) } else { format!("{}: {}", optional(&p.name, &p.ty), p.ty) })
            .collect::<Vec<_>>()
            .join(", ")
    }
    fn returns_doc(&self) -> String {
        match (&self.value, &self.error) {
            (Some(_), Some((_, e))) => format!("The pair `[value, err]`. `err` is `null` on success. On failure the value is `null` and `err` says why: {}", lower_first(e)),
            (None, Some((_, e))) => format!("`null` on success, otherwise an error that says why: {}", lower_first(e)),
            _ => String::new(),
        }
    }
}

impl Package {
    fn dts(&self) -> String {
        let mut s = String::new();
        let _ = writeln!(s, "/** {} */", self.summary.replace("*/", "* /"));
        let _ = writeln!(s, "declare namespace {} {{", self.name);
        for t in &self.types {
            let _ = writeln!(s, "  /** {} */", t.doc);
            let _ = writeln!(s, "  interface {} {{", t.name);
            for f in &t.fields {
                let _ = writeln!(s, "    /** {} */", f.doc);
                let _ = writeln!(s, "    readonly {}: {};", optional(&f.name, &f.ty), f.ty);
            }
            let _ = writeln!(s, "  }}");
        }
        for f in &self.functions {
            let _ = writeln!(s, "  /**");
            let _ = writeln!(s, "   * {}", f.summary);
            if !f.description.is_empty() {
                let _ = writeln!(s, "   *");
                for line in f.description.lines() {
                    let _ = writeln!(s, "   * {line}");
                }
            }
            let _ = writeln!(s, "   *");
            for p in &f.params {
                let _ = writeln!(s, "   * @param {} {}", p.name, p.doc);
            }
            let returns = f.returns_doc();
            if !returns.is_empty() {
                let _ = writeln!(s, "   * @returns {returns}");
            }
            let _ = writeln!(s, "   * @example");
            for line in f.example.lines() {
                let _ = writeln!(s, "   * {line}");
            }
            let _ = writeln!(s, "   */");
            let _ = writeln!(s, "  function {}({}): {};", f.name, f.args(), f.returns(true));
        }
        let _ = writeln!(s, "}}");
        s
    }

    fn docs(&self) -> String {
        let fields = |list: &[Field]| {
            list.iter()
                .map(|f| format!("{{\"name\":{},\"type\":{},\"doc\":{}}}", json(&f.name), json(&f.ty), json(&f.doc)))
                .collect::<Vec<_>>()
                .join(",")
        };
        let types = self
            .types
            .iter()
            .map(|t| format!("{{\"name\":{},\"doc\":{},\"fields\":[{}]}}", json(&t.name), json(&t.doc), fields(&t.fields)))
            .collect::<Vec<_>>()
            .join(",");
        let functions = self
            .functions
            .iter()
            .map(|f| {
                let short = f.returns_short();
                let signature = format!("{}.{}({}){}", self.name, f.name, f.args(), if short.is_empty() { String::new() } else { format!(": {short}") });
                format!(
                    "{{\"id\":{},\"name\":{},\"signature\":{},\"summary\":{},\"description\":{},\"params\":[{}],\"returns\":{},\"returnsDoc\":{},\"error\":{},\"example\":{}}}",
                    json(&format!("{}.{}", self.name, f.name)),
                    json(&f.name),
                    json(&signature),
                    json(&f.summary),
                    json(&f.description),
                    fields(&f.params),
                    json(&short),
                    json(&f.returns_doc()),
                    json(f.error.as_ref().map(|e| e.1.as_str()).unwrap_or("")),
                    json(&f.example),
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        format!(
            "{{\"name\":{},\"version\":{},\"summary\":{},\"types\":[{}],\"functions\":[{}]}}",
            json(&self.name),
            json(&self.version),
            json(&self.summary),
            types,
            functions
        )
    }
}

/// A WIT type as TypeScript.
fn ts(resolve: &Resolve, ty: &Type) -> String {
    match ty {
        Type::Bool => "boolean".into(),
        Type::String | Type::Char => "string".into(),
        Type::U64 | Type::S64 => "bigint".into(),
        Type::Id(id) => {
            let def = &resolve.types[*id];
            match &def.kind {
                TypeDefKind::List(t) => {
                    // A list of bytes is a Uint8Array in a script.
                    if matches!(t, Type::U8) { return "Uint8Array".into(); }
                    // A named list of (text, value) pairs is an object with free keys in a script
                    // (WIT has no map type): `type values = list<tuple<string, T>>`.
                    if let (Some(_), Type::Id(pair)) = (&def.name, t) {
                        if let TypeDefKind::Tuple(p) = &resolve.types[*pair].kind {
                            if p.types.len() == 2 && matches!(p.types[0], Type::String) {
                                return format!("{{ [key: string]: {} }}", ts(resolve, &p.types[1]));
                            }
                        }
                    }
                    let inner = ts(resolve, t);
                    if inner.contains(' ') { format!("({inner})[]") } else { format!("{inner}[]") }
                }
                TypeDefKind::Option(t) => format!("{} | null", ts(resolve, t)),
                TypeDefKind::Type(t) => match &def.name {
                    // `type json = string`: JSON text in WIT, any JSON value in a script (the glue converts).
                    Some(name) if name == "json" && matches!(t, Type::String) => "any".into(),
                    Some(name) if matches!(t, Type::Id(_)) => pascal(name),
                    _ => ts(resolve, t),
                },
                // A variant is one of its payload types in a script: `string | number | boolean`.
                TypeDefKind::Variant(v) => v.cases.iter().map(|c| c.ty.as_ref().map(|t| ts(resolve, t)).unwrap_or_else(|| "null".into())).collect::<Vec<_>>().join(" | "),
                TypeDefKind::Tuple(t) => format!("[{}]", t.types.iter().map(|t| ts(resolve, t)).collect::<Vec<_>>().join(", ")),
                _ => def.name.as_deref().map(pascal).unwrap_or_else(|| "unknown".into()),
            }
        }
        _ => "number".into(),
    }
}

/// A record field or parameter of the type `option<T>` may be left out in a script: `name?: T | null`.
fn optional(name: &str, ty: &str) -> String {
    if ty.ends_with(" | null") { format!("{name}?") } else { name.to_string() }
}

fn one_line(doc: Option<&str>) -> String {
    doc.unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").replace("*/", "* /")
}

fn lower_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_lowercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// kebab-case to camelCase.
fn camel(s: &str) -> String {
    let p = pascal(s);
    lower_first(&p)
}

/// kebab-case to PascalCase.
fn pascal(s: &str) -> String {
    s.split('-')
        .map(|part| {
            let mut c = part.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect()
}

fn json(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
