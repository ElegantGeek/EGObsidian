package io.github.elegantgeek.egobsidian

import com.elegantgeek.egm.EgmTool
import com.elegantgeek.egm.EgmToolParam
import org.json.JSONObject

/**
 * 模块自建 MCP 工具（Kotlin 持有类，满足 EGM 注解扫描与 Kotlin 元数据要求）。
 *
 * <ul>
 *   <li>{@code query_mcp_logs}：查询 EGLC 本地结构化日志（event 工具调用 / diag 生命周期与配置 /
 *   bridge 桥传输事件，已脱敏并自动轮转清理）；纯进程内，桥异常时也可查询；</li>
 *   <li>{@code export_mcp_logs}：按同样的过滤条件导出 JSONL 到宿主私有日志目录，不接受任意路径；</li>
 *   <li>{@code mcp_status}：返回 MCP 0.7.0 服务状态，附带 EGLC 0.17.0 日志引擎健康快照，不依赖 WebView。</li>
 * </ul>
 */
class EgmModuleLogTools {

    @EgmTool(
        name = "query_mcp_logs",
        title = "查询 EGLC 本地日志",
        description = "【模块自建·MCP 日志】查询本 MCP 服务的 EGLC 结构化调用记录与统计（mcp.tool.call 工具调用 / mcp.diag 生命周期与配置 / mcp.bridge 桥传输事件，已脱敏并自动轮转清理）。支持级别、时间窗、target 前缀、关键字与游标分页；纯进程内查询，不经过 WebView 桥，桥异常时也可使用。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun queryMcpLogs(
        @EgmToolParam(description = "最低级别（含）：trace/debug/info/warn/error/fatal，可空", required = false)
        min_level: String?,
        @EgmToolParam(description = "最高级别（含）：trace/debug/info/warn/error/fatal，可空", required = false)
        max_level: String?,
        @EgmToolParam(description = "起始时间戳（Unix 纳秒，含）；0/缺省不限", required = false)
        from_ns: Double?,
        @EgmToolParam(description = "截止时间戳（Unix 纳秒，含）；0/缺省不限", required = false)
        to_ns: Double?,
        @EgmToolParam(description = "target 前缀过滤（区分大小写，如 mcp.tool.）", required = false)
        target_prefix: String?,
        @EgmToolParam(description = "关键字（ASCII 忽略大小写，匹配 target/message/fields/file）", required = false)
        keyword: String?,
        @EgmToolParam(description = "上一页返回的 nextCursor，用于翻页", required = false)
        cursor: String?,
        @EgmToolParam(description = "返回条数上限，默认 50，范围 1-500", required = false)
        limit: Double?,
        @EgmToolParam(description = "排序：newest（默认）或 oldest", required = false)
        order: String?,
        @EgmToolParam(description = "是否在结果中附带 stats 统计快照，默认 false", required = false)
        include_stats: Boolean?
    ): Any {
        ToolInvoker.recordRequest()
        val req = JSONObject()
        req.put("minLevel", min_level ?: JSONObject.NULL)
        req.put("maxLevel", max_level ?: JSONObject.NULL)
        req.put("fromNs", from_ns ?: JSONObject.NULL)
        req.put("toNs", to_ns ?: JSONObject.NULL)
        req.put("targetPrefix", target_prefix ?: JSONObject.NULL)
        req.put("keyword", keyword ?: JSONObject.NULL)
        req.put("cursor", cursor ?: JSONObject.NULL)
        req.put("limit", limit ?: JSONObject.NULL)
        req.put("order", order ?: "newest")
        req.put("includeStats", include_stats ?: false)
        return EgLogStore.queryJson(req.toString())
    }

