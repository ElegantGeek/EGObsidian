package io.github.elegantgeek.egobsidian;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;

/**
 * EGM 工具层与 Obsidian WebView 桥之间的调用中介：请求计数、服务说明文案、错误信封归一化。
 *
 * <p>桥信封（注入 JS 统一返回）：成功 {@code {ok:true, result:{...}}}；失败 {@code {ok:false, code, error}}。
 * 失败外层抛 {@link RuntimeException}，message 为单行 {@code [CODE] recoverable=true|false | 描述 | 下一步: ...}。</p>
 */
final class ToolInvoker {

    static final String FALLBACK_INSTRUCTIONS =
            "Obsidian 本地 vault 由 LSPosed 模块经 WebView 桥暴露。常用工具：vault_info、vault_list、vault_read、vault_search、vault_tags、vault_backlinks、"
                    + "vault_write、vault_append、vault_patch、vault_move、vault_delete；备份：backup_status、backup_now、backup_list_snapshots、webdav_test、webdav_restore。"
                    + "请先解锁手机、打开 Obsidian 并保持在前台运行；若提示 APP_NOT_READY，请进入知识库主界面；"
                    + "若提示 DEVICE_LOCKED / OBSIDIAN_NOT_FOREGROUND，请解锁并切回 Obsidian 后再调用；若提示 BRIDGE_IN_FLIGHT，请勿重试，先用只读工具核对上一笔是否已写入。";

    static final String ERROR_ENVELOPE_NOTE =
            "【错误信封必读】工具失败时外层 error.code=\"INTERNAL\"、severity=\"fatal\"、recoverable=false、retrySameArguments=false "
                    + "是底层框架（EGM）统一兜底占位值，不要按它判断错误类型或可否恢复！请忽略外层字段，只解析 error.message 末尾单行："
                    + "[CODE] recoverable=true|false | 原因描述 | 下一步: 操作指引。"
                    + "非幂等写操作若超时（结果未知）标 recoverable=false，务必先用只读工具核对是否已写入，确认未写入后再决定是否重发。"
                    + "快速失败码：DEVICE_LOCKED（手机熄屏/锁屏，WebView 被冻结）、OBSIDIAN_NOT_FOREGROUND（Obsidian 不在前台）、BRIDGE_IN_FLIGHT（上一笔非幂等调用结果未确认，切勿立即重试）、"
                    + "APP_NOT_READY（vault 尚未打开）、NOT_FOUND（路径不存在）、BAD_PARAM（参数缺失或非法）。";

    private static final Set<String> LONG_TOOLS =
            new HashSet<String>(Arrays.asList("backup_now", "webdav_restore"));
    private static final Set<String> SEARCH_TOOLS =
            new HashSet<String>(Arrays.asList("vault_search"));

    private static final AtomicLong sRequestCount = new AtomicLong(0);

    private ToolInvoker() {
    }

    static void recordRequest() {
        sRequestCount.incrementAndGet();
    }

    static long requestCount() {
        return sRequestCount.get();
    }

    static String instructions() {
        return FALLBACK_INSTRUCTIONS + "\n\n【模块自建工具】query_mcp_logs：查询 EGLC 0.17.0 本地结构化日志（mcp.tool.call / mcp.diag / mcp.bridge，支持级别、时间窗、target 前缀、关键字、游标分页与统计，已脱敏；不经过 WebView 桥，桥异常时也可查询）；"
                + "export_mcp_logs：按过滤条件导出 JSONL 到宿主私有日志目录 exports/，返回路径与条数；"
                + "mcp_status：查询 MCP 0.7.0 服务 / EGLC 日志健康状态。\n\n" + ERROR_ENVELOPE_NOTE;
    }

    private static long timeoutFor(String tool) {
        if (LONG_TOOLS.contains(tool)) return ModuleConfig.TOOL_TIMEOUT_LONG_MS;
        if (SEARCH_TOOLS.contains(tool)) return ModuleConfig.TOOL_TIMEOUT_SEARCH_MS;
        return ModuleConfig.TOOL_TIMEOUT_DEFAULT_MS;
    }

