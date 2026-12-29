//! Host-side smoke program exercising the real EGLC 0.17.0 SDK the JNI bridge
//! wraps. Run with:
//!
//! ```bash
//! cargo run --example host_smoke -- --out /tmp/eglc_smoke.jsonl
//! ```
//!
//! Covers: six-level writes, level / target prefix / keyword / time filtering,
//! `Page::to_jsonl()` byte-equality with the export file, and segment retention.

use std::env;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use eglc::{Config, Core, Level, Order, Query};

fn tmp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("eglc-jni-smoke-{}-{}", name, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out = env::args()
        .nth(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("eglc_smoke.jsonl"));

    let dir = tmp("main");
    let core = Core::open(Config {
        dir: dir.clone(),
        app_id: "Obsidian".into(),
        max_files: 8,
        max_total_bytes: 64 * 1024 * 1024,
        max_age_days: 7,
        min_level: Level::Trace,
        queue_capacity: 0,
        ..Config::default()
    })?;

    let levels = [
        (Level::Trace, "trace 记录"),
        (Level::Debug, "debug 记录"),
        (Level::Info, "info 记录"),
        (Level::Warn, "warn 记录"),
        (Level::Error, "error 记录"),
        (Level::Fatal, "fatal 记录"),
    ];
    for (i, (level, message)) in levels.iter().enumerate() {
        core.log(
            *level,
            "mcp.tool.call",
            message,
            &format!(r#"{{"idx":{},"tool":"vault_read","duration_ms":{},"ok":true}}"#, i, 10 + i),
        )?;
    }
    core.log(Level::Info, "mcp.diag", "生命周期诊断", r#"{"event":"egm.start","ok":true}"#)?;
    core.log(Level::Warn, "mcp.bridge", "桥探测超时", r#"{"ok":false,"duration_ms":4200}"#)?;
    core.flush()?;

    // --- Level filter: min_level=Warn must drop trace/debug/info. ---
    let page = core.query(&Query {
        min_level: Some(Level::Warn),
        order: Order::NewestFirst,
        ..Query::default()
    })?;
    assert!(page.items.iter().all(|r| r.level >= Level::Warn), "min_level filter");
    assert_eq!(page.items.len(), 4, "warn/error/fatal records + bridge warn");

    // --- Target prefix filter. ---
    let page = core.query(&Query {
        target_prefix: "mcp.tool.".into(),
        ..Query::default()
    })?;
    assert_eq!(page.items.len(), 6, "target_prefix filter");
    assert!(page.items.iter().all(|r| r.target.starts_with("mcp.tool.")));

    // --- Keyword filter (Chinese substring, case-insensitive on ASCII). ---
    let page = core.query(&Query {
        keyword: "记录".into(),
        ..Query::default()
    })?;
    assert!(page.items.iter().any(|r| r.message.contains("记录")));

    // --- Time window filter. ---
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as u64;
    let page = core.query(&Query {
        from_ns: 0,
        to_ns: now,
        ..Query::default()
    })?;
    assert_eq!(page.items.len(), 8, "time window covers all writes");

    // --- Page JSONL byte-for-byte equals the export file. ---
    let page = core.query(&Query::default())?;
    let jsonl = page.to_jsonl();
    let exported = core.export(&Query::default(), &out)?;
    let file_text = fs::read_to_string(&out)?;
    assert_eq!(file_text, jsonl, "Page::to_jsonl() matches export file bytes");
    assert_eq!(exported, page.items.len() as u64, "export count matches page");

    // --- Retention: tiny segment cap must prune old segments. ---
    let rdir = tmp("retention");
    {
        let rcore = Core::open(Config {
            dir: rdir.clone(),
            app_id: "Obsidian".into(),
            max_file_bytes: 4 * 1024,
            max_files: 2,
            max_total_bytes: 128 * 1024,
            max_age_days: 0,
            ..Config::default()
        })?;
        for i in 0..400 {
            rcore.log(
                Level::Info,
                "pad",
                &format!("record {i} {}", "x".repeat(80)),
                "{}",
            )?;
        }
        rcore.flush()?;
    }
    let seg_count = fs::read_dir(&rdir)?
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "lgc").unwrap_or(false))
        .count();
    assert!(seg_count <= 2, "max_files must cap segments, got {seg_count}");

    let stats = core.stats()?;
    println!(
        "SMOKE_OK records={} exported={} segments={} retention_segments={} out={}",
        stats.records,
        exported,
        stats.segments,
        seg_count,
        out.display()
    );
    Ok(())
}
