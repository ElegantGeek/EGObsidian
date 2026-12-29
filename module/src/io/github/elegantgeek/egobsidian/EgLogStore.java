package io.github.elegantgeek.egobsidian;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ThreadLocalRandom;

/**
 * EGLC 0.17.0 本地日志存储桥（Rust Core 经 JNI）。
 *
 * <p>一进程一个 Core，目录位于宿主私有 {@code filesDir/eg_obsidian_logs/}，
 * 卸载/清数据自动清理。SDK 负责分段、轮转、游标分页、JSONL 导出与保留策略；
 * 本类只做：初始化、级别透传、写入前脱敏、查询/导出/统计/健康状态封装。</p>
 *
 * <p>语义 target（点分短名）：</p>
 * <ul>
 *   <li>{@code mcp.tool.call}：真实 MCP 工具调用（工具名、耗时、成败、参数安全摘要）；</li>
 *   <li>{@code mcp.diag}：模块生命周期、配置变更等诊断事件；</li>
 *   <li>{@code mcp.bridge}：WebView 桥探测 / 超时 / 候选切换等传输事件；</li>
 *   <li>{@code ui.log}：注入前端转发的 UI 日志（六级别，已脱敏）。</li>
 * </ul>
 *
 * <p>脱敏红线：SDK 不做裁剪，所有敏感值在写入前由本类处理。token、Authorization、
 * 密码、WebDAV 凭据、笔记正文/内容、frontmatter 值、手机号等一律不落正文；
 * 参数只记录 key 名与短标量类型/长度/路径 basename。</p>
 */
public final class EgLogStore {

    private static final String TAG = "EgObsidianLog";
    private static final String DIR_NAME = ModuleConfig.LOG_DIR;
    private static final String APP_ID = "Obsidian";
    private static final String SDK_VERSION = "0.17.0";

    private static final int LIMIT_MIN = 1;
    private static final int LIMIT_MAX = 500;
    private static final int LIMIT_DEFAULT = 50;
    private static final int ERROR_MAX_LEN = 300;

    /** 这些键的值只记长度/占位，绝不落正文。 */
    private static final String[] SENSITIVE_KEYS = {
            "content", "newtext", "oldtext", "value", "frontmatter", "password", "passwd",
            "token", "authorization", "auth", "body", "secret", "cookie", "webdav",
            "note", "notes", "text", "data", "credential", "phone", "mobile"
    };

    private static final Object LOCK = new Object();

    private static volatile boolean sInitialized;
    private static volatile boolean sAvailable;
    private static volatile String sInitError;
    private static volatile File sDir;
    private static Context sContext;

    private EgLogStore() {
    }

    // ---------------------------------------------------------------------------
    // 初始化与级别
    // ---------------------------------------------------------------------------

    /**
     * 初始化 EGLC Core。永不抛出：.so 缺失、目录不可写或 SDK 异常时仅记录错误并
     * 置 {@code available=false}，后续写日志为安全 no-op，不伪造 JSONL。
     */
    public static void init(Context ctx) {
        synchronized (LOCK) {
            if (sInitialized) {
                return;
            }
            sInitialized = true;
            if (ctx == null) {
                sAvailable = false;
                sInitError = "context is null";
                return;
            }
            Context app = ctx.getApplicationContext();
            if (app == null) {
                app = ctx;
            }
            sContext = app;
            try {
                sDir = new File(app.getFilesDir(), DIR_NAME);
                if (!sDir.exists() && !sDir.mkdirs()) {
                    sAvailable = false;
                    sInitError = "cannot create log dir: " + sDir.getAbsolutePath();
                    Log.w(TAG, sInitError);
                    return;
                }
                String resp = EglcNative.nativeInit(sDir.getAbsolutePath(), APP_ID, "info");
                JSONObject o = new JSONObject(resp);
                if (o.optBoolean("ok", false)) {
                    sAvailable = true;
                    sInitError = null;
                } else {
                    sAvailable = false;
                    sInitError = o.optString("error", "native init failed");
                    Log.w(TAG, "EGLC unavailable: " + sInitError);
                }
            } catch (Throwable t) {
                sAvailable = false;
                sInitError = t.getClass().getSimpleName() + ": " + t.getMessage();
                Log.w(TAG, "EGLC native bridge unavailable: " + sInitError);
            }
        }
    }