    /** 供 Kotlin 持有类调用：计数 → 桥调用 → 解包 / 统一错误格式。失败一律抛 RuntimeException。 */
    static Object callTool(String toolName, JSONObject args, boolean idempotent) {
        recordRequest();
        long t0 = System.currentTimeMillis();
        Object raw;
        try {
            raw = WebViewBridge.invoke(toolName, args == null ? new JSONObject() : args, timeoutFor(toolName), idempotent);
        } catch (WebViewBridge.BridgeException t) {
            String formatted = formatFromBridge(t, idempotent);
            EgLogStore.record(toolName, System.currentTimeMillis() - t0, false, formatted, args);
            throw new RuntimeException(formatted);
        } catch (Throwable t) {
            String formatted = formatFromThrowable(t, idempotent);
            EgLogStore.record(toolName, System.currentTimeMillis() - t0, false, formatted, args);
            throw new RuntimeException(formatted);
        }

        if (raw instanceof JSONObject) {
            JSONObject wrapper = (JSONObject) raw;
            if (wrapper.has("ok")) {
                if (!wrapper.optBoolean("ok", false)) {
                    String code = wrapper.optString("code", "").trim();
                    String error = wrapper.optString("error", "");
                    if (error == null || error.isEmpty()) error = wrapper.optString("message", "");
                    String msg = formatMessage(normalizeCode(code), error, defaultRecoverable(normalizeCode(code), idempotent), null);
                    EgLogStore.record(toolName, System.currentTimeMillis() - t0, false, msg, args);
                    throw new RuntimeException(msg);
                }
                Object data = wrapper.has("result") ? wrapper.opt("result") : wrapper;
                EgLogStore.record(toolName, System.currentTimeMillis() - t0, true, "", args);
                return data == JSONObject.NULL ? null : data;
            }
        }
        EgLogStore.record(toolName, System.currentTimeMillis() - t0, true, "", args);
        return raw;
    }

    // --------------------------------------------------------------------------------------
    // 错误语义归一化
    // --------------------------------------------------------------------------------------

    static String normalizeCode(String code) {
        String c = code == null ? "" : code.trim().toUpperCase(Locale.ROOT);
        if (c.isEmpty() || "UNKNOWN".equals(c)) c = "TOOL_ERROR";
        return c.replaceAll("[^A-Z0-9_]", "_");
    }

    static boolean defaultRecoverable(String code, boolean idempotent) {
        if (code == null) return false;
        String c = code.toUpperCase(Locale.ROOT);
        if (isTimeoutLikeCode(c) && !idempotent) return false;
        switch (c) {
            case "DEVICE_LOCKED":
            case "OBSIDIAN_NOT_FOREGROUND":
            case "BRIDGE_IN_FLIGHT":
            case "NO_WEBVIEW":
            case "BRIDGE_NOT_READY":
            case "APP_NOT_READY":
            case "JS_BRIDGE_TIMEOUT":
            case "BRIDGE_TIMEOUT":
            case "BRIDGE_EMPTY_RESULT":
            case "TIMEOUT":
            case "BRIDGE_ERROR":
            case "NETWORK_ERROR":
            case "NOT_FOUND":
                return true;
            default:
                return false;
        }
    }

    private static boolean isTimeoutLikeCode(String code) {
        return code != null && (code.contains("TIMEOUT") || "BRIDGE_EMPTY_RESULT".equals(code));
    }

    private static String formatFromBridge(WebViewBridge.BridgeException t, boolean idempotent) {
        String code = t.getCode();
        String raw = t.getMessage() == null ? "" : t.getMessage();
        if (code == null || code.isEmpty()) code = codeFromThrowableMessage(raw);
        boolean rec = defaultRecoverable(code, idempotent);
        if (!idempotent && isTimeoutLikeCode(code)) rec = false;
        return formatMessage(code, raw, rec, null);
    }

    private static String formatFromThrowable(Throwable t, boolean idempotent) {
        String raw = t == null ? "" : String.valueOf(t.getMessage() == null ? t.toString() : t.getMessage());
        String code = codeFromThrowableMessage(raw);
        boolean rec = defaultRecoverable(code, idempotent);
        if (!idempotent && isTimeoutLikeCode(code)) rec = false;
        return formatMessage(code, raw, rec, null);
    }

    static String codeFromThrowableMessage(String raw) {
        if (raw == null || raw.isEmpty()) return "TOOL_ERROR";
        int lb = raw.indexOf('[');
        if (lb >= 0) {
            int rb = raw.indexOf(']', lb + 1);
            if (rb > lb + 1 && rb - lb <= 40) {
                String c = raw.substring(lb + 1, rb).toUpperCase(Locale.ROOT);
                if (c.matches("[A-Z0-9_]+")) return c;
            }
        }
        for (String c : new String[]{
                "DEVICE_LOCKED", "OBSIDIAN_NOT_FOREGROUND", "BRIDGE_IN_FLIGHT",
                "NO_WEBVIEW", "APP_NOT_READY", "JS_BRIDGE_TIMEOUT", "BRIDGE_TIMEOUT", "BRIDGE_EMPTY_RESULT",
                "BRIDGE_NOT_READY", "BRIDGE_ERROR", "NOT_FOUND", "BAD_PARAM", "UNKNOWN_OP"}) {
            if (raw.contains(c)) return c;
        }
        if (raw.contains("TimeoutException") || raw.toLowerCase(Locale.ROOT).contains("timed out")) return "BRIDGE_TIMEOUT";
        return "TOOL_ERROR";
    }

