package io.github.elegantgeek.egobsidian;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import com.elegantgeek.egm.EgmNetworkAddress;
import com.elegantgeek.egm.EgmNetworkInterface;
import com.elegantgeek.egm.EgmNetworks;
import com.elegantgeek.egm.EgmToken;

/**
 * 嵌套面板配置持久化（私有 SharedPreferences {@code settings_json}），对接 EGM 0.7.0 具体 IPv4 地址列表绑定。
 *
 * <p>凭据红线：MCP token 单独存 {@link ModuleConfig#KEY_AUTH_TOKEN}，不进 settings_json、不进 vault、
 * 不被 MCP 工具读到、不写入日志；面板回包只含 {@link EgmToken#mask(String)} 脱敏值。</p>
 *
 * <p>配置 schema（JS 与原生共享，见 js/eg_obsidian_inject.js 的 DEFAULT_SETTINGS）：</p>
 * <pre>
 * mcp: {
 *   enabled: bool            // 默认 true
 *   port: int                // 默认 27125，1024..65535
 *   bindAddresses: string[]  // 默认 ["127.0.0.1"]；具体 IPv4 字面量列表，不自动叠加回环
 *   toolRead: bool           // 默认 true
 *   toolWrite: bool          // 默认 true
 *   toolDelete: bool         // 默认 true
 *   autoSaveActive: bool     // 默认 false
 * }
 * official: {
 *   hideEntries: bool, blockDomains: bool, disableCoreSync: bool  // 默认 true；schema&lt;4 一次性迁移为 true
 * }
 * logging: { enabled: bool, level: trace|debug|info|warn|error|fatal }
 * </pre>
 * <p>schema 5 起到移除旧版本 {@code keepalive} 字段；schema 6 起改为 {@code bindAddresses}
 * 并一次性迁移旧 {@code networkMode} / {@code selectedIps}（loopback→127.0.0.1；
 * selected→127.0.0.1+已选 IP；all→127.0.0.1+当前枚举到的非回环 IPv4）。</p>
 */
public final class SettingsStore {

    private static final Object LOCK = new Object();
    private static final Set<String> ALLOWED_LEVELS =
            new HashSet<String>(Arrays.asList("trace", "debug", "info", "warn", "error", "fatal"));
    /** 官方远端三开关；新装/字段缺失或非法时默认为 true，旧 schema 加载时一次性迁移为 true。 */
    static final String[] OFFICIAL_SWITCH_KEYS = {"hideEntries", "blockDomains", "disableCoreSync"};

    private static Context sAppContext;
    /** 早期配置 init 前读取时以默认值占位，避免 NPE。 */
    private static JSONObject sCache = defaults();

    private SettingsStore() {
    }

    /**
     * 初始化加载配置。容忍 Application.attach 早期 {@code getApplicationContext()} 为 null：
     * 此时不落盘，仅以默认结构占位，后续再次 init 时再读取真实持久化值。
     */
    public static void init(Context ctx) {
        Context app = null;
        if (ctx != null) {
            try {
                app = ctx.getApplicationContext();
            } catch (Throwable ignored) {
                app = null;
            }
        }
        synchronized (LOCK) {
            boolean hadContext = sAppContext != null;
            sAppContext = app;
            if (sCache == null || (!hadContext && app != null)) sCache = loadLocked();
        }
    }

    // --------------------------------------------------------------------------------------
    // 默认结构（与注入 JS 的 DEFAULT_SETTINGS 对齐）
    // --------------------------------------------------------------------------------------