    @EgmTool(
        name = "export_mcp_logs",
        title = "导出 EGLC 日志为 JSONL",
        description = "【模块自建·日志导出】按与 query_mcp_logs 相同的过滤条件，把匹配记录导出为 JSONL 文件到宿主私有日志目录 exports/ 下；返回文件路径与条数。不接受任意路径，不包含 token 等敏感内容。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun exportMcpLogs(
        @EgmToolParam(description = "最低级别（含）：trace/debug/info/warn/error/fatal，可空", required = false)
        min_level: String?,
        @EgmToolParam(description = "最高级别（含）：trace/debug/info/warn/error/fatal，可空", required = false)
        max_level: String?,
        @EgmToolParam(description = "起始时间戳（Unix 纳秒，含）；0/缺省不限", required = false)
        from_ns: Double?,
        @EgmToolParam(description = "截止时间戳（Unix 纳秒，含）；0/缺省不限", required = false)
        to_ns: Double?,
        @EgmToolParam(description = "target 前缀过滤（区分大小写，如 mcp.tool.）", required = false)
        target_prefix: String?,
        @EgmToolParam(description = "关键字（ASCII 忽略大小写，匹配 target/message/fields/file）", required = false)
        keyword: String?,
        @EgmToolParam(description = "排序：oldest（默认）或 newest", required = false)
        order: String?,
        @EgmToolParam(description = "导出条数上限；0/缺省表示导出全部匹配记录", required = false)
        limit: Double?
    ): Any {
        ToolInvoker.recordRequest()
        val req = JSONObject()
        req.put("minLevel", min_level ?: JSONObject.NULL)
        req.put("maxLevel", max_level ?: JSONObject.NULL)
        req.put("fromNs", from_ns ?: JSONObject.NULL)
        req.put("toNs", to_ns ?: JSONObject.NULL)
        req.put("targetPrefix", target_prefix ?: JSONObject.NULL)
        req.put("keyword", keyword ?: JSONObject.NULL)
        req.put("order", order ?: "oldest")
        req.put("limit", limit ?: 0.0)
        return EgLogStore.exportJson(req.toString())
    }

    @EgmTool(
        name = "mcp_status",
        title = "查询 MCP 服务状态",
        description = "【模块自建·状态】返回 MCP 0.7.0 服务运行状态、端口、具体 IPv4 监听地址列表、请求计数，以及 EGLC 0.17.0 日志引擎健康快照（可用状态、目录、统计）；不经过 WebView 桥，Obsidian 页面未就绪时也可查询。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun mcpStatus(): Any {
        ToolInvoker.recordRequest()
        val rt = JSONObject()
        val running = EgmService.isRunning()
        val starting = EgmService.isStarting()
        val desiredPort = SettingsStore.getPort()
        val boundPort = EgmService.getBoundPort()
        val effectivePort = if (boundPort > 0) boundPort else desiredPort
        val bindAddresses = SettingsStore.getBindAddressesJson()
        val effectiveBindAddresses = org.json.JSONArray()
        for (ip in EgmService.getEffectiveBindAddresses()) effectiveBindAddresses.put(ip)
        val addrs = org.json.JSONArray()
        for (a in EgmService.getEffectiveAddrs()) addrs.put(a)

        val mcp = JSONObject()
        mcp.put("enabled", SettingsStore.getMcpEnabled())
        mcp.put("running", running)
        mcp.put("starting", starting)
        mcp.put("port", desiredPort)
        mcp.put("boundPort", boundPort)
        mcp.put("effectivePort", effectivePort)
        mcp.put("bindAddresses", bindAddresses)
        mcp.put("effectiveBindAddresses", effectiveBindAddresses)
        mcp.put("effectiveAddrs", addrs)
        mcp.put("lastError", EgmService.getLastError())
        mcp.put("requestCount", EgmService.getRequestCount())
        mcp.put("toolsCount", EgmService.getToolsCount())
        mcp.put("hasToken", SettingsStore.hasAuthToken())
        mcp.put("tokenMask", SettingsStore.getMaskedToken())

        rt.put("mcp", mcp)
        rt.put("log", EgLogStore.healthJson())
        rt.put("moduleVersion", BuildInfo.VERSION_NAME)
        rt.put("moduleVersionCode", BuildInfo.VERSION_CODE)
        rt.put("ok", true)
        return rt
    }
}
