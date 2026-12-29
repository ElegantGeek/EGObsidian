//! EGLC 0.17.0 JNI bridge for the EGObsidian LSPosed module.
//!
//! One process owns one [`eglc::Core`], kept behind a `Mutex` in a `OnceLock`.
//! Every exported entry point:
//!
//! * reads JNI strings with `jni` UTF-8 conversion (Java modified UTF-8 is
//!   decoded by the crate, Chinese text and byte lengths are preserved);
//! * wraps the body in `catch_unwind` so a Rust panic becomes an error JSON
//!   string instead of unwinding across the FFI boundary;
//! * returns a Java `String` holding JSON.
//!
//! The bridge itself does no field redaction: callers sanitize values before
//! handing them to [`Core::log`], matching the EGLC contract that the SDK only
//! stores records verbatim.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use eglc::{Config, Core, Level, Order, Query};
use jni::objects::{JClass, JString};
use jni::sys::{jint, jlong, jstring};
use jni::JNIEnv;

const SDK_VERSION: &str = env!("EGLC_SDK_VERSION");

/// The single Core for this process. `None` before `nativeInit` succeeds.
static CORE: OnceLock<Mutex<Option<Core>>> = OnceLock::new();

fn slot() -> &'static Mutex<Option<Core>> {
    CORE.get_or_init(|| Mutex::new(None))
}

fn current_core() -> Result<Core, String> {
    let guard = slot().lock().map_err(|e| format!("core lock: {e}"))?;
    guard
        .as_ref()
        .cloned()
        .ok_or_else(|| "EGLC core is not initialized".to_string())
}

// ---------------------------------------------------------------------------
// JSON helpers (hand-rolled, the SDK has no serde dependency).
// ---------------------------------------------------------------------------

fn json_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn read_string(env: &mut JNIEnv, value: &JString) -> String {
    if value.is_null() {
        return String::new();
    }
    match env.get_string(value) {
        Ok(text) => text.into(),
        Err(_) => String::new(),
    }
}

fn parse_level(text: &str) -> Option<Level> {
    Level::parse(text.trim())
}

fn fields_or_empty(raw: String) -> String {
    if raw.trim().is_empty() {
        "{}".to_string()
    } else {
        raw
    }
}

fn open_core(dir: &str, app_id: &str, min_level: &str) -> Result<Core, String> {
    if dir.trim().is_empty() {
        return Err("log dir is empty".to_string());
    }
    let level = parse_level(min_level).unwrap_or(Level::Info);
    let app_id = app_id.trim();
    Core::open(Config {
        dir: PathBuf::from(dir),
        app_id: if app_id.is_empty() {
            "Obsidian".to_string()
        } else {
            app_id.to_string()
        },
        process_tag: "main".to_string(),
        // Retention stays on: segment cap, total byte budget and age cap are all
        // explicit, never disabled.
        max_files: 8,
        max_total_bytes: 64 * 1024 * 1024,
        max_age_days: 7,
        min_level: level,
        // 0 = synchronous write on the caller thread; records are never silently
        // dropped by a full queue.
        queue_capacity: 0,
        ..Config::default()
    })
    .map_err(|e| format!("Core::open failed: {e}"))
}

fn build_query(
    min_level: &str,
    max_level: &str,
    from_ns: jlong,
    to_ns: jlong,
    target_prefix: &str,
    keyword: &str,
    cursor: &str,
    limit: jint,
    order: &str,
) -> Result<Query, String> {
    let order = match order.trim().to_ascii_lowercase().as_str() {
        "" | "oldest" | "oldest_first" | "asc" => Order::OldestFirst,
        "newest" | "newest_first" | "desc" => Order::NewestFirst,
        other => return Err(format!("invalid order: {other}")),
    };
    let cursor = match cursor.trim() {
        "" => None,
        c => Some(c.to_string()),
    };
    // 0 / 缺省表示不限制条数；SDK 内部上限 MAX_PAGE_LIMIT = 10_000。
    let limit = if limit <= 0 {
        10_000
    } else {
        limit.clamp(1, 500) as usize
    };
    Ok(Query {
        min_level: parse_level(min_level),
        max_level: parse_level(max_level),
        from_ns: from_ns.max(0) as u64,
        to_ns: to_ns.max(0) as u64,
        target_prefix: target_prefix.to_string(),
        keyword: keyword.to_string(),
        cursor,
        limit,
        order,
    })
}