    public static JSONObject defaults() {
        JSONObject d = new JSONObject();
        try {
            JSONObject mcp = new JSONObject();
            mcp.put("enabled", true);
            mcp.put("port", ModuleConfig.DEFAULT_PORT);
            mcp.put("bindAddresses", new JSONArray(Arrays.asList("127.0.0.1")));
            mcp.put("toolRead", true);
            mcp.put("toolWrite", true);
            mcp.put("toolDelete", true);
            mcp.put("autoSaveActive", false);
            d.put("mcp", mcp);

            JSONObject webdav = new JSONObject();
            webdav.put("url", "");
            webdav.put("username", "");
            webdav.put("password", "");
            webdav.put("remoteDir", "");
            webdav.put("enabledAuto", false);
            webdav.put("intervalSec", 300);
            webdav.put("excludes", String.join("\n",
                    ".obsidian/workspace*.json",
                    ".obsidian/eg-obsidian/",
                    ".obsidian/cache/",
                    ".obsidian/plugins/",
                    ".trash/",
                    ".git/",
                    ".DS_Store"));
            webdav.put("note", "");
            d.put("webdav", webdav);

            JSONObject official = new JSONObject();
            official.put("hideEntries", true);
            official.put("blockDomains", true);
            official.put("disableCoreSync", true);
            d.put("official", official);

            JSONObject logging = new JSONObject();
            logging.put("enabled", true);
            logging.put("level", "info");
            d.put("logging", logging);

            d.put("cryptoKeyB64", "");
            d.put("pendingFirstBackup", false);
            d.put("version", ModuleConfig.SERVICE_VERSION);
        } catch (Throwable ignored) {
        }
        return d;
    }

    private static JSONObject loadLocked() {
        JSONObject base = defaults();
        if (sAppContext != null) {
            try {
                SharedPreferences sp = sAppContext.getSharedPreferences(ModuleConfig.PREFS_NAME, Context.MODE_PRIVATE);
                String raw = sp.getString(ModuleConfig.KEY_SETTINGS_JSON, "");
                if (raw != null && !raw.trim().isEmpty()) {
                    JSONObject stored = new JSONObject(raw);
                    // 先迁移旧配置原始对象，再与默认值合并；避免默认 bindAddresses 掩盖旧 networkMode/selectedIps。
                    migrateLocked(stored);
                    JSONObject merged = deepMerge(base, stored);
                    int storedSchema = readSchemaLocked(sp);
                    if (storedSchema < ModuleConfig.PREFS_SCHEMA_VERSION) {
                        // schema<4：官方远端三开关一次性迁移为 true；schema 4/5 保留用户已设置的官方值；
                        // migrateLocked 已清理 keepalive 并把旧网络字段迁移为 bindAddresses。
                        if (storedSchema < 4) forceOfficialDefaultsTrue(merged);
                        validateAndClamp(merged);
                        persistLocked(merged);
                        EgObsidianModule.log("settings migrated schema " + storedSchema
                                + " -> " + ModuleConfig.PREFS_SCHEMA_VERSION
                                + (storedSchema < 4 ? " (official switches enabled once)" : " (schema upgraded)"));
                    } else {
                        validateAndClamp(merged);
                    }
                    return merged;
                }
            } catch (Throwable t) {
                EgObsidianModule.log("settings load failed", t);
            }
        }
        return base;
    }

    private static int readSchemaLocked(SharedPreferences sp) {
        try {
            Object v = sp.getAll().get(ModuleConfig.PREFS_SCHEMA_KEY);
            if (v instanceof Number) return ((Number) v).intValue();
        } catch (Throwable ignored) {
        }
        return 0;
    }

    /** 旧 schema 一次性迁移：官方远端三开关无论旧值如何均置 true（持久化由调用方负责）。 */
    private static void forceOfficialDefaultsTrue(JSONObject s) {
        validateOfficial(s, true);
    }

    /** 校验 official：缺失/非 boolean 补 true；forceTrue 时有效 boolean 也置 true，否则保留用户 false。 */
    private static void validateOfficial(JSONObject s, boolean forceTrue) {
        JSONObject official = s.optJSONObject("official");
        if (official == null) {
            official = new JSONObject();
            try {
                s.put("official", official);
            } catch (Throwable ignored) {
            }
        }
        for (String key : OFFICIAL_SWITCH_KEYS) {
            Object v = official.opt(key);
            if (forceTrue || !(v instanceof Boolean)) {
                try {
                    official.put(key, true);
                } catch (Throwable ignored) {
                }
            }
        }
    }

