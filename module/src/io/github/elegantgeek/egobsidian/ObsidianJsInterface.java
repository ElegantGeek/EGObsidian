package io.github.elegantgeek.egobsidian;

import android.app.KeyguardManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.PersistableBundle;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 注入到 Obsidian WebView 的 JS 接口（固定名 {@code EGObsidianNative}）。
 *
 * <p>契约（对齐注入 JS）：
 * <ul>
 *   <li>{@code getBridgeState()} → {@code {ok, settings, runtime}}；settings 不含 MCP token；</li>
 *   <li>{@code saveSettings(json)} → 嵌套深合并落盘，返回 {@code {ok, settings, runtime}}；</li>
 *   <li>{@code resetToken()} / {@code copyAiConfig()} / {@code copyAuthorization()} / {@code copyText(text)}；</li>
 *   <li>{@code log(level, msg)} 转发本地日志到 EGLC {@code ui.log}（六级别、脱敏）；{@code postResult(id, payload)} 异步结果回包（id 为 String）；</li>
 *   <li>{@code queryLogs(requestJson)} / {@code exportLogs(requestJson)}：EGLC 0.17.0 结构化日志查询（游标分页/统计）与 JSONL 导出；</li>
 *   <li>{@code getNetworkCandidates()}：枚举可选具体 IPv4 网卡（EGM 0.6.0 纯 IPv4）。</li>
 * </ul>
 *
 * <p>凭据红线：token 只存私有 prefs 单独 key，不进 settings、不进日志、不写入 vault；剪贴板内容标记 IS_SENSITIVE。</p>
 */
public final class ObsidianJsInterface {
    public static final ObsidianJsInterface INSTANCE = new ObsidianJsInterface();

    private ObsidianJsInterface() {
    }

    // --------------------------------------------------------------------------------------
    // 新契约
    // --------------------------------------------------------------------------------------