/// Runs a JNI body and converts the result/panic into a JSON string for Java.
fn guarded<F>(env: &mut JNIEnv, body: F) -> jstring
where
    F: FnOnce(&mut JNIEnv) -> Result<String, String>,
{
    let outcome = catch_unwind(AssertUnwindSafe(|| body(env)));
    let payload = match outcome {
        Ok(Ok(text)) => text,
        Ok(Err(message)) => format!(
            "{{\"ok\":false,\"error\":\"{}\"}}",
            json_escape(&message)
        ),
        Err(_) => "{{\"ok\":false,\"error\":\"panic in native code\"}}".to_string(),
    };
    match env.new_string(payload) {
        Ok(text) => text.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

// ---------------------------------------------------------------------------
// JNI exports: Java package io.github.elegantgeek.egobsidian, class EglcNative.
// ---------------------------------------------------------------------------

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeInit(
    mut env: JNIEnv,
    _class: JClass,
    dir: JString,
    app_id: JString,
    min_level: JString,
) -> jstring {
    guarded(&mut env, |env| {
        let dir = read_string(env, &dir);
        let app_id = read_string(env, &app_id);
        let min_level = read_string(env, &min_level);
        let mut guard = slot().lock().map_err(|e| format!("core lock: {e}"))?;
        if guard.is_some() {
            // Idempotent: one Core per process; a second init keeps the existing one.
            return Ok("{\"ok\":true,\"reused\":true}".to_string());
        }
        let core = open_core(&dir, &app_id, &min_level)?;
        *guard = Some(core);
        Ok("{\"ok\":true,\"reused\":false}".to_string())
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeSetMinLevel(
    mut env: JNIEnv,
    _class: JClass,
    level: JString,
) -> jstring {
    guarded(&mut env, |env| {
        let level_text = read_string(env, &level);
        let core = current_core()?;
        match parse_level(&level_text) {
            Some(lv) => core.set_min_level(lv),
            // Invalid value: keep the current threshold and report it.
            None => return Ok(format!(
                "{{\"ok\":true,\"level\":\"{}\",\"ignored\":\"{}\"}}",
                json_escape(core.min_level().as_str()),
                json_escape(&level_text)
            )),
        }
        Ok(format!(
            "{{\"ok\":true,\"level\":\"{}\"}}",
            json_escape(core.min_level().as_str())
        ))
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeLog(
    mut env: JNIEnv,
    _class: JClass,
    level: JString,
    target: JString,
    message: JString,
    fields: JString,
) -> jstring {
    guarded(&mut env, |env| {
        let level = parse_level(&read_string(env, &level))
            .ok_or_else(|| "invalid level".to_string())?;
        let target = read_string(env, &target);
        let message = read_string(env, &message);
        let fields = fields_or_empty(read_string(env, &fields));
        let target = target.trim();
        let core = current_core()?;
        core.log(level, target, message.trim(), &fields)
            .map_err(|e| format!("log failed: {e}"))?;
        Ok("{\"ok\":true}".to_string())
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeQuery(
    mut env: JNIEnv,
    _class: JClass,
    min_level: JString,
    max_level: JString,
    from_ns: jlong,
    to_ns: jlong,
    target_prefix: JString,
    keyword: JString,
    cursor: JString,
    limit: jint,
    order: JString,
) -> jstring {
    guarded(&mut env, |env| {
        let min_level = read_string(env, &min_level);
        let max_level = read_string(env, &max_level);
        let target_prefix = read_string(env, &target_prefix);
        let keyword = read_string(env, &keyword);
        let cursor = read_string(env, &cursor);
        let order = read_string(env, &order);
        let core = current_core()?;
        let q = build_query(
            &min_level,
            &max_level,
            from_ns,
            to_ns,
            &target_prefix,
            &keyword,
            &cursor,
            limit,
            &order,
        )?;
        let page = core.query(&q).map_err(|e| format!("query failed: {e}"))?;
        Ok(page.to_json())
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeExport(
    mut env: JNIEnv,
    _class: JClass,
    min_level: JString,
    max_level: JString,
    from_ns: jlong,
    to_ns: jlong,
    target_prefix: JString,
    keyword: JString,
    order: JString,
    limit: jint,
    out_path: JString,
) -> jstring {
    guarded(&mut env, |env| {
        let min_level = read_string(env, &min_level);
        let max_level = read_string(env, &max_level);
        let target_prefix = read_string(env, &target_prefix);
        let keyword = read_string(env, &keyword);
        let order = read_string(env, &order);
        let out_path = read_string(env, &out_path);
        if out_path.trim().is_empty() {
            return Err("export out_path is empty".to_string());
        }
        let core = current_core()?;
        let q = build_query(
            &min_level,
            &max_level,
            from_ns,
            to_ns,
            &target_prefix,
            &keyword,
            "",
            limit,
            &order,
        )?;
        let out = PathBuf::from(&out_path);
        let count = core
            .export(&q, &out)
            .map_err(|e| format!("export failed: {e}"))?;
        Ok(format!(
            "{{\"ok\":true,\"path\":\"{}\",\"count\":{}}}",
            json_escape(&out_path),
            count
        ))
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeStats(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    guarded(&mut env, |_env| {
        let core = current_core()?;
        let st = core.stats().map_err(|e| format!("stats failed: {e}"))?;
        Ok(format!(
            "{{\"records\":{},\"bytes\":{},\"segments\":{},\"dropped\":{},\"oldest_ns\":{},\"newest_ns\":{}}}",
            st.records, st.bytes, st.segments, st.dropped, st.oldest_ns, st.newest_ns
        ))
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeHealth(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    guarded(&mut env, |_env| {
        let core = current_core()?;
        let health = core.health();
        let cfg = core.config();
        Ok(format!(
            "{{\"engine\":\"eglc\",\"sdk_version\":\"{}\",\"available\":true,\"dir\":\"{}\",\"app_id\":\"{}\",\"min_level\":\"{}\",\"queued\":{},\"dropped\":{},\"failed_writes\":{},\"last_failure\":\"{}\",\"last_failure_ns\":{}}}",
            SDK_VERSION,
            json_escape(&cfg.dir.display().to_string()),
            json_escape(&cfg.app_id),
            json_escape(cfg.min_level.as_str()),
            health.queued,
            health.dropped,
            health.failed_writes,
            json_escape(health.last_failure),
            health.last_failure_ns
        ))
    })
}

#[no_mangle]
pub extern "system" fn Java_io_github_elegantgeek_egobsidian_EglcNative_nativeFlush(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    guarded(&mut env, |_env| {
        let core = current_core()?;
        core.flush().map_err(|e| format!("flush failed: {e}"))?;
        Ok("{\"ok\":true}".to_string())
    })
}