    /** 运行期调整最低级别；非法值被原生层忽略并保留当前级别。未初始化时 no-op。 */
    public static void setMinLevel(String level) {
        if (!sAvailable) {
            return;
        }
        try {
            EglcNative.nativeSetMinLevel(level);
        } catch (Throwable t) {
            Log.w(TAG, "setMinLevel failed: " + t);
        }
    }

    // ---------------------------------------------------------------------------
    // 写入：event / diag / bridge
    // ---------------------------------------------------------------------------

    /** 记录一次真实 MCP 工具调用（event 流，target {@code mcp.tool.call}）。 */
    public static void record(String tool, long durationMs, boolean ok, String error, JSONObject args) {
        if (!sAvailable) {
            return;
        }
        String safeTool = (tool == null || tool.isEmpty()) ? "?" : tool;
        try {
            JSONObject fields = new JSONObject();
            fields.put("tool", safeTool);
            fields.put("duration_ms", Math.max(0L, durationMs));
            fields.put("ok", ok);
            JSONObject summary = summarizeArgs(args);
            if (summary.length() > 0) {
                fields.put("args", summary);
            }
            String safeError = sanitizeText(error);
            if (!ok && !safeError.isEmpty()) {
                fields.put("error", safeError);
            }
            String level = ok ? "info" : "error";
            String message = safeTool + (ok ? " ok" : " failed");
            EglcNative.nativeLog(level, "mcp.tool.call", message, fields.toString());
        } catch (Throwable t) {
            Log.w(TAG, "record failed: " + t);
        }
    }

    /** 诊断事件（diag 流，target {@code mcp.diag}）：生命周期、配置等。 */
    public static void recordDiag(String event, boolean ok, String detail) {
        if (!sAvailable) {
            return;
        }
        String safeEvent = (event == null || event.isEmpty()) ? "diag" : event;
        try {
            JSONObject fields = new JSONObject();
            fields.put("event", safeEvent);
            fields.put("ok", ok);
            String safeDetail = sanitizeText(detail);
            if (!safeDetail.isEmpty()) {
                fields.put("detail", safeDetail);
            }
            String level = ok ? "info" : "warn";
            EglcNative.nativeLog(level, "mcp.diag", safeEvent, fields.toString());
        } catch (Throwable t) {
            Log.w(TAG, "recordDiag failed: " + t);
        }
    }

    /** 桥传输诊断（bridge 流，target {@code mcp.bridge}）：独立计数，不进业务失败率。 */
    public static void recordBridge(String message, boolean ok, long durationMs) {
        if (!sAvailable) {
            return;
        }
        try {
            JSONObject fields = new JSONObject();
            fields.put("ok", ok);
            fields.put("duration_ms", Math.max(0L, durationMs));
            String safeMsg = sanitizeText(message);
            if (!safeMsg.isEmpty()) {
                fields.put("message", safeMsg);
            }
            String level = ok ? "info" : "warn";
            String logMessage = safeMsg.isEmpty() ? "bridge" : safeMsg;
            EglcNative.nativeLog(level, "mcp.bridge", logMessage, fields.toString());
        } catch (Throwable t) {
            Log.w(TAG, "recordBridge failed: " + t);
        }
    }

    /** 面板/JS 转发日志（target {@code ui.log}），支持 EGLC 六级别 trace/debug/info/warn/error/fatal。 */
    public static void recordUi(String level, String message) {
        if (!sAvailable) {
            return;
        }
        try {
            String lv = normalizeLevel(level);
            String safeMsg = sanitizeText(message);
            if (safeMsg.isEmpty()) {
                safeMsg = "(empty)";
            }
            JSONObject fields = new JSONObject();
            fields.put("source", "ui");
            EglcNative.nativeLog(lv, "ui.log", safeMsg, fields.toString());
        } catch (Throwable t) {
            Log.w(TAG, "recordUi failed: " + t);
        }
    }

    private static String normalizeLevel(String level) {
        String lv = level == null ? "" : level.trim().toLowerCase(Locale.ROOT);
        switch (lv) {
            case "trace":
            case "debug":
            case "info":
            case "warn":
            case "error":
            case "fatal":
                return lv;
            default:
                return "info";
        }
    }

    // ---------------------------------------------------------------------------
    // 查询 / 导出 / 统计 / 健康
    // ---------------------------------------------------------------------------