    /** 面板读取状态：settings（剥离 token）+ runtime（服务 / 设备）。 */
    @JavascriptInterface
    public String getBridgeState() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("settings", SettingsStore.getSettingsCopy());
            o.put("runtime", buildRuntime());
            return o.toString();
        } catch (Throwable t) {
            return errorJson("读取状态失败: " + t);
        }
    }

    /** 嵌套深合并 patch 并持久化；返回不含 token 的合并后设置与最新 runtime。 */
    @JavascriptInterface
    public String saveSettings(String settingsJson) {
        try {
            JSONObject out = EgObsidianModule.saveSettingsPatch(settingsJson);
            if (out == null) return errorJson("配置保存失败，请重试");
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("settings", out);
            o.put("runtime", buildRuntime());
            return o.toString();
        } catch (Throwable t) {
            return errorJson("保存配置失败: " + t);
        }
    }

    /** 重置 Bearer 令牌并在运行中服务生效；只回 runtime，不回完整令牌。 */
    @JavascriptInterface
    public String resetToken() {
        try {
            String token = EgObsidianModule.resetAuthToken();
            if (token == null || token.isEmpty()) return errorJson("令牌重置失败，请重试");
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("runtime", buildRuntime());
            return o.toString();
        } catch (Throwable t) {
            return errorJson("重置令牌失败: " + t);
        }
    }

    /** 复制完整 Authorization 请求头值（Bearer <token>）到剪贴板。 */
    @JavascriptInterface
    public String copyAuthorization() {
        try {
            String token = EgObsidianModule.getAuthToken();
            if (token == null || token.isEmpty()) return errorJson("尚未生成令牌，请先开启 MCP 服务");
            if (!copyToClipboardSync("Bearer " + token, "MCP Authorization")) {
                return errorJson("复制失败，请重试");
            }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            return o.toString();
        } catch (Throwable t) {
            return errorJson("复制失败: " + t);
        }
    }

    /** 复制带实时 token 与实际端点的 AI 客户端配置到剪贴板。 */
    @JavascriptInterface
    public String copyAiConfig() {
        try {
            if (!EgObsidianModule.isMcpEnabled()) return errorJson("请先开启 MCP 服务再复制");
            if (!EgmService.isRunning()) {
                String lastError = EgmService.getLastError();
                return errorJson(lastError != null && !lastError.isEmpty()
                        ? lastError : "MCP 服务尚未运行，请稍后重试或重新开启 MCP 服务");
            }
            String token = SettingsStore.ensureAuthToken();
            if (token == null || token.isEmpty()) return errorJson("生成令牌失败，请重试");
            if (!EgmService.syncAuthTokenAndWait(token, 5000L)) {
                return errorJson("MCP 服务尚未运行，请稍后重试或重新开启 MCP 服务");
            }
            String text = EgmService.buildClientPrompt();
            if (text == null || text.isEmpty()) return errorJson("复制失败，请重试");
            if (!copyToClipboardSync(text, "Obsidian MCP 配置")) {
                return errorJson("复制失败，请重试");
            }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            return o.toString();
        } catch (Throwable t) {
            return errorJson("复制失败: " + t);
        }
    }

    /** 通用文本复制（面板通用用途；标记敏感剪贴板）。 */
    @JavascriptInterface
    public void copyText(String text) {
        try {
            copyToClipboardSync(text == null ? "" : text, "EGObsidian");
        } catch (Throwable ignored) {
        }
    }

    /** JS 侧日志转发：level=trace/debug/info/warn/error/fatal；正文脱敏后写入 EGLC ui.log。 */
    @JavascriptInterface
    public void log(String level, String msg) {
        try {
            String lv = level == null ? "info" : level.trim().toLowerCase();
            EgLogStore.recordUi(lv, msg == null ? "" : msg);
        } catch (Throwable ignored) {
        }
    }

    /** 异步桥结果回包：callbackId 为 String（JS 侧已转字符串）。 */
    @JavascriptInterface
    public void postResult(String id, String payload) {
        WebViewBridge.onJsResult(id, payload);
    }

    // --------------------------------------------------------------------------------------
    // 旧方法别名（兼容旧面板；内部走新 settings 逻辑）
    // --------------------------------------------------------------------------------------

    @JavascriptInterface
    public String getPanelEnv() {
        return getBridgeState();
    }

    @JavascriptInterface
    public String setMcpEnabled(boolean enabled) {
        try {
            return saveSettings("{\"mcp\":{\"enabled\":" + enabled + "}}");
        } catch (Throwable t) {
            return errorJson("保存开关失败: " + t);
        }
    }

    @JavascriptInterface
    public String setMcpPort(int port) {
        if (port < 1024 || port > 65535) return errorJson("端口范围需为 1024–65535");
        try {
            JSONObject patch = new JSONObject().put("mcp", new JSONObject().put("port", port));
            return saveSettings(patch.toString());
        } catch (Throwable t) {
            return errorJson("保存端口失败: " + t);
        }
    }

    /** 枚举当前手机可选的具体 IPv4 网卡地址（EGM 0.7.0：EgmNetworks.list() 含 127.0.0.1 且已去重，全部作为普通可选项）。 */
    @JavascriptInterface
    public String getNetworkCandidates() {
        try {
            int port = EgmService.getBoundPort();
            if (port <= 0) port = SettingsStore.getPort();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("port", port);
            out.put("items", networkItems(port));
            return out.toString();
        } catch (Throwable t) {
            return errorJson("读取网卡列表失败: " + t);
        }
    }

    @JavascriptInterface
    public void logUi(String msg) {
        log("info", msg);
    }

    /** 面板日志：EGLC 0.17.0 查询（请求 JSON 同 query_mcp_logs，默认附带 stats）。 */
    @JavascriptInterface
    public String queryLogs(String requestJson) {
        try {
            JSONObject req = parseRequestObject(requestJson);
            if (!req.has("includeStats")) req.put("includeStats", true);
            return EgLogStore.queryJson(req.toString()).toString();
        } catch (Throwable t) {
            return errorJson("查询日志失败: " + t);
        }
    }

    /** 面板导出：EGLC 0.17.0 导出到宿主私有 exports/，默认导出全部匹配记录（limit=0）。 */
    @JavascriptInterface
    public String exportLogs(String requestJson) {
        try {
            JSONObject req = parseRequestObject(requestJson);
            if (!req.has("limit")) req.put("limit", 0);
            if (!req.has("order")) req.put("order", "oldest");
            return EgLogStore.exportJson(req.toString()).toString();
        } catch (Throwable t) {
            return errorJson("导出日志失败: " + t);
        }
    }

    private static JSONObject parseRequestObject(String requestJson) {
        if (requestJson == null) return new JSONObject();
        String s = requestJson.trim();
        if (s.isEmpty()) return new JSONObject();
        if (!s.startsWith("{")) {
            // 兼容旧调用 queryLogs(50) / queryLogs("50")
            JSONObject o = new JSONObject();
            try {
                o.put("limit", Double.parseDouble(s));
            } catch (Throwable ignored) {
            }
            return o;
        }
        try {
            return new JSONObject(s);
        } catch (Throwable t) {
            return new JSONObject();
        }
    }

    // --------------------------------------------------------------------------------------
    // runtime 组装
    // --------------------------------------------------------------------------------------

    private static JSONObject buildRuntime() throws Exception {
        JSONObject rt = new JSONObject();
        boolean enabled = SettingsStore.getMcpEnabled();
        boolean running = EgmService.isRunning();
        boolean starting = EgmService.isStarting();
        int port = SettingsStore.getPort();
        int boundPort = EgmService.getBoundPort();
        int effectivePort = boundPort > 0 ? boundPort : port;
        JSONArray bindAddresses = SettingsStore.getBindAddressesJson();
        JSONArray effectiveBindAddresses = new JSONArray();
        for (String ip : EgmService.getEffectiveBindAddresses()) effectiveBindAddresses.put(ip);
        JSONArray effectiveAddrs = new JSONArray();
        for (String a : EgmService.getEffectiveAddrs()) effectiveAddrs.put(a);
        JSONArray availableIps = networkItems(effectivePort);

        rt.put("running", running);
        rt.put("starting", starting);
        rt.put("port", port);
        rt.put("boundPort", boundPort);
        rt.put("effectivePort", effectivePort);
        rt.put("bindAddresses", bindAddresses);
        rt.put("effectiveBindAddresses", effectiveBindAddresses);
        rt.put("effectiveAddrs", effectiveAddrs);
        rt.put("availableIps", availableIps);
        rt.put("lastError", EgmService.getLastError() == null ? "" : EgmService.getLastError());
        rt.put("webviewReady", WebViewBridge.hasWebView());
        rt.put("requestCount", EgmService.getRequestCount());
        rt.put("toolsCount", EgmService.getToolsCount());
        rt.put("tokenMask", SettingsStore.getMaskedToken());
        rt.put("hasToken", SettingsStore.hasAuthToken());
        rt.put("moduleVersion", BuildInfo.VERSION_NAME);
        rt.put("moduleVersionCode", BuildInfo.VERSION_CODE);
        rt.put("device", deviceDescription());
        rt.put("locked", deviceLocked());

        rt.put("mcpStatus", mcpStatus(enabled, running, starting, effectiveAddrs));
        return rt;
    }

    /**
     * 枚举可用具体 IPv4 网卡（EGM 0.7.0：{@code EgmNetworks.list()} 已含 127.0.0.1 且去重；
     * 127.0.0.1 不再特殊过滤，统一作为普通候选返回，至少保留回环一项）。
     */
    private static JSONArray networkItems(int port) {
        JSONArray arr = new JSONArray();
        try {
            java.util.Set<String> seen = new java.util.HashSet<String>();
            java.util.List<com.elegantgeek.egm.EgmNetworkInterface> ifaces =
                    com.elegantgeek.egm.EgmNetworks.INSTANCE.list();
            if (ifaces != null) {
                for (com.elegantgeek.egm.EgmNetworkInterface ni : ifaces) {
                    if (ni == null || ni.getAddresses() == null) continue;
                    String iface = ni.getName() == null ? "" : ni.getName();
                    String disp = ni.getDisplayName() == null ? "" : ni.getDisplayName().trim();
                    for (com.elegantgeek.egm.EgmNetworkAddress a : ni.getAddresses()) {
                        if (a == null || a.getAddress() == null) continue;
                        String rawIp = a.getAddress().trim();
                        if (rawIp.isEmpty() || rawIp.indexOf(':') >= 0) continue;
                        String ip;
                        try {
                            ip = com.elegantgeek.egm.EgmNetworks.INSTANCE.validateIpLiteral(rawIp);
                        } catch (Throwable invalid) {
                            continue;
                        }
                        if (ip == null || ip.isEmpty() || !seen.add(ip)) continue;
                        JSONObject it = new JSONObject();
                        it.put("ip", ip);
                        it.put("family", "IPv4");
                        String addrIface = a.getInterfaceName() == null ? iface : a.getInterfaceName();
                        it.put("iface", addrIface);
                        String label = !disp.isEmpty() ? disp : (a.getDisplayName() != null ? a.getDisplayName() : iface);
                        if ("127.0.0.1".equals(ip) && (label == null || label.isEmpty())) label = "本机回环";
                        it.put("label", label);
                        try {
                            it.put("url", a.endpoint(port, ModuleConfig.MCP_PATH));
                        } catch (Throwable t) {
                            it.put("url", "http://" + ip + ":" + port + ModuleConfig.MCP_PATH);
                        }
                        arr.put(it);
                    }
                }
            }
            // 防御兜底：EgmNetworks.list() 异常/为空时仍提供普通回环候选，避免 UI 无地址可选。
            if (!seen.contains("127.0.0.1")) {
                JSONObject lo = new JSONObject();
                lo.put("ip", "127.0.0.1");
                lo.put("family", "IPv4");
                lo.put("iface", "lo");
                lo.put("label", "本机回环");
                lo.put("url", "http://127.0.0.1:" + port + ModuleConfig.MCP_PATH);
                arr.put(lo);
            }
        } catch (Throwable t) {
            EgObsidianModule.log("networkItems failed: " + t);
        }
        return arr;
    }

    private static String mcpStatus(boolean enabled, boolean running, boolean starting,
                                    JSONArray effectiveAddrs) {
        if (!enabled) return "未启用";
        if (starting) return "启动中";
        if (running) {
            StringBuilder sb = new StringBuilder("运行中 ");
            int n = effectiveAddrs == null ? 0 : effectiveAddrs.length();
            for (int i = 0; i < n; i++) {
                if (i > 0) sb.append(", ");
                sb.append(effectiveAddrs.optString(i));
            }
            if (n == 0) sb.append("127.0.0.1");
            return sb.toString();
        }
        String err = EgmService.getLastError();
        return err == null || err.isEmpty() ? "错误: 服务未运行" : "错误: " + err;
    }

    private static String deviceDescription() {
        try {
            String model = Build.MODEL == null ? "unknown" : Build.MODEL;
            return model + " (Android " + Build.VERSION.RELEASE + ", SDK " + Build.VERSION.SDK_INT + ")";
        } catch (Throwable t) {
            return "unknown";
        }
    }

    private static boolean deviceLocked() {
        Context ctx = EgObsidianModule.getAppContext();
        if (ctx == null) return false;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) return true;
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) return true;
        } catch (Throwable ignored) {
        }
        return false;
    }

    // --------------------------------------------------------------------------------------
    // 剪贴板
    // --------------------------------------------------------------------------------------

    private static ClipData buildSensitiveClip(String label, String value) {
        ClipData clip = ClipData.newPlainText(label, value);
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
                clip.getDescription().setExtras(extras);
            } catch (Throwable ignored) {
            }
        }
        return clip;
    }

    private static boolean copyToClipboardSync(final String text, final String label) {
        try {
            final Context ctx = EgObsidianModule.getAppContext();
            if (ctx == null) return false;
            final ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) return false;
            final String value = text == null ? "" : text;
            if (Looper.myLooper() == Looper.getMainLooper()) {
                cm.setPrimaryClip(buildSensitiveClip(label, value));
                return true;
            }
            final CountDownLatch latch = new CountDownLatch(1);
            final boolean[] ok = new boolean[]{false};
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        cm.setPrimaryClip(buildSensitiveClip(label, value));
                        ok[0] = true;
                    } catch (Throwable t) {
                        EgObsidianModule.log("copyToClipboard failed", t);
                    } finally {
                        latch.countDown();
                    }
                }
            });
            try {
                latch.await(1000L, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            return ok[0];
        } catch (Throwable t) {
            EgObsidianModule.log("copyToClipboard setup failed", t);
            return false;
        }
    }

    private static String errorJson(String msg) {
        try {
            return new JSONObject().put("ok", false).put("error", msg == null ? "" : msg).toString();
        } catch (Throwable ignored) {
            return "{\"ok\":false,\"error\":\"unknown\"}";
        }
    }
}
