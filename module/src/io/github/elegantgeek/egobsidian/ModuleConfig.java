package io.github.elegantgeek.egobsidian;

/**
 * EGObsidian 模块常量与配置键。
 *
 * <p>配置只写入 Obsidian 主进程私有 SharedPreferences：嵌套面板配置存 {@code settings_json}；
 * MCP token 单独存私有 key，不进 settings_json、不进 vault、不被 MCP 工具读到、不写入日志。</p>
 */
public final class ModuleConfig {

    private ModuleConfig() {
    }

    /** 注入目标包名（Obsidian Android）。 */
    public static final String TARGET_PACKAGE = "md.obsidian";

    /** 注入 WebView 的 JS 接口名（task 要求固定为 EGObsidianNative）。 */
    public static final String JS_INTERFACE_NAME = "EGObsidianNative";

    /** 原生注入 JS 全局回调/对象名。 */
    public static final String JS_INJECTED_FLAG = "__EG_OBSIDIAN_INJECTED__";

    public static final String PREFS_NAME = "eg_obsidian_settings";
    /** 嵌套面板配置 JSON（settings_json）。 */
    public static final String KEY_SETTINGS_JSON = "settings_json";
    /** MCP Bearer token 单独私有 key（不进 settings_json）。 */
    public static final String KEY_AUTH_TOKEN = "auth_" + "token";
    public static final String PREFS_SCHEMA_KEY = "schema_version";
    /** 配置 schema：v4 = 一次性迁移官方远端三开关为 true；v5 = 移除旧 keepalive；v6 = 绑定地址列表 bindAddresses。 */
    public static final int PREFS_SCHEMA_VERSION = 6;

    /** EGM 服务名 / app_id（日志与服务识别）；EGLC app_id 固定宿主项目名 Obsidian。 */
    public static final String SERVICE_NAME = "eg-obsidian-module";
    public static final String SERVICE_VERSION = "0.3.8";

    /** 默认仅绑定本机回环 127.0.0.1:27125。 */
    public static final int DEFAULT_PORT = 27125;

    /** 本地 MCP 路径。 */
    public static final String MCP_PATH = "/mcp";

    /** 日志目录名（filesDir 下）。 */
    public static final String LOG_DIR = "eg_obsidian_logs";

    /** 环形缓冲条数上限。 */
    public static final int RING_LIMIT = 300;

    /** 磁盘历史 JSONL 段数上限（自动滚动清理）。 */
    public static final int DISK_SEGMENT_LIMIT = 12;

    /** 磁盘历史单段大小上限（字节，4 MiB）。 */
    public static final long DISK_SEGMENT_MAX_BYTES = 4L * 1024 * 1024;

    // --------------------------------------------------------------------------------------
    // 工具超时（毫秒）：默认 30s；检索 45s；备份/恢复 180s。
    // --------------------------------------------------------------------------------------

    public static final long TOOL_TIMEOUT_DEFAULT_MS = 30_000L;
    public static final long TOOL_TIMEOUT_SEARCH_MS = 45_000L;
    public static final long TOOL_TIMEOUT_LONG_MS = 180_000L;

    public static final long INSTRUCTIONS_TIMEOUT_MS = 3000L;

    /** 非幂等写调用未决 TTL（超时后保留窗口）。 */
    public static final long IN_FLIGHT_TTL_AFTER_TIMEOUT_MS = 5 * 60 * 1000L;
}
