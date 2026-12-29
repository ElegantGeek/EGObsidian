package io.github.elegantgeek.egobsidian

import com.elegantgeek.egm.EgmTool
import com.elegantgeek.egm.EgmToolParam

/**
 * Obsidian vault 工具的 Kotlin 持有类（EGM 0.7.0 的 m.kotlinFunction 在 Android 上需要 Kotlin 类元数据）。
 * 方法实现委托给 Java 层 {@link ObsidianTools}。
 */
class EgObsidianVaultTools {

    @EgmTool(
        name = "vault_info",
        title = "获取 vault 概览",
        description = "获取当前 Obsidian vault 概览：vault 名、文件数、当前活动文件、App / Obsidian 版本。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultInfo(): Any? = ObsidianTools.vaultInfo()

    @EgmTool(
        name = "vault_list",
        title = "列出 vault 文件",
        description = "列出指定目录下的文件夹与文件；recursive=true 时递归遍历整个 vault。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultList(
        @EgmToolParam(description = "目录相对路径，默认根目录", required = false) folder: String?,
        @EgmToolParam(description = "是否递归子目录", required = false) recursive: Boolean?
    ): Any? = ObsidianTools.vaultList(folder, recursive)

    @EgmTool(
        name = "vault_read",
        title = "读取笔记内容",
        description = "按相对路径读取 Markdown 文件；可按标题 heading 截取章节，或按 startLine/endLine 取行区间。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultRead(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "章节标题（截取该标题下内容）", required = false) heading: String?,
        @EgmToolParam(description = "起始行号（从 1 开始）", required = false) startLine: Double?,
        @EgmToolParam(description = "结束行号（含）", required = false) endLine: Double?
    ): Any? = ObsidianTools.vaultRead(path, heading, startLine, endLine)

    @EgmTool(
        name = "vault_search",
        title = "检索笔记",
        description = "按关键词（多词空格分隔，全部命中）或标签检索 vault 内笔记，返回路径、评分与片段。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultSearch(
        @EgmToolParam(description = "检索关键词（可多词）", required = false) query: String?,
        @EgmToolParam(description = "限定子目录", required = false) folder: String?,
        @EgmToolParam(description = "标签（不带 # 前缀）", required = false) tag: String?,
        @EgmToolParam(description = "最大返回条数，默认 20，范围 1-50", required = false) limit: Double?
    ): Any? = ObsidianTools.vaultSearch(query, folder, tag, limit)

    @EgmTool(
        name = "vault_tags",
        title = "列出全部标签",
        description = "汇总 vault 内全部标签及出现次数，按计数倒序返回。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultTags(): Any? = ObsidianTools.vaultTags()

    @EgmTool(
        name = "vault_backlinks",
        title = "查询反向链接",
        description = "查询引用指定笔记的全部来源文件及链接次数。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultBacklinks(
        @EgmToolParam(description = "目标笔记路径", required = true) path: String?
    ): Any? = ObsidianTools.vaultBacklinks(path)

    @EgmTool(
        name = "vault_write",
        title = "写入笔记文件",
        description = "按路径写入 Markdown：存在则覆盖，不存在则创建（含缺失目录）。非幂等写操作，超时结果未知时请勿盲目重发。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun vaultWrite(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "完整 Markdown 内容", required = true) content: String?,
        @EgmToolParam(description = "true 时要求文件不存在，已存在则报错", required = false) createOnly: Boolean?,
        @EgmToolParam(description = "仅当文件内容与该值匹配时才写入（乐观锁）", required = false) ifMatch: String?
    ): Any? = ObsidianTools.vaultWrite(path, content, createOnly, ifMatch)

    @EgmTool(
        name = "vault_append",
        title = "追加笔记内容",
        description = "在已有 Markdown 文件末尾追加内容（自动补换行）；文件不存在则新建。非幂等写操作。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun vaultAppend(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "追加内容", required = true) content: String?,
        @EgmToolParam(description = "false 时不自动补前导换行，默认 true", required = false) newline: Boolean?
    ): Any? = ObsidianTools.vaultAppend(path, content, newline)

    @EgmTool(
        name = "vault_patch",
        title = "定点修改笔记",
        description = "按 target 修改文本：text（oldText→newText）、heading（标题章节替换/追加）、block（blockId 块）、frontmatter（YAML 键值）。非幂等写操作。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun vaultPatch(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "修改目标：text/heading/block/frontmatter", required = false) target: String?,
        @EgmToolParam(description = "text 目标：原始文本", required = false) oldText: String?,
        @EgmToolParam(description = "text 目标：替换文本", required = false) newText: String?,
        @EgmToolParam(description = "heading 目标：标题文本", required = false) heading: String?,
        @EgmToolParam(description = "heading 模式：replace/append", required = false) mode: String?,
        @EgmToolParam(description = "heading/block 目标：正文内容", required = false) content: String?,
        @EgmToolParam(description = "block 目标：blockId（不带 ^）", required = false) blockId: String?,
        @EgmToolParam(description = "frontmatter 目标：键名", required = false) key: String?,
        @EgmToolParam(description = "frontmatter 目标：值", required = false) value: String?,
        @EgmToolParam(description = "frontmatter：true 删除该键", required = false) delete: Boolean?
    ): Any? = ObsidianTools.vaultPatch(path, target, oldText, newText, heading, mode, content, blockId, key, value, delete)

    @EgmTool(
        name = "vault_move",
        title = "移动 / 重命名笔记",
        description = "把源文件移动到目标路径（目标已存在则报错）。非幂等写操作。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun vaultMove(
        @EgmToolParam(description = "源文件路径", required = true) from: String?,
        @EgmToolParam(description = "目标路径", required = true) to: String?
    ): Any? = ObsidianTools.vaultMove(from, to)

    @EgmTool(
        name = "vault_delete",
        title = "删除笔记文件",
        description = "把文件移入 .trash/eg-obsidian 回收站（可恢复）。高危操作，删除前务必与用户确认。",
        readOnly = false,
        destructive = true,
        idempotent = true,
        openWorld = false
    )
    fun vaultDelete(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?
    ): Any? = ObsidianTools.vaultDelete(path)

    @EgmTool(
        name = "vault_frontmatter_get",
        title = "读取 frontmatter",
        description = "读取笔记 YAML frontmatter；指定 key 时返回该键值，否则返回全部元数据。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun vaultFrontmatterGet(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "键名（可选）", required = false) key: String?
    ): Any? = ObsidianTools.vaultFrontmatterGet(path, key)

    @EgmTool(
        name = "vault_frontmatter_set",
        title = "写入 frontmatter",
        description = "写入笔记 YAML frontmatter；frontmatter 为键值 JSON 对象字符串，merge=true 时与现有元数据合并。非幂等写操作。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun vaultFrontmatterSet(
        @EgmToolParam(description = "vault 相对路径", required = true) path: String?,
        @EgmToolParam(description = "frontmatter 键值 JSON 对象字符串", required = true) frontmatter: String?,
        @EgmToolParam(description = "true 与现有元数据合并（默认 true）", required = false) merge: Boolean?
    ): Any? = ObsidianTools.vaultFrontmatterSet(path, frontmatter, merge)

    @EgmTool(
        name = "backup_status",
        title = "备份状态",
        description = "查询本地 / WebDAV 备份快照状态、最近备份时间与计数。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun backupStatus(): Any? = ObsidianTools.backupStatus()

    @EgmTool(
        name = "backup_now",
        title = "立即备份",
        description = "触发一次 vault 备份快照（WebDAV 上传）。非幂等操作，耗时较长。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun backupNow(
        @EgmToolParam(description = "触发来源：manual/auto/startup 等", required = false) trigger: String?,
        @EgmToolParam(description = "备份备注", required = false) note: String?
    ): Any? = ObsidianTools.backupNow(trigger, note)

    @EgmTool(
        name = "backup_list_snapshots",
        title = "列出备份快照",
        description = "列出已有备份快照 ID、时间与大小。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun backupListSnapshots(): Any? = ObsidianTools.backupListSnapshots()

    @EgmTool(
        name = "webdav_test",
        title = "测试 WebDAV 连接",
        description = "用当前设置测试 WebDAV 服务器连通性与鉴权。",
        readOnly = true,
        destructive = false,
        idempotent = true,
        openWorld = false
    )
    fun webdavTest(): Any? = ObsidianTools.webdavTest()

    @EgmTool(
        name = "webdav_restore",
        title = "从快照恢复",
        description = "按 snapshotId 恢复备份快照；dryRun=true 仅预览差异不实际写入。非幂等操作。",
        readOnly = false,
        destructive = false,
        idempotent = false,
        openWorld = false
    )
    fun webdavRestore(
        @EgmToolParam(description = "快照 ID", required = true) snapshotId: String?,
        @EgmToolParam(description = "true 仅预览不写入", required = false) dryRun: Boolean?
    ): Any? = ObsidianTools.webdavRestore(snapshotId, dryRun)
}
