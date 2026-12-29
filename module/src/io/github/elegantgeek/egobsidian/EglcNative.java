package io.github.elegantgeek.egobsidian;

/**
 * JNI declarations backed by {@code libeglc_jni.so} (EGLC 0.17.0 Rust core).
 *
 * <p>Native method names match the exported symbols in the Rust bridge exactly:
 * {@code Java_io_github_elegantgeek_egobsidian_EglcNative_<method>}. Every native
 * method returns a Java {@code String} holding JSON; the Rust side wraps each
 * entry point in {@code catch_unwind}, so a panic becomes an error JSON string
 * instead of unwinding across the FFI boundary. Callers must still guard with
 * {@code try/catch (Throwable)} for the {@link UnsatisfiedLinkError} case when
 * the shared library is missing.</p>
 */
final class EglcNative {

    static {
        System.loadLibrary("eglc_jni");
    }

    private EglcNative() {
    }

    /**
     * Open the single process-wide EGLC Core. Idempotent: a second call keeps the
     * existing Core. Returns JSON {@code {"ok":true,"reused":bool}} or
     * {@code {"ok":false,"error":"..."}}.
     */
    static native String nativeInit(String dir, String appId, String minLevel);

    /** Adjust the runtime minimum level. Returns JSON {@code {"ok":true,"level":...}}. */
    static native String nativeSetMinLevel(String level);

    /** Write one structured record. Returns JSON {@code {"ok":true}} on success. */
    static native String nativeLog(String level, String target, String message, String fields);

    /** Run a paged query; returns {@code Page.to_json()} on success or error JSON. */
    static native String nativeQuery(String minLevel, String maxLevel, long fromNs, long toNs,
                                    String targetPrefix, String keyword, String cursor,
                                    int limit, String order);

    /** Export matching records to {@code outPath} (host-owned directory). */
    static native String nativeExport(String minLevel, String maxLevel, long fromNs, long toNs,
                                     String targetPrefix, String keyword, String order,
                                     int limit, String outPath);

    /** Record counters, byte budget, segment count and time range. */
    static native String nativeStats();

    /** Queue depth, dropped/failed counters, last failure label and config snapshot. */
    static native String nativeHealth();

    /** Flush buffered/queued records to disk. */
    static native String nativeFlush();
}
