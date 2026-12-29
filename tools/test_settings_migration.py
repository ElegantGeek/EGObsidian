#!/usr/bin/env python3
"""Host-side migration test for EGObsidian SettingsStore (schema 3/4/5 -> 6).

Compiles the real SettingsStore.java + ModuleConfig.java against minimal Android
SharedPreferences stubs, org.json and EGM 0.7.0 network stubs, then verifies:
  1. fresh install defaults: official.* all true; keepalive absent;
     mcp.bindAddresses == ["127.0.0.1"]; no legacy network fields;
  2. old schema (0/2/3) stored false -> official all true, schema 6 persisted,
     legacy keepalive removed, bindAddresses default ["127.0.0.1"];
  3. schema 4 -> 6 preserves user official values, removes keepalive, schema 6;
  4. schema 5 -> 6 network migration:
       loopback -> ["127.0.0.1"];
       selected -> ["127.0.0.1", ...valid selectedIps] (keeps offline selected IPs);
       all -> ["127.0.0.1", ...current non-loopback IPv4 from EgmNetworks.list()];
       legacy bindLan/whitelistCsv -> equivalent mapping;
     legacy fields networkMode/selectedIps/bindLan/whitelistCsv cleaned;
     official three switches false preserved;
  5. schema 6 valid false preserved; invalid types repaired true;
     bindAddresses invalid entries dropped/deduped, empty -> ["127.0.0.1"];
  6. savePatch updates bindAddresses as JSON array, invalid values dropped,
     reload preserves values and schema 6.

Usage:
  python3 tools/test_settings_migration.py [--json-jar PATH] [--keep]
"""

import argparse
import glob
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def find_json_jar(explicit):
    if explicit:
        return explicit
    patterns = [
        os.path.expanduser("~/.gradle/caches/modules-2/files-2.1/org.json/json/*/*/json-*.jar"),
    ]
    for pat in patterns:
        hits = sorted(glob.glob(pat))
        if hits:
            return hits[-1]
    return None