    /**
     * 查询日志。请求字段（均可缺省/null 容错）：
     * {@code minLevel, maxLevel, fromNs, toNs, targetPrefix, keyword, cursor, limit,
     * order, includeStats}。
     *
     * <p>成功返回 {@code {ok:true, items:[...], nextCursor, hasMore, count, stats?}}；
     * 失败返回 {@code {ok:false, error:"..."}}。{@code items} 为 EGLC Record JSON 行对象。</p>
     */
    public static JSONObject queryJson(String requestJson) {
        JSONObject req = parseObject(requestJson);
        String minLevel = optStr(req, "minLevel");
        String maxLevel = optStr(req, "maxLevel");
        long fromNs = optNs(req, "fromNs");
        long toNs = optNs(req, "toNs");
        String targetPrefix = optStr(req, "targetPrefix");
        String keyword = optStr(req, "keyword");
        String cursor = optStr(req, "cursor");
        int limit = clampLimit(req.optDouble("limit", LIMIT_DEFAULT));
        String order = optOrder(req.optString("order", "newest"));
        boolean includeStats = req.optBoolean("includeStats", false);

        if (!sAvailable) {
            return unavailable("eglc engine unavailable");
        }
        try {
            String resp = EglcNative.nativeQuery(minLevel, maxLevel, fromNs, toNs,
                    targetPrefix, keyword, cursor, limit, order);
            JSONObject page = new JSONObject(resp);
            if (page.has("error")) {
                return fail(page.optString("error", "query failed"));
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("items", page.optJSONArray("items"));
            out.put("nextCursor", page.isNull("next_cursor") ? JSONObject.NULL : page.get("next_cursor"));
            out.put("hasMore", page.optBoolean("has_more", false));
            out.put("count", page.optInt("count", 0));
            if (includeStats) {
                out.put("stats", statsJson());
            }
            return out;
        } catch (Throwable t) {
            return fail("query: " + t.getMessage());
        }
    }

    /**
     * 导出匹配记录到私有目录 {@code filesDir/eg_obsidian_logs/exports/
     * eg_obsidian-<UTC 时间戳>-<短随机>.jsonl}。不接受调用方任意路径；请求可带过滤字段。
     * 成功返回 {@code {ok:true, path, count}}；失败 {@code {ok:false, error}}。
     */
    public static JSONObject exportJson(String requestJson) {
        JSONObject req = parseObject(requestJson);
        String minLevel = optStr(req, "minLevel");
        String maxLevel = optStr(req, "maxLevel");
        long fromNs = optNs(req, "fromNs");
        long toNs = optNs(req, "toNs");
        String targetPrefix = optStr(req, "targetPrefix");
        String keyword = optStr(req, "keyword");
        String order = optOrder(req.optString("order", "oldest"));
        int limit = clampLimitOptional(req.optDouble("limit", 0.0));

        if (!sAvailable) {
            return unavailable("eglc engine unavailable");
        }
        try {
            File exportsDir = new File(sDir, "exports");
            if (!exportsDir.exists() && !exportsDir.mkdirs()) {
                return fail("cannot create exports dir");
            }
            File out = new File(exportsDir, "eg_obsidian-" + utcStamp() + "-" + shortRandom() + ".jsonl");
            String resp = EglcNative.nativeExport(minLevel, maxLevel, fromNs, toNs,
                    targetPrefix, keyword, order, limit, out.getAbsolutePath());
            JSONObject o = new JSONObject(resp);
            if (!o.optBoolean("ok", false)) {
                return fail(o.optString("error", "export failed"));
            }
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("path", o.optString("path", out.getAbsolutePath()));
            result.put("count", o.optLong("count", 0L));
            return result;
        } catch (Throwable t) {
            return fail("export: " + t.getMessage());
        }
    }

    /** EGLC 真实统计值（记录数 / 字节 / 分段 / 丢弃 / 时间范围）。 */
    public static JSONObject statsJson() {
        JSONObject out = new JSONObject();
        if (!sAvailable) {
            put(out, "available", false);
            return out;
        }
        try {
            JSONObject st = new JSONObject(EglcNative.nativeStats());
            put(out, "records", st.optLong("records", 0L));
            put(out, "bytes", st.optLong("bytes", 0L));
            put(out, "segments", st.optLong("segments", 0L));
            put(out, "dropped", st.optLong("dropped", 0L));
            put(out, "oldestNs", st.optLong("oldest_ns", 0L));
            put(out, "newestNs", st.optLong("newest_ns", 0L));
        } catch (Throwable t) {
            put(out, "error", t.getClass().getSimpleName() + ": " + t.getMessage());
        }
        return out;
    }

    /** 引擎健康与配置快照：available / error / version / dir / health / stats 如实上报。 */
    public static JSONObject healthJson() {
        JSONObject out = new JSONObject();
        put(out, "engine", "eglc");
        put(out, "sdkVersion", SDK_VERSION);
        put(out, "available", sAvailable);
        put(out, "error", sInitError == null ? JSONObject.NULL : sInitError);
        put(out, "dir", sDir == null ? JSONObject.NULL : sDir.getAbsolutePath());
        if (!sAvailable) {
            return out;
        }
        try {
            JSONObject h = new JSONObject(EglcNative.nativeHealth());
            put(out, "health", h);
            put(out, "stats", statsJson());
        } catch (Throwable t) {
            put(out, "error", t.getClass().getSimpleName() + ": " + t.getMessage());
        }
        return out;
    }

    /** 排空缓冲/队列并落盘；未初始化时 no-op。 */
    public static void flush() {
        if (!sAvailable) {
            return;
        }
        try {
            EglcNative.nativeFlush();
        } catch (Throwable t) {
            Log.w(TAG, "flush failed: " + t);
        }
    }

    // ---------------------------------------------------------------------------
    // 旧接口兼容（ObsidianJsInterface 只读调用；语义映射到 EGLC query）
    // ---------------------------------------------------------------------------

    /**
     * 旧版面板查询兼容入口：映射到 {@link #queryJson(String)}。旧的工具名精确过滤、
     * 仅失败、最近 N 分钟等参数在 EGLC 查询模型下不直接支持，这里仅保留 limit /
     * keyword 语义，其余由调用方按新 {@code query_mcp_logs} 工具参数使用。
     */
    public static JSONObject query(Double limitArg, String toolFilter, String keyword,
                                   Boolean errorsOnlyArg, Double sinceMinutesArg,
                                   Boolean includeHistoryArg) {
        JSONObject req = new JSONObject();
        int limit = limitArg == null ? LIMIT_DEFAULT : (int) Math.round(limitArg);
        put(req, "limit", limit);
        String kw = keyword != null && !keyword.isEmpty() ? keyword : toolFilter;
        if (kw != null && !kw.isEmpty()) {
            put(req, "keyword", kw);
        }
        put(req, "order", "newest");
        put(req, "includeStats", Boolean.TRUE.equals(includeHistoryArg));
        JSONObject res = queryJson(req.toString());
        // 旧面板读取 matched / total 字段，补一个兼容别名。
        if (res.optBoolean("ok", false)) {
            put(res, "matched", res.optInt("count", 0));
        }
        return res;
    }

    // ---------------------------------------------------------------------------
    // 脱敏与内部工具
    // ---------------------------------------------------------------------------

    private static JSONObject parseObject(String json) {
        if (json == null || json.trim().isEmpty()) {
            return new JSONObject();
        }
        try {
            return new JSONObject(json);
        } catch (Throwable t) {
            Log.w(TAG, "request json parse failed: " + t);
            return new JSONObject();
        }
    }

    private static String optStr(JSONObject o, String key) {
        if (o == null || o.isNull(key)) {
            return "";
        }
        return o.optString(key, "").trim();
    }

    private static long optNs(JSONObject o, String key) {
        if (o == null || o.isNull(key)) {
            return 0L;
        }
        // Double 安全表示纳秒时间戳（2^53 ≈ 9.007e15，当前 ns 时间戳约 1.79e15）。
        double v = o.optDouble(key, 0.0);
        return v <= 0 ? 0L : Math.round(v);
    }

    private static int clampLimit(double value) {
        int v = (int) Math.round(value);
        if (v < LIMIT_MIN) {
            v = LIMIT_DEFAULT;
        }
        return Math.min(LIMIT_MAX, Math.max(LIMIT_MIN, v));
    }

    /** 0 / 缺省表示不限制条数；原生层在导出时不应用上限。 */
    private static int clampLimitOptional(double value) {
        int v = (int) Math.round(value);
        if (v <= 0) {
            return 0;
        }
        return Math.min(LIMIT_MAX, Math.max(LIMIT_MIN, v));
    }

    private static String optOrder(String order) {
        String o = order == null ? "" : order.trim().toLowerCase(Locale.ROOT);
        if ("oldest".equals(o) || "oldest_first".equals(o) || "asc".equals(o)) {
            return "oldest";
        }
        return "newest";
    }

    /** 参数安全摘要：敏感键只记占位/长度；路径只记 basename；其余短标量原样保留。 */
    private static JSONObject summarizeArgs(JSONObject args) {
        JSONObject out = new JSONObject();
        if (args == null) {
            return out;
        }
        try {
            JSONArray names = args.names();
            if (names == null) {
                return out;
            }
            int n = Math.min(names.length(), 12);
            for (int i = 0; i < n; i++) {
                String key = names.optString(i, "");
                if (key.isEmpty()) {
                    continue;
                }
                Object value = args.opt(key);
                String low = key.toLowerCase(Locale.ROOT);
                if (isSensitiveKey(low)) {
                    if (value instanceof String) {
                        put(out, key, "<redacted len:" + ((String) value).length() + ">");
                    } else {
                        put(out, key, "<redacted>");
                    }
                    continue;
                }
                if (value instanceof String) {
                    String s = (String) value;
                    if (low.contains("path") || low.contains("file") || low.contains("dir")) {
                        put(out, key, basename(s));
                    } else if (s.length() <= 24 && !looksLikeSecret(s)) {
                        put(out, key, s);
                    } else {
                        put(out, key, "<len:" + s.length() + ">");
                    }
                } else if (value instanceof Number || value instanceof Boolean) {
                    put(out, key, value);
                } else if (value instanceof JSONArray) {
                    put(out, key, "[arr:" + ((JSONArray) value).length() + "]");
                } else if (value instanceof JSONObject) {
                    put(out, key, "{obj}");
                }
            }
            if (names.length() > n) {
                put(out, "_more", names.length() - n);
            }
        } catch (Throwable t) {
            Log.w(TAG, "summarizeArgs failed: " + t);
        }
        return out;
    }

    private static boolean isSensitiveKey(String low) {
        for (String k : SENSITIVE_KEYS) {
            if (low.contains(k)) {
                return true;
            }
        }
        return false;
    }

    private static boolean looksLikeSecret(String s) {
        if (s == null) {
            return false;
        }
        String low = s.toLowerCase(Locale.ROOT);
        return low.startsWith("egm_") || low.startsWith("bearer ") || low.matches("(?i).*(token|password|secret).*");
    }

    private static String basename(String path) {
        if (path == null || path.isEmpty()) {
            return "";
        }
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        return slash >= 0 ? path.substring(slash + 1) : path;
    }

    /** 单行化 + 凭据/手机号正则脱敏 + 截断。 */
    private static String sanitizeText(String text) {
        if (text == null) {
            return "";
        }
        String s = text.replace('\n', ' ').replace('\r', ' ').replace('\t', ' ').trim();
        if (s.isEmpty()) {
            return "";
        }
        s = s.replaceAll("(?i)(authorization\\s*[:=]\\s*)[^,;\\s]+", "$1<redacted>");
        s = s.replaceAll("(?i)Bearer\\s+[A-Za-z0-9._~+/=-]+", "Bearer <redacted>");
        s = s.replaceAll("(?i)(token|password|passwd|secret|cookie|credential)\\s*[:=]\\s*[^,;\\s]+", "$1=<redacted>");
        s = s.replaceAll("1[3-9]\\d{9}", "<phone>");
        if (s.length() > ERROR_MAX_LEN) {
            s = s.substring(0, ERROR_MAX_LEN) + "…";
        }
        return s;
    }

    private static String utcStamp() {
        SimpleDateFormat fmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.ROOT);
        fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
        return fmt.format(new Date());
    }

    private static String shortRandom() {
        String alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
        StringBuilder sb = new StringBuilder(6);
        ThreadLocalRandom rnd = ThreadLocalRandom.current();
        for (int i = 0; i < 6; i++) {
            sb.append(alphabet.charAt(rnd.nextInt(alphabet.length())));
        }
        return sb.toString();
    }

    /** 容错写入：JSONException 属受检异常，摘要/状态对象写不进时静默丢弃该字段。 */
    private static void put(JSONObject o, String key, Object value) {
        try {
            o.put(key, value);
        } catch (Throwable ignored) {
        }
    }

    private static JSONObject fail(String error) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            o.put("error", error == null ? "unknown error" : error);
        } catch (Throwable ignored) {
        }
        return o;
    }

    private static JSONObject unavailable(String message) {
        JSONObject o = fail(message);
        try {
            o.put("engine", "eglc");
            o.put("sdkVersion", SDK_VERSION);
        } catch (Throwable ignored) {
        }
        return o;
    }
}