    static String formatMessage(String code, String desc, boolean recoverable, java.util.List<String> hints) {
        String cleanCode = code == null || code.trim().isEmpty() ? "TOOL_ERROR" : code.trim().toUpperCase(Locale.ROOT);
        cleanCode = cleanCode.replaceAll("[^A-Z0-9_]", "_");
        String cleanDesc = cleanText(desc, 280);
        if (cleanDesc.isEmpty()) cleanDesc = defaultDescForCode(cleanCode);

        StringBuilder next = new StringBuilder();
        if (hints != null) {
            for (String h : hints) {
                String ch = cleanText(h, 160);
                if (ch.isEmpty()) continue;
                if (next.length() > 0) next.append("；");
                next.append(ch);
                if (next.length() > 360) break;
            }
        }
        if (next.length() == 0) next.append(defaultHintForCode(cleanCode, recoverable));

        String out = "[" + cleanCode + "] recoverable=" + (recoverable ? "true" : "false")
                + " | " + cleanDesc + " | 下一步: " + next;
        return sanitizeSingleLine(out);
    }

    private static String sanitizeSingleLine(String s) {
        String out = s.replace('\n', ' ').replace('\r', ' ').replace('\t', ' ')
                .replaceAll("\\s{2,}", " ").trim();
        return out.length() > 900 ? out.substring(0, 900) : out;
    }

    static String cleanText(String s, int maxLen) {
        if (s == null) return "";
        String out = s.trim();
        for (int i = 0; i < 3; i++) {
            if (out.startsWith("java.lang.RuntimeException: ")) out = out.substring("java.lang.RuntimeException: ".length()).trim();
            else if (out.startsWith("java.lang.Exception: ")) out = out.substring("java.lang.Exception: ".length()).trim();
            else break;
        }
        int idx = out.indexOf(": ");
        if (idx > 1 && idx <= 30) {
            String head = out.substring(0, idx);
            if (head.matches("[A-Z][A-Z0-9_]+")) out = out.substring(idx + 2).trim();
        }
        out = out.replace('{', '(').replace('}', ')');
        out = out.replace('\n', ' ').replace('\r', ' ').replaceAll("\\s{2,}", " ").trim();
        if (maxLen > 0 && out.length() > maxLen) out = out.substring(0, maxLen) + "…";
        return out;
    }

    private static String defaultDescForCode(String code) {
        switch (code) {
            case "DEVICE_LOCKED":
                return "手机当前熄屏/休眠或处于锁屏状态，Obsidian 的 WebView 被系统冻结，已拒绝下发桥调用";
            case "OBSIDIAN_NOT_FOREGROUND":
                return "Obsidian 当前不在前台或页面不可见，非幂等写请求已快速拒绝";
            case "BRIDGE_IN_FLIGHT":
                return "同一非幂等操作仍有上一笔未决请求在等待 Obsidian 响应，结果尚未确认";
            case "NO_WEBVIEW":
                return "未找到已注入桥接脚本的 Obsidian 页面 WebView";
            case "BRIDGE_NOT_READY":
                return "页面桥接尚未就绪（页面正在加载或跳转中）";
            case "APP_NOT_READY":
                return "vault 尚未打开，等待 Obsidian 知识库就绪";
            case "NOT_FOUND":
                return "目标 vault 路径不存在或已删除";
            case "BAD_PARAM":
                return "工具参数缺失或非法";
            case "NOT_SUPPORTED":
                return "该能力在当前 v0.2.3 模块内暂未实现";
            default:
                if (isTimeoutLikeCode(code)) return "等待 Obsidian WebView 桥返回超时或空响应";
                return "工具执行失败";
        }
    }

    private static String defaultHintForCode(String code, boolean recoverable) {
        switch (code) {
            case "DEVICE_LOCKED":
                return "请先解锁手机并打开 Obsidian（保持屏幕点亮、页面前台）后再重试；本次未向 WebView 发送任何脚本";
            case "OBSIDIAN_NOT_FOREGROUND":
                return "请先切回 Obsidian 并保持前台，再重试写操作；只读查询可先按需核对现状";
            case "BRIDGE_IN_FLIGHT":
                return "请勿立即重试！上一笔非幂等操作仍在等待响应，请先用 vault_list / vault_read 等只读工具核对是否已写入；待迟到结果返回或未决窗口过期后再决定是否补做";
            case "NO_WEBVIEW":
            case "BRIDGE_NOT_READY":
            case "APP_NOT_READY":
                return "请先在手机上打开 Obsidian 并进入 vault 主界面，待页面加载完成后再重试";
            case "NOT_FOUND":
                return "请先用 vault_list 核对路径是否存在；切勿重发已失效的路径";
            case "BAD_PARAM":
                return "请对照工具 schema 修正参数（必填项、枚举值、字段类型）后再调用";
            default:
                if (isTimeoutLikeCode(code)) {
                    return recoverable
                            ? "稍后重试；若连续超时，请确认手机已打开 Obsidian 且进程未被冻结后重试"
                            : "非幂等写请求结果未知，切勿盲目重发！请先调用只读工具核对是否已生效，确认未生效后再手动补做";
                }
                return recoverable ? "按上述原因处理后重试；持续失败可调用 query_mcp_logs 查看日志" : "请根据原因修正输入或环境后再调用，切勿原参数盲目重发";
        }
    }
}