    /** 深拷贝当前设置（不含 token 字段）。 */
    public static JSONObject getSettingsCopy() {
        synchronized (LOCK) {
            JSONObject copy = clone(sCache);
            stripSecrets(copy);
            return copy;
        }
    }

    /**
     * 深度合并 patch 到当前设置，校验/规范化后落盘。
     *
     * @return 合并后的设置（已剥离 token）；失败返回 null（保持 JS 接口既有契约：JSONObject/null）
     */
    public static JSONObject savePatch(String patchJson) {
        synchronized (LOCK) {
            JSONObject patch;
            try {
                patch = patchJson == null || patchJson.trim().isEmpty() ? new JSONObject() : new JSONObject(patchJson);
            } catch (Throwable t) {
                EgObsidianModule.log("saveSettings patch parse failed", t);
                return null;
            }
            JSONObject merged = deepMerge(clone(sCache), patch);

            // mcp.token 特殊处理：空串 → 重置 token；非空忽略（不接收外部覆盖）。
            JSONObject mcp = merged.optJSONObject("mcp");
            if (mcp != null && mcp.has("token")) {
                String tokenField = mcp.optString("token", "").trim();
                mcp.remove("token");
                if (tokenField.isEmpty()) {
                    resetToken();
                }
            }

            migrateLocked(merged);
            validateAndClamp(merged);
            sCache = merged;
            persistLocked();
            JSONObject out = clone(merged);
            stripSecrets(out);
            return out;
        }
    }

    // --------------------------------------------------------------------------------------
    // 迁移：旧版网络字段 → bindAddresses（schema 6）
    // --------------------------------------------------------------------------------------

    /**
     * 旧配置迁移：
     * <ul>
     *   <li>schema 5（或更早）{@code networkMode=loopback} → {@code ["127.0.0.1"]}；</li>
     *   <li>{@code networkMode=selected} → {@code ["127.0.0.1"]} + 旧 {@code selectedIps}（保留已选 IP）；</li>
     *   <li>{@code networkMode=all} → {@code ["127.0.0.1"]} + 当前 {@link EgmNetworks#list()}
     *       枚举到的非回环 IPv4（迁移时刻的可用具体地址；枚举失败仅回环）；</li>
     *   <li>更早的 {@code bindLan / whitelistCsv} 先映射为等效旧模式再迁移。</li>
     * </ul>
     * 迁移后清理 {@code networkMode / selectedIps / bindLan / whitelistCsv / keepalive}。
     */
    private static void migrateLocked(JSONObject s) {
        try {
            JSONObject mcp = s.optJSONObject("mcp");
            if (mcp == null) {
                mcp = new JSONObject();
                s.put("mcp", mcp);
            }
            if (!mcp.has("bindAddresses") || mcp.isNull("bindAddresses")) {
                List<String> migrated = null;
                if (mcp.has("networkMode") || mcp.has("selectedIps")) {
                    String mode = mcp.optString("networkMode", "loopback").toLowerCase(Locale.ROOT);
                    if ("selected".equals(mode)) {
                        migrated = new ArrayList<String>();
                        migrated.add("127.0.0.1");
                        appendSelectedIps(mcp.optJSONArray("selectedIps"), migrated);
                    } else if ("all".equals(mode)) {
                        migrated = new ArrayList<String>();
                        migrated.add("127.0.0.1");
                        migrated.addAll(currentNonLoopbackIps());
                    } else {
                        migrated = new ArrayList<String>();
                        migrated.add("127.0.0.1");
                    }
                } else if (mcp.has("bindLan") || mcp.has("whitelistCsv")) {
                    boolean bindLan = mcp.optBoolean("bindLan", false);
                    List<String> oldIps = parseIpCsv(mcp.optString("whitelistCsv", ""));
                    migrated = new ArrayList<String>();
                    migrated.add("127.0.0.1");
                    if (bindLan) {
                        if (!oldIps.isEmpty()) migrated.addAll(oldIps);
                        else migrated.addAll(currentNonLoopbackIps());
                    }
                }
                if (migrated != null) mcp.put("bindAddresses", toJsonArray(migrated));
            }
            mcp.remove("networkMode");
            mcp.remove("selectedIps");
            mcp.remove("bindLan");
            mcp.remove("whitelistCsv");
            // schema 5：旧版 keepalive 字段已废弃，加载/保存时清理。
            s.remove("keepalive");
        } catch (Throwable ignored) {
        }
    }

