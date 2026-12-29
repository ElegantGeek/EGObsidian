package io.github.elegantgeek.egobsidian;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Obsidian vault 工具的 Java 委托层：把 Kotlin 持有类传入的可选参数按原名组装进 JSONObject，
 * 经 {@link ToolInvoker#callTool} 透传到 WebView 桥；返回值为桥 data 载荷。
 *
 * <p>形参类型仅使用 String / Double / Boolean / List，全部包装类型，可选参数可传 null。</p>
 */
public final class ObsidianTools {

    private ObsidianTools() {
    }

    /** EGM 工具持有者汇总：Kotlin 持有类承载 @EgmTool 注解，委托到本层。 */
    public static List<Object> holders() {
        List<Object> holders = new ArrayList<Object>();
        holders.add(new EgObsidianVaultTools());
        holders.add(new EgmModuleLogTools());
        return holders;
    }

    private static void optPut(JSONObject args, String key, Object value) {
        try {
            args.put(key, JSONObject.wrap(value));
        } catch (JSONException e) {
            throw new RuntimeException("JSON_ERROR: " + e.getMessage(), e);
        }
    }

    // --------------------------------------------------------------------------------------
    // 读
    // --------------------------------------------------------------------------------------

    public static Object vaultInfo() {
        return ToolInvoker.callTool("vault_info", new JSONObject(), true);
    }

    public static Object vaultList(String folder, Boolean recursive) {
        JSONObject args = new JSONObject();
        if (folder != null) optPut(args, "folder", folder);
        if (recursive != null) optPut(args, "recursive", recursive);
        return ToolInvoker.callTool("vault_list", args, true);
    }

    public static Object vaultRead(String path, String heading, Double startLine, Double endLine) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        if (heading != null) optPut(args, "heading", heading);
        if (startLine != null) optPut(args, "startLine", startLine);
        if (endLine != null) optPut(args, "endLine", endLine);
        return ToolInvoker.callTool("vault_read", args, true);
    }

    public static Object vaultSearch(String query, String folder, String tag, Double limit) {
        JSONObject args = new JSONObject();
        if (query != null) optPut(args, "query", query);
        if (folder != null) optPut(args, "folder", folder);
        if (tag != null) optPut(args, "tag", tag);
        if (limit != null) optPut(args, "limit", limit);
        return ToolInvoker.callTool("vault_search", args, true);
    }

    public static Object vaultTags() {
        return ToolInvoker.callTool("vault_tags", new JSONObject(), true);
    }

    public static Object vaultBacklinks(String path) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        return ToolInvoker.callTool("vault_backlinks", args, true);
    }

    // --------------------------------------------------------------------------------------
    // 写
    // --------------------------------------------------------------------------------------

    public static Object vaultWrite(String path, String content, Boolean createOnly, String ifMatch) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        if (content != null) optPut(args, "content", content);
        if (createOnly != null) optPut(args, "createOnly", createOnly);
        if (ifMatch != null) optPut(args, "ifMatch", ifMatch);
        return ToolInvoker.callTool("vault_write", args, false);
    }

    public static Object vaultAppend(String path, String content, Boolean newline) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        if (content != null) optPut(args, "content", content);
        if (newline != null) optPut(args, "newline", newline);
        return ToolInvoker.callTool("vault_append", args, false);
    }

    public static Object vaultPatch(String path, String target, String oldText, String newText,
                                    String heading, String mode, String content, String blockId,
                                    String key, String value, Boolean delete) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        if (target != null) optPut(args, "target", target);
        if (oldText != null) optPut(args, "oldText", oldText);
        if (newText != null) optPut(args, "newText", newText);
        if (heading != null) optPut(args, "heading", heading);
        if (mode != null) optPut(args, "mode", mode);
        if (content != null) optPut(args, "content", content);
        if (blockId != null) optPut(args, "blockId", blockId);
        if (key != null) optPut(args, "key", key);
        if (value != null) optPut(args, "value", value);
        if (delete != null) optPut(args, "delete", delete);
        return ToolInvoker.callTool("vault_patch", args, false);
    }

    public static Object vaultMove(String from, String to) {
        JSONObject args = new JSONObject();
        if (from != null) optPut(args, "from", from);
        if (to != null) optPut(args, "to", to);
        return ToolInvoker.callTool("vault_move", args, false);
    }

    public static Object vaultDelete(String path) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        return ToolInvoker.callTool("vault_delete", args, false);
    }

    /** frontmatter 读取：JS 暂未提供专用 op 时回退 vault_read 返回原文。 */
    public static Object vaultFrontmatterGet(String path, String key) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        if (key != null) optPut(args, "key", key);
        try {
            return ToolInvoker.callTool("vault_frontmatter_get", args, true);
        } catch (RuntimeException e) {
            if (e.getMessage() != null && e.getMessage().contains("UNKNOWN_OP")) {
                return vaultRead(path, null, null, null);
            }
            throw e;
        }
    }

    /**
     * frontmatter 写入：B 侧 op 入参为 {@code frontmatter} 对象 + {@code merge} 布尔。
     * frontmatterJson 为 JSON 对象字符串；若 JS 暂缺专用 op，回退 vault_patch target=frontmatter。
     */
    public static Object vaultFrontmatterSet(String path, String frontmatterJson, Boolean merge) {
        JSONObject args = new JSONObject();
        if (path != null) optPut(args, "path", path);
        JSONObject fm = new JSONObject();
        if (frontmatterJson != null && !frontmatterJson.trim().isEmpty()) {
            try {
                fm = new JSONObject(frontmatterJson);
            } catch (Throwable t) {
                throw new RuntimeException("BAD_PARAM: frontmatter 不是合法 JSON 对象: " + t.getMessage());
            }
        }
        optPut(args, "frontmatter", fm);
        optPut(args, "merge", merge == null || merge);
        try {
            return ToolInvoker.callTool("vault_frontmatter_set", args, false);
        } catch (RuntimeException e) {
            if (e.getMessage() != null && e.getMessage().contains("UNKNOWN_OP")) {
                JSONArray keys = fm.names();
                for (int i = 0; i < (keys == null ? 0 : keys.length()); i++) {
                    String k = keys.optString(i);
                    Object v = fm.opt(k);
                    return vaultPatch(path, "frontmatter", null, null, null, null, null, null, k,
                            v == null ? null : String.valueOf(v), v == null);
                }
                return vaultPatch(path, "frontmatter", null, null, null, null, null, null, null, null, null);
            }
            throw e;
        }
    }

    // --------------------------------------------------------------------------------------
    // 备份 / WebDAV
    // --------------------------------------------------------------------------------------

    public static Object backupStatus() {
        return ToolInvoker.callTool("backup_status", new JSONObject(), true);
    }

    public static Object backupNow(String trigger, String note) {
        JSONObject args = new JSONObject();
        if (trigger != null) optPut(args, "trigger", trigger);
        if (note != null) optPut(args, "note", note);
        return ToolInvoker.callTool("backup_now", args, false);
    }

    public static Object backupListSnapshots() {
        return ToolInvoker.callTool("backup_list_snapshots", new JSONObject(), true);
    }

    public static Object webdavTest() {
        return ToolInvoker.callTool("webdav_test", new JSONObject(), true);
    }

    public static Object webdavRestore(String snapshotId, Boolean dryRun) {
        JSONObject args = new JSONObject();
        if (snapshotId != null) optPut(args, "snapshotId", snapshotId);
        if (dryRun != null) optPut(args, "dryRun", dryRun);
        return ToolInvoker.callTool("webdav_restore", args, false);
    }

    /** 保留：数组参数（预留）。 */
    static JSONArray toArray(List<String> list) {
        JSONArray arr = new JSONArray();
        if (list != null) {
            for (String s : list) arr.put(s);
        }
        return arr;
    }
}