JAVA_SOURCES = {
    "android/content/Context.java": r'''
package android.content;

public class Context {
    public static final int MODE_PRIVATE = 0;
    private final SharedPreferences prefs;
    public Context(SharedPreferences prefs) { this.prefs = prefs; }
    public SharedPreferences getSharedPreferences(String name, int mode) { return prefs; }
    public Context getApplicationContext() { return this; }
}
''',
    "android/content/SharedPreferences.java": r'''
package android.content;

import java.util.Map;

public interface SharedPreferences {
    String getString(String key, String defValue);
    Map<String, Object> getAll();
    Editor edit();

    interface Editor {
        Editor putInt(String key, int value);
        Editor putString(String key, String value);
        void apply();
    }
}
''',
    "com/elegantgeek/egm/EgmNetworkAddress.java": r'''
package com.elegantgeek.egm;

public final class EgmNetworkAddress {
    private final String address, interfaceName, displayName;
    public EgmNetworkAddress(String address, String interfaceName, String displayName) {
        this.address = address; this.interfaceName = interfaceName;
        this.displayName = displayName;
    }
    public String getAddress() { return address; }
    public String getInterfaceName() { return interfaceName; }
    public String getDisplayName() { return displayName; }
}
''',
    "com/elegantgeek/egm/EgmNetworkInterface.java": r'''
package com.elegantgeek.egm;

import java.util.List;

public final class EgmNetworkInterface {
    private final String name, displayName;
    private final List<EgmNetworkAddress> addresses;
    public EgmNetworkInterface(String name, String displayName, List<EgmNetworkAddress> addresses) {
        this.name = name; this.displayName = displayName; this.addresses = addresses;
    }
    public String getName() { return name; }
    public String getDisplayName() { return displayName; }
    public List<EgmNetworkAddress> getAddresses() { return addresses; }
}
''',
    "com/elegantgeek/egm/EgmNetworks.java": r'''
package com.elegantgeek.egm;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Host stub matching EGM 0.7.0 EgmNetworks API (single object-style INSTANCE; list includes 127.0.0.1, 3-arg EgmNetworkAddress). */
public final class EgmNetworks {
    public static final EgmNetworks INSTANCE = new EgmNetworks();

    public List<EgmNetworkInterface> list() {
        List<EgmNetworkAddress> lo = new ArrayList<EgmNetworkAddress>();
        lo.add(new EgmNetworkAddress("127.0.0.1", "lo", "Loopback"));
        List<EgmNetworkAddress> eth = new ArrayList<EgmNetworkAddress>();
        eth.add(new EgmNetworkAddress("192.168.1.226", "wlan0", "Wi-Fi"));
        List<EgmNetworkAddress> tun = new ArrayList<EgmNetworkAddress>();
        tun.add(new EgmNetworkAddress("10.8.0.2", "tun0", "VPN"));
        tun.add(new EgmNetworkAddress("192.168.1.226", "tun0", "VPN dup"));
        return Arrays.asList(
                new EgmNetworkInterface("lo", "Loopback", lo),
                new EgmNetworkInterface("wlan0", "Wi-Fi", eth),
                new EgmNetworkInterface("tun0", "VPN", tun));
    }

    public String validateIpLiteral(String raw) {
        if (raw == null) throw new IllegalArgumentException("null");
        String ip = raw.trim();
        String[] p = ip.split("\\.");
        if (p.length != 4) throw new IllegalArgumentException("bad ip: " + raw);
        int[] n = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!p[i].matches("[0-9]{1,3}")) throw new IllegalArgumentException("bad octet");
            n[i] = Integer.parseInt(p[i]);
            if (n[i] > 255) throw new IllegalArgumentException("octet > 255");
        }
        if (n[0] == 0) throw new IllegalArgumentException("wildcard/zero rejected");
        if (n[0] == 169 && n[1] == 254) throw new IllegalArgumentException("link-local rejected");
        if (n[0] >= 224 && n[0] <= 239) throw new IllegalArgumentException("multicast rejected");
        if (n[0] == 255 && n[1] == 255 && n[2] == 255 && n[3] == 255) throw new IllegalArgumentException("broadcast rejected");
        return ip;
    }
}
''',
    "com/elegantgeek/egm/EgmToken.java": r'''
package com.elegantgeek.egm;

public final class EgmToken {
    public static String generate() { return "egm_host_test_token"; }
    public static String mask(String token) { return "egm_****"; }
}
''',
    "io/github/elegantgeek/egobsidian/EgObsidianModule.java": r'''
package io.github.elegantgeek.egobsidian;

public final class EgObsidianModule {
    public static void log(String message) {}
    public static void log(String message, Throwable t) {}
}
''',
    "io/github/elegantgeek/egobsidian/SettingsMigrationTest.java": r'''
package io.github.elegantgeek.egobsidian;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public final class SettingsMigrationTest {

    private static final String[] OFFICIAL_KEYS = {"hideEntries", "blockDomains", "disableCoreSync"};
    private static final String[] LEGACY_NET_KEYS = {"networkMode", "selectedIps", "bindLan", "whitelistCsv"};

    static final class FakePrefs implements SharedPreferences {
        final Map<String, Object> map = new HashMap<String, Object>();

        public String getString(String key, String defValue) {
            Object v = map.get(key);
            return v instanceof String ? (String) v : defValue;
        }

        public Map<String, Object> getAll() { return new HashMap<String, Object>(map); }

        public Editor edit() {
            return new Editor() {
                public Editor putInt(String key, int value) { map.put(key, Integer.valueOf(value)); return this; }
                public Editor putString(String key, String value) { map.put(key, value); return this; }
                public void apply() { }
            };
        }
    }

    private static void resetStatics() throws Exception {
        Field ctx = SettingsStore.class.getDeclaredField("sAppContext");
        ctx.setAccessible(true);
        ctx.set(null, null);
        Field cache = SettingsStore.class.getDeclaredField("sCache");
        cache.setAccessible(true);
        cache.set(null, SettingsStore.defaults());
    }

    private static void check(boolean cond, String message) {
        if (!cond) throw new AssertionError(message);
    }

    private static List<String> strList(JSONArray arr) throws Exception {
        List<String> out = new ArrayList<String>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) out.add(arr.getString(i));
        return out;
    }

    private static void assertBindAddresses(JSONObject s, List<String> expected, String ctx) throws Exception {
        JSONObject m = s.getJSONObject("mcp");
        check(m.has("bindAddresses"), ctx + ": mcp.bindAddresses 缺失");
        Object raw = m.opt("bindAddresses");
        check(raw instanceof JSONArray, ctx + ": bindAddresses 不是 JSONArray: " + raw);
        List<String> got = strList((JSONArray) raw);
        check(got.equals(expected), ctx + ": bindAddresses 期望 " + expected + " 实际 " + got);
        for (String k : LEGACY_NET_KEYS) {
            check(!m.has(k), ctx + ": 旧网络字段未清理: " + k);
        }
    }

    private static void assertOfficial(JSONObject s, boolean expected, String ctx) throws Exception {
        JSONObject o = s.getJSONObject("official");
        for (String k : OFFICIAL_KEYS) {
            Object v = o.opt(k);
            check(v instanceof Boolean, ctx + ": official." + k + " 不是 boolean: " + v);
            check(((Boolean) v).booleanValue() == expected,
                    ctx + ": official." + k + " 期望 " + expected + " 实际 " + v);
        }
    }

    private static JSONObject persistedJson(FakePrefs prefs) throws Exception {
        Object raw = prefs.map.get(ModuleConfig.KEY_SETTINGS_JSON);
        check(raw instanceof String, "settings_json 未持久化");
        return new JSONObject((String) raw);
    }

    private static int persistedSchema(FakePrefs prefs) {
        Object v = prefs.map.get(ModuleConfig.PREFS_SCHEMA_KEY);
        check(v instanceof Number, "schema_version 未持久化: " + v);
        return ((Number) v).intValue();
    }

    private static Context initWithPrefs(FakePrefs prefs) throws Exception {
        resetStatics();
        Context ctx = new Context(prefs);
        SettingsStore.init(ctx);
        return ctx;
    }

    private static FakePrefs oldPrefs(int schema, String json) {
        FakePrefs prefs = new FakePrefs();
        if (schema >= 0) prefs.map.put(ModuleConfig.PREFS_SCHEMA_KEY, Integer.valueOf(schema));
        if (json != null) prefs.map.put(ModuleConfig.KEY_SETTINGS_JSON, json);
        return prefs;
    }

    private static void testFreshInstall() throws Exception {
        FakePrefs prefs = new FakePrefs();
        initWithPrefs(prefs);
        JSONObject s = SettingsStore.getSettingsCopy();
        assertOfficial(s, true, "fresh install");
        check(!s.has("keepalive"), "fresh install 不应再包含 keepalive");
        assertBindAddresses(s, Arrays.asList("127.0.0.1"), "fresh install");
        System.out.println("PASS fresh_install_defaults_true_no_keepalive_bind_loopback");
    }

    private static void testOldSchemaMigration() throws Exception {
        for (int oldSchema : new int[]{0, 2, 3}) {
            FakePrefs prefs = oldPrefs(oldSchema > 0 ? oldSchema : -1,
                    "{\"official\":{\"hideEntries\":false,\"blockDomains\":false,\"disableCoreSync\":false},"
                            + "\"keepalive\":{\"enabled\":false}}");
            Context ctx = initWithPrefs(prefs);
            JSONObject loaded = SettingsStore.getSettingsCopy();
            assertOfficial(loaded, true, "schema " + oldSchema + " load");
            check(!loaded.has("keepalive"), "schema " + oldSchema + " 加载后应清理 keepalive");
            assertBindAddresses(loaded, Arrays.asList("127.0.0.1"), "schema " + oldSchema + " load");
            assertOfficial(persistedJson(prefs), true, "schema " + oldSchema + " persisted");
            check(!persistedJson(prefs).has("keepalive"), "schema " + oldSchema + " 持久化应清理 keepalive");
            assertBindAddresses(persistedJson(prefs), Arrays.asList("127.0.0.1"), "schema " + oldSchema + " persisted");
            check(persistedSchema(prefs) == ModuleConfig.PREFS_SCHEMA_VERSION,
                    "schema " + oldSchema + " 未持久化为 " + ModuleConfig.PREFS_SCHEMA_VERSION);

            JSONObject patch = new JSONObject();
            JSONObject officialPatch = new JSONObject();
            officialPatch.put("hideEntries", false);
            patch.put("official", officialPatch);
            JSONObject out = SettingsStore.savePatch(patch.toString());
            check(out != null, "savePatch 返回 null");
            JSONObject savedOfficial = out.getJSONObject("official");
            check(!savedOfficial.getBoolean("hideEntries"), "手动关闭未保存");
            check(savedOfficial.getBoolean("blockDomains") && savedOfficial.getBoolean("disableCoreSync"),
                    "其他两项不应被手动 patch 改掉");
            check(persistedSchema(prefs) == ModuleConfig.PREFS_SCHEMA_VERSION, "手动保存后 schema 应保持 6");
            JSONObject persisted = persistedJson(prefs);
            check(!persisted.getJSONObject("official").getBoolean("hideEntries"), "手动 false 未落盘");

            resetStatics();
            SettingsStore.init(ctx);
            JSONObject reloaded = SettingsStore.getSettingsCopy();
            check(!reloaded.getJSONObject("official").getBoolean("hideEntries"),
                    "重启后手动 false 被重置");
            check(reloaded.getJSONObject("official").getBoolean("blockDomains"), "重启后 blockDomains 应保持 true");
            check(reloaded.getJSONObject("official").getBoolean("disableCoreSync"), "重启后 disableCoreSync 应保持 true");
            assertBindAddresses(reloaded, Arrays.asList("127.0.0.1"), "schema " + oldSchema + " reload");
            System.out.println("PASS old_schema_" + oldSchema + "_false_to_true_and_manual_false_persists");
        }
    }

    private static void testSchema4To6PreservesOfficialAndStripsKeepalive() throws Exception {
        FakePrefs prefs = oldPrefs(4,
                "{\"official\":{\"hideEntries\":false,\"blockDomains\":false,\"disableCoreSync\":false},"
                        + "\"keepalive\":{\"enabled\":true}}");
        initWithPrefs(prefs);
        JSONObject loaded = SettingsStore.getSettingsCopy();
        assertOfficial(loaded, false, "schema 4 -> 6 load");
        check(!loaded.has("keepalive"), "schema 4 -> 6 加载后应清理 keepalive");
        assertBindAddresses(loaded, Arrays.asList("127.0.0.1"), "schema 4 -> 6 load");
        JSONObject persisted = persistedJson(prefs);
        assertOfficial(persisted, false, "schema 4 -> 6 persisted");
        check(!persisted.has("keepalive"), "schema 4 -> 6 持久化应清理 keepalive");
        assertBindAddresses(persisted, Arrays.asList("127.0.0.1"), "schema 4 -> 6 persisted");
        check(persistedSchema(prefs) == 6, "schema 4 -> 6 未持久化为 6");
        System.out.println("PASS schema4_to_6_preserves_official_false_and_strips_keepalive");
    }

    private static void testSchema5NetworkMigration() throws Exception {
        String officialFalse = "\"official\":{\"hideEntries\":false,\"blockDomains\":false,\"disableCoreSync\":false},";

        // loopback -> ["127.0.0.1"], old fields cleaned, official false preserved, schema 6.
        FakePrefs loop = oldPrefs(5, "{" + officialFalse
                + "\"mcp\":{\"enabled\":true,\"port\":27125,\"networkMode\":\"loopback\",\"selectedIps\":[]},"
                + "\"keepalive\":{\"enabled\":true}}");
        initWithPrefs(loop);
        JSONObject l = SettingsStore.getSettingsCopy();
        assertBindAddresses(l, Arrays.asList("127.0.0.1"), "schema 5 loopback");
        assertOfficial(l, false, "schema 5 loopback official preserved");
        check(!l.has("keepalive"), "schema 5 loopback keepalive cleaned");
        assertBindAddresses(persistedJson(loop), Arrays.asList("127.0.0.1"), "schema 5 loopback persisted");
        check(persistedSchema(loop) == 6, "schema 5 loopback schema 6");
        System.out.println("PASS schema5_loopback_to_bind_loopback");

        // selected -> ["127.0.0.1"] + valid selectedIps (offline selected IP preserved; invalid dropped).
        FakePrefs sel = oldPrefs(5, "{" + officialFalse
                + "\"mcp\":{\"enabled\":true,\"port\":27125,\"networkMode\":\"selected\","
                + "\"selectedIps\":[\"192.168.1.226\",\"192.168.50.9\",\"0.0.0.0\",\"not-an-ip\",\"192.168.1.226\"]}}");
        initWithPrefs(sel);
        JSONObject ss = SettingsStore.getSettingsCopy();
        assertBindAddresses(ss, Arrays.asList("127.0.0.1", "192.168.1.226", "192.168.50.9"), "schema 5 selected");
        assertOfficial(ss, false, "schema 5 selected official preserved");
        assertBindAddresses(persistedJson(sel), Arrays.asList("127.0.0.1", "192.168.1.226", "192.168.50.9"), "schema 5 selected persisted");
        System.out.println("PASS schema5_selected_to_loopback_plus_selected_ips_preserved");

        // all -> ["127.0.0.1"] + current non-loopback IPv4 from EgmNetworks.list(), deduped.
        FakePrefs all = oldPrefs(5, "{" + officialFalse
                + "\"mcp\":{\"enabled\":true,\"port\":27125,\"networkMode\":\"all\",\"selectedIps\":[]}}");
        initWithPrefs(all);
        JSONObject as = SettingsStore.getSettingsCopy();
        assertBindAddresses(as, Arrays.asList("127.0.0.1", "192.168.1.226", "10.8.0.2"), "schema 5 all");
        assertOfficial(as, false, "schema 5 all official preserved");
        assertBindAddresses(persistedJson(all), Arrays.asList("127.0.0.1", "192.168.1.226", "10.8.0.2"), "schema 5 all persisted");
        System.out.println("PASS schema5_all_to_loopback_plus_current_nonloopback_candidates");

        // legacy bindLan/whitelistCsv -> selected; empty whitelist all -> candidates.
        FakePrefs legacy = oldPrefs(5, "{" + officialFalse
                + "\"mcp\":{\"enabled\":true,\"port\":27125,\"bindLan\":true,\"whitelistCsv\":\"192.168.1.226, bad\"}}");
        initWithPrefs(legacy);
        JSONObject ls = SettingsStore.getSettingsCopy();
        assertBindAddresses(ls, Arrays.asList("127.0.0.1", "192.168.1.226"), "legacy bindLan whitelist");
        System.out.println("PASS legacy_bindLan_whitelist_to_bind_addresses");
    }

    private static void testSchema6PreservesAndRepairs() throws Exception {
        // schema 6 valid false + valid bindAddresses -> unchanged.
        FakePrefs prefs = oldPrefs(6,
                "{\"official\":{\"hideEntries\":false,\"blockDomains\":false,\"disableCoreSync\":false},"
                        + "\"mcp\":{\"enabled\":true,\"port\":27125,\"bindAddresses\":[\"127.0.0.1\",\"192.168.1.226\"]}}");
        initWithPrefs(prefs);
        JSONObject s = SettingsStore.getSettingsCopy();
        assertOfficial(s, false, "schema 6 valid false");
        assertBindAddresses(s, Arrays.asList("127.0.0.1", "192.168.1.226"), "schema 6 valid bindAddresses");
        System.out.println("PASS schema6_valid_false_and_bind_preserved");

        // schema 6 invalid official types -> true; invalid bind entries dropped/deduped; empty -> loopback.
        FakePrefs bad = oldPrefs(6,
                "{\"official\":{\"hideEntries\":\"false\",\"blockDomains\":0,\"disableCoreSync\":null},"
                        + "\"mcp\":{\"bindAddresses\":[\"0.0.0.0\",\"192.168.1.226\",\"192.168.1.226\",\"bad\",\"10.8.0.2\"]},"
                        + "\"keepalive\":{\"enabled\":false}}");
        initWithPrefs(bad);
        JSONObject b = SettingsStore.getSettingsCopy();
        assertOfficial(b, true, "schema 6 invalid types");
        check(!b.has("keepalive"), "schema 6 加载也应忽略旧 keepalive");
        assertBindAddresses(b, Arrays.asList("192.168.1.226", "10.8.0.2"), "schema 6 invalid bind entries");
        System.out.println("PASS schema6_invalid_types_repaired_and_bind_cleaned");

        FakePrefs missing = oldPrefs(6, "{}");
        initWithPrefs(missing);
        assertOfficial(SettingsStore.getSettingsCopy(), true, "schema 6 missing official");
        assertBindAddresses(SettingsStore.getSettingsCopy(), Arrays.asList("127.0.0.1"), "schema 6 missing bind");
        System.out.println("PASS schema6_missing_official_and_bind_default_true_loopback");

        FakePrefs empty = oldPrefs(6, "{\"mcp\":{\"bindAddresses\":[]}}");
        initWithPrefs(empty);
        assertBindAddresses(SettingsStore.getSettingsCopy(), Arrays.asList("127.0.0.1"), "schema 6 empty bind");
        System.out.println("PASS schema6_empty_bind_falls_back_loopback");

        // EGM 0.7.0：127.0.0.1 只是普通可选项，schema 6 允许仅选非回环地址（不强制补回环）。
        FakePrefs nonLoop = oldPrefs(6, "{\"mcp\":{\"bindAddresses\":[\"192.168.1.226\"]}}");
        initWithPrefs(nonLoop);
        assertBindAddresses(SettingsStore.getSettingsCopy(), Arrays.asList("192.168.1.226"),
                "schema 6 non-loopback only preserved without forcing 127.0.0.1");
        check(persistedSchema(nonLoop) == 6, "schema 6 non-loopback schema remains 6");
        System.out.println("PASS schema6_nonloopback_only_preserved_no_forced_loopback");

        // savePatch updates bindAddresses (JSONArray), invalid filtered, persists & reloads.
        initWithPrefs(empty);
        JSONObject patch = new JSONObject();
        JSONObject mcpPatch = new JSONObject();
        mcpPatch.put("bindAddresses", new JSONArray(Arrays.asList("127.0.0.1", "192.168.1.226", "0.0.0.0", "192.168.1.226")));
        mcpPatch.put("port", 27126);
        patch.put("mcp", mcpPatch);
        JSONObject out = SettingsStore.savePatch(patch.toString());
        check(out != null, "savePatch bindAddresses null");
        assertBindAddresses(out, Arrays.asList("127.0.0.1", "192.168.1.226"), "savePatch bindAddresses");
        check(out.getJSONObject("mcp").getInt("port") == 27126, "port patch failed");
        assertBindAddresses(persistedJson(empty), Arrays.asList("127.0.0.1", "192.168.1.226"), "savePatch persisted");
        check(persistedSchema(empty) == 6, "savePatch schema 6");
        resetStatics();
        SettingsStore.init(new Context(empty));
        assertBindAddresses(SettingsStore.getSettingsCopy(), Arrays.asList("127.0.0.1", "192.168.1.226"), "savePatch reload");
        System.out.println("PASS schema6_savePatch_bindAddresses_jsonarray_roundtrip");
    }

    public static void main(String[] args) throws Exception {
        testFreshInstall();
        testOldSchemaMigration();
        testSchema4To6PreservesOfficialAndStripsKeepalive();
        testSchema5NetworkMigration();
        testSchema6PreservesAndRepairs();
        System.out.println("ALL PASS");
    }
}
''',
}