    private static void appendSelectedIps(JSONArray raw, List<String> out) {
        if (raw == null) return;
        Set<String> seen = new LinkedHashSet<String>(out);
        for (int i = 0; i < raw.length(); i++) {
            String norm = validateIp(raw.optString(i, ""));
            if (norm != null && seen.add(norm)) out.add(norm);
        }
    }

    /**
     * 迁移 {@code all} 时枚举当前可用非回环 IPv4；失败返回空列表（由调用方保证回环）。
     * EGM 0.7.0 的 {@link EgmNetworkAddress} 不再提供回环专用标记，按地址字面量判断回环。
     */
    private static List<String> currentNonLoopbackIps() {
        List<String> out = new ArrayList<String>();
        try {
            Set<String> seen = new LinkedHashSet<String>();
            List<EgmNetworkInterface> ifaces = EgmNetworks.INSTANCE.list();
            if (ifaces != null) {
                for (EgmNetworkInterface ni : ifaces) {
                    if (ni == null || ni.getAddresses() == null) continue;
                    for (EgmNetworkAddress a : ni.getAddresses()) {
                        if (a == null) continue;
                        String rawAddr = a.getAddress() == null ? "" : a.getAddress().trim();
                        if ("127.0.0.1".equals(rawAddr)) continue;
                        String norm = validateIp(rawAddr);
                        if (norm != null && seen.add(norm)) out.add(norm);
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    // --------------------------------------------------------------------------------------
    // 校验 / 规范化
    // --------------------------------------------------------------------------------------

    private static void validateAndClamp(JSONObject s) {
        try {
            JSONObject mcp = s.optJSONObject("mcp");
            if (mcp == null) {
                mcp = defaults().getJSONObject("mcp");
                s.put("mcp", mcp);
            }
            // 端口：非法则保留默认 27125。
            int port = mcp.optInt("port", ModuleConfig.DEFAULT_PORT);
            if (port < 1024 || port > 65535) port = ModuleConfig.DEFAULT_PORT;
            mcp.put("port", port);

            // bindAddresses：逐个经 EgmNetworks.validateIpLiteral 校验；去重保序；空则回退仅回环。
            List<String> validAddresses = new ArrayList<String>();
            Set<String> seen = new LinkedHashSet<String>();
            int dropped = 0;
            JSONArray rawAddresses = mcp.optJSONArray("bindAddresses");
            if (rawAddresses != null) {
                for (int i = 0; i < rawAddresses.length(); i++) {
                    String norm = validateIp(rawAddresses.optString(i, ""));
                    if (norm == null) {
                        dropped++;
                        continue;
                    }
                    if (seen.add(norm)) validAddresses.add(norm);
                }
            }
            if (dropped > 0) {
                EgObsidianModule.log("mcp.bindAddresses: dropped " + dropped + " invalid IPv4 literal(s)");
            }
            if (validAddresses.isEmpty()) validAddresses.add("127.0.0.1");
            mcp.put("bindAddresses", toJsonArray(validAddresses));

            mcp.put("toolRead", mcp.optBoolean("toolRead", true));
            mcp.put("toolWrite", mcp.optBoolean("toolWrite", true));
            mcp.put("toolDelete", mcp.optBoolean("toolDelete", true));
            mcp.put("autoSaveActive", mcp.optBoolean("autoSaveActive", false));

            JSONObject webdav = s.optJSONObject("webdav");
            if (webdav == null) {
                webdav = defaults().getJSONObject("webdav");
                s.put("webdav", webdav);
            }
            int interval = webdav.optInt("intervalSec", 300);
            webdav.put("intervalSec", Math.max(20, interval));
            webdav.put("enabledAuto", webdav.optBoolean("enabledAuto", false));

            JSONObject logging = s.optJSONObject("logging");
            if (logging == null) {
                logging = defaults().getJSONObject("logging");
                s.put("logging", logging);
            }
            String level = logging.optString("level", "info").toLowerCase(Locale.ROOT);
            if (!ALLOWED_LEVELS.contains(level)) level = "info";
            logging.put("level", level);
            logging.put("enabled", logging.optBoolean("enabled", true));

            validateOfficial(s, false);

            s.put("version", ModuleConfig.SERVICE_VERSION);
        } catch (Throwable ignored) {
        }
    }

    private static List<String> parseIpCsv(String csv) {
        List<String> out = new ArrayList<String>();
        if (csv == null || csv.trim().isEmpty()) return out;
        Set<String> seen = new LinkedHashSet<String>();
        int dropped = 0;
        for (String part : csv.split(",")) {
            String norm = validateIp(part);
            if (norm == null) {
                dropped++;
                continue;
            }
            if (seen.add(norm)) out.add(norm);
        }
        if (dropped > 0) {
            EgObsidianModule.log("whitelist: dropped " + dropped + " invalid IP literal(s)");
        }
        return out;
    }

    /** 校验单个 IPv4 字面量；合法返回规范化地址，非法返回 null。 */
    private static String validateIp(String raw) {
        if (raw == null) return null;
        try {
            String norm = EgmNetworks.INSTANCE.validateIpLiteral(raw);
            return norm == null || norm.isEmpty() ? null : norm;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static JSONArray toJsonArray(List<String> ips) {
        JSONArray arr = new JSONArray();
        for (String ip : ips) arr.put(ip);
        return arr;
    }

    private static void persistLocked() {
        persistLocked(sCache);
    }

    private static void persistLocked(JSONObject settings) {
        if (sAppContext == null || settings == null) return;
        try {
            sAppContext.getSharedPreferences(ModuleConfig.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putInt(ModuleConfig.PREFS_SCHEMA_KEY, ModuleConfig.PREFS_SCHEMA_VERSION)
                    .putString(ModuleConfig.KEY_SETTINGS_JSON, settings.toString())
                    .apply();
        } catch (Throwable t) {
            EgObsidianModule.log("settings persist failed", t);
        }
    }

    private static void stripSecrets(JSONObject s) {
        if (s == null) return;
        JSONObject mcp = s.optJSONObject("mcp");
        if (mcp != null) mcp.remove("token");
        // 注：webdav.password / cryptoKeyB64 保留给本地面板回包；MCP 工具不读取本类。
    }

    // --------------------------------------------------------------------------------------
    // 读取便捷访问
    // --------------------------------------------------------------------------------------

    public static boolean getMcpEnabled() {
        synchronized (LOCK) {
            return sCache.optJSONObject("mcp").optBoolean("enabled", true);
        }
    }

    public static int getPort() {
        synchronized (LOCK) {
            return sCache.optJSONObject("mcp").optInt("port", ModuleConfig.DEFAULT_PORT);
        }
    }

    /** 已保存的监听 IPv4 地址列表（具体地址，去重保序，默认 ["127.0.0.1"]）。 */
    public static List<String> getBindAddresses() {
        synchronized (LOCK) {
            List<String> out = new ArrayList<String>();
            JSONArray arr = sCache.optJSONObject("mcp").optJSONArray("bindAddresses");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    String v = arr.optString(i, "");
                    if (!v.isEmpty()) out.add(v);
                }
            }
            if (out.isEmpty()) out.add("127.0.0.1");
            return out;
        }
    }

    /** bindAddresses 的 JSONArray 形式（供 JS 接口 / 状态回包直接使用）。 */
    public static JSONArray getBindAddressesJson() {
        synchronized (LOCK) {
            return toJsonArray(getBindAddresses());
        }
    }

    public static boolean getToolRead() {
        synchronized (LOCK) {
            return sCache.optJSONObject("mcp").optBoolean("toolRead", true);
        }
    }

    public static boolean getToolWrite() {
        synchronized (LOCK) {
            return sCache.optJSONObject("mcp").optBoolean("toolWrite", true);
        }
    }

    public static boolean getToolDelete() {
        synchronized (LOCK) {
            return sCache.optJSONObject("mcp").optBoolean("toolDelete", true);
        }
    }

    public static boolean isLoggingEnabled() {
        synchronized (LOCK) {
            JSONObject l = sCache.optJSONObject("logging");
            return l == null || l.optBoolean("enabled", true);
        }
    }

    public static String getLoggingLevel() {
        synchronized (LOCK) {
            JSONObject l = sCache.optJSONObject("logging");
            String level = l == null ? "info" : l.optString("level", "info");
            return ALLOWED_LEVELS.contains(level) ? level : "info";
        }
    }

    // --------------------------------------------------------------------------------------
    // Token（单独私有 key，不进 settings_json）
    // --------------------------------------------------------------------------------------

    public static String getAuthToken() {
        if (sAppContext == null) return "";
        try {
            String t = sAppContext.getSharedPreferences(ModuleConfig.PREFS_NAME, Context.MODE_PRIVATE)
                    .getString(ModuleConfig.KEY_AUTH_TOKEN, "");
            return t == null ? "" : t.trim();
        } catch (Throwable t) {
            return "";
        }
    }

    public static boolean hasAuthToken() {
        return !getAuthToken().isEmpty();
    }

    public static String ensureAuthToken() {
        String cur = getAuthToken();
        if (!cur.isEmpty()) return cur;
        String token = EgmToken.generate();
        persistToken(token);
        return token;
    }

    public static String resetToken() {
        String token = EgmToken.generate();
        persistToken(token);
        return token;
    }

    private static void persistToken(String token) {
        if (sAppContext == null) return;
        try {
            sAppContext.getSharedPreferences(ModuleConfig.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit().putString(ModuleConfig.KEY_AUTH_TOKEN, token == null ? "" : token).apply();
        } catch (Throwable t) {
            EgObsidianModule.log("token persist failed", t);
        }
    }

    /** 展示用脱敏 token（带 Bearer 前缀）；状态 / 日志只允许使用本方法结果。 */
    public static String getMaskedToken() {
        String t = getAuthToken();
        if (t.isEmpty()) return "";
        return "Bearer " + EgmToken.mask(t);
    }

    // --------------------------------------------------------------------------------------
    // JSON 深合并 / 克隆
    // --------------------------------------------------------------------------------------

    static JSONObject clone(JSONObject o) {
        JSONObject out = new JSONObject();
        if (o == null) return out;
        for (Iterator<String> it = o.keys(); it.hasNext(); ) {
            String k = it.next();
            try {
                out.put(k, cloneValue(o.opt(k)));
            } catch (Throwable ignored) {
            }
        }
        return out;
    }

    private static Object cloneValue(Object v) {
        if (v instanceof JSONObject) return clone((JSONObject) v);
        if (v instanceof JSONArray) {
            JSONArray arr = (JSONArray) v;
            JSONArray out = new JSONArray();
            for (int i = 0; i < arr.length(); i++) out.put(cloneValue(arr.opt(i)));
            return out;
        }
        return v;
    }

    static JSONObject deepMerge(JSONObject base, JSONObject over) {
        if (over == null) return base;
        for (Iterator<String> it = over.keys(); it.hasNext(); ) {
            String k = it.next();
            Object ov = over.opt(k);
            Object bv = base.opt(k);
            try {
                if (ov instanceof JSONObject && bv instanceof JSONObject) {
                    base.put(k, deepMerge((JSONObject) bv, (JSONObject) ov));
                } else {
                    base.put(k, cloneValue(ov));
                }
            } catch (Throwable ignored) {
            }
        }
        return base;
    }
}