def find_jdk_bin():
    candidates = []
    if os.environ.get("JAVA_HOME"):
        candidates.append(os.path.join(os.environ["JAVA_HOME"], "bin"))
    candidates.extend([
        os.path.expanduser("~/jdk-17.0.13+11/bin"),
        "/usr/lib/jvm/default-java/bin",
    ])
    for d in candidates:
        if os.path.isfile(os.path.join(d, "javac")):
            return d
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json-jar", default="")
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()

    json_jar = find_json_jar(args.json_jar)
    if not json_jar or not os.path.isfile(json_jar):
        print("FAIL: 未找到 org.json jar；请用 --json-jar 指定", file=sys.stderr)
        return 2

    jdk_bin = find_jdk_bin()
    if not jdk_bin:
        print("FAIL: 未找到 javac；请设置 JAVA_HOME 指向 JDK 17+", file=sys.stderr)
        return 2
    javac = os.path.join(jdk_bin, "javac")
    java = os.path.join(jdk_bin, "java")
    tmp = tempfile.mkdtemp(prefix="egobs_settings_test_")
    try:
        src_root = Path(tmp) / "src"
        for rel, content in JAVA_SOURCES.items():
            p = src_root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content)
        src_root_real = ROOT / "module" / "src" / "io" / "github" / "elegantgeek" / "egobsidian"
        classes = Path(tmp) / "classes"
        classes.mkdir()
        q = [
            javac, "--release", "8",
            "-cp", json_jar,
            "-d", str(classes),
            str(src_root / "android" / "content" / "Context.java"),
            str(src_root / "android" / "content" / "SharedPreferences.java"),
            str(src_root / "com" / "elegantgeek" / "egm" / "EgmNetworkAddress.java"),
            str(src_root / "com" / "elegantgeek" / "egm" / "EgmNetworkInterface.java"),
            str(src_root / "com" / "elegantgeek" / "egm" / "EgmNetworks.java"),
            str(src_root / "com" / "elegantgeek" / "egm" / "EgmToken.java"),
            str(src_root / "io" / "github" / "elegantgeek" / "egobsidian" / "EgObsidianModule.java"),
            str(src_root / "io" / "github" / "elegantgeek" / "egobsidian" / "SettingsMigrationTest.java"),
            str(src_root_real / "ModuleConfig.java"),
            str(src_root_real / "SettingsStore.java"),
        ]
        cp = subprocess.run(q, capture_output=True, text=True)
        if cp.returncode != 0:
            sys.stderr.write(cp.stdout + "\n" + cp.stderr + "\n")
            print("FAIL: javac", file=sys.stderr)
            return 1
        run = subprocess.run(
            [java, "-cp", str(classes) + os.pathsep + json_jar,
             "io.github.elegantgeek.egobsidian.SettingsMigrationTest"],
            capture_output=True, text=True)
        sys.stdout.write(run.stdout)
        if run.returncode != 0:
            sys.stderr.write(run.stderr)
            return run.returncode
        return 0
    finally:
        if args.keep:
            print("kept:", tmp)
        else:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
