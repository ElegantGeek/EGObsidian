#!/usr/bin/env node
/* EGObsidian v0.3.8 交互控件 / 原生 SettingPage 二级导航 / 滚动保持静态 + DOM 单测（无外部依赖）：
 * - 校验 UI 交互化关键实现存在、旧输入框/下拉/三模式文案已清理；
 * - 提取真实 chips / stepper 函数，用最小 DOM stub 验证选中态与数值边界；
 * - 提取真实 parseExcludesState / composeExcludes / isValidBindIpv4 验证排除项预设与旧规则保留；
 * - 提取真实滚动保持 helper，验证多级滚动容器（container/祖先/宿主/root/window）捕获与同步+rAF+延时恢复；
 * - 校验移动端紧凑 CSS（stepper 单行、chips 横向、不继承 width:100%）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const jsPath = process.argv[2] || path.join(__dirname, '..', 'js', 'eg_obsidian_inject.js');
const src = fs.readFileSync(jsPath, 'utf8');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('PASS ' + name);
  else { console.log('FAIL ' + name + (detail ? ': ' + detail : '')); failures++; }
}

// ---- 1. 静态检查：交互控件与旧 UI 清理 ----
const requiredTokens = [
  'eg-chips', 'eg-chip', 'is-selected', 'eg-stepper', 'eg-stepper-value', 'eg-step-btn',
  'passwordField', 'eg-password-wrap', 'eg-eye-btn',
  '监听网卡', '刷新网卡', '全选', '清空', '勾选要监听的 IPv4；127.0.0.1 为普通项，至少保留一个。', '本机回环',
  '常用端口', '确认重置', '开启的项不备份', '保留的自定义规则',
  'parseExcludesState', 'composeExcludes', 'EXCLUDE_PRESETS',
  '最低记录级别', '最低级别', '日志级别筛选', 'target 列表', '每页条数', '排序', '最新优先', '最早优先',
  '30 秒', '1 小时', '自定义 target 前缀', '关键字',
  'setting-group', 'setting-item-heading', 'setting-items', 'mod-toggle', 'mod-navigable', 'tappable',
  'setting-item-value', 'setting-item-chevron', 'viewBox', 'M9 18l6-6-6-6',
  'createSettingPage', 'setting-page vertical-tab-content', 'setting-page-titlebar', 'setting-page-content',
  'a.setting.openPage(page)', "typeof a.setting.openPage === 'function'",
  'renderSubpageContent', 'renderSubpage', 'page.rootEl', 'page.containerEl',
  "renderTab: function () { self.renderPanel(container); }",
  "display: function () { self.renderPanel(container); }",
  '_egFallback', '返回一级',
  'panelState', "'mcp.port'", "'mcp.network'", "'mcp.tools'", "'webdav.connection'", "'webdav.interval'",
  "'webdav.excludes'", "'webdav.snapshots'", "'log.level'", "'log.query'",
  "已选 ' + selectedNow.length + ' 个地址'", "'已配置' : '未配置'", "'已排除 ' + excludedCount + ' 项'",
  "个快照 / 查看快照", "'共 ' + (lq.count || 0) + ' 条 / 最近查询'"
];
for (const token of requiredTokens) check('has_' + token, src.includes(token));

const forbiddenTokens = [
  'textArea(', 'this.select(', 'textInput(s.mcp.port', 'textInput(s.webdav.intervalSec',
  '全部网卡', '风险自担', 'networkMode:', 'selectedIps:',
  'runtime.egk', 'EgkKeepAlive',
  '固定监听', '固定本机回环', '本机回环（已锁定）', 'toggle(true, null, true)', 'EGM 0.6.0',
  // v0.3.5: 不再自造二级页 header / 返回 / 系统返回拦截 / 自定义 subpage 状态
  'installBackIntercept', 'handleSystemBack', 'notifyListeners', 'AppPlugin', 'backbutton',
  "e.key !== 'Escape'", 'stopImmediatePropagation',
  'eg-subpage-', 'eg-section-title', 'sectionTitle',
  'renderSubpageHeader', 'openPrimary', 'backToPrimary', 'scrollPanelToTop',
  'panelState.subpage', 'ps.subpage', 'primaryScroll', '_forceScrollTop', '_scrollRestoreOverride',
  'setting-page-back-button', 'clickable-icon', "aria-label': '返回上一级'", 'chevron-left', 'M15 18l-6-6 6-6',
  '.eg-panel .setting-page-titlebar',
  // v0.3.6: 去重二级页标题/说明，禁止旧冗余文案与自定义行 mod-stepper
  "row.classList.add('mod-stepper')", '端口范围 1024–65535', '筛选条件用 chips 点选',
  '点选快速切换；可继续用上方步进微调。', '点选间隔；下限 20 秒。',
  '级别顺序：trace < debug < info < warn < error < fatal。',
  '恢复前会自动生成 pre-restore 快照；本地新改动会另存冲突副本，不会自动合并。'
];
for (const token of forbiddenTokens) check('no_' + token, !src.includes(token));
check('no_0_0_0_0', !src.includes('0.0.0.0'));


// EGM 0.7.0：127.0.0.1 只是普通可选项，归一化不再强制补回环；仅空列表回退。
check('normalize_no_forced_loopback', src.includes("if (!clean.length) clean.push('127.0.0.1');") &&
  !src.includes("if (clean.indexOf('127.0.0.1') < 0) clean.unshift('127.0.0.1');"));
check('listener_unified_no_locked_row', src.includes("var meta = isLoop ? '本机回环'") &&
  src.includes("ipBox.appendChild(self.settingRow(ip, meta || 'IPv4 网卡'") &&
  !src.includes("固定本机回环") && !src.includes("本机回环（已锁定）") &&
  !src.includes("127.0.0.1 · 本机回环"));
check('listener_actions_select_clear_refresh', src.includes("self.button('全选'") && src.includes("self.button('清空'") &&
  src.includes("self.button('刷新网卡'"));
check('listener_clear_falls_back_loopback', /self\.button\('清空'[\s\S]*?save\(\{ mcp: \{ bindAddresses: \['127\.0\.0\.1'\] \} \}\)/.test(src));
check('listener_offline_selected_shown', src.includes('当前离线，保留已选'));
check('listener_toggle_last_falls_back', src.includes("if (!cur.length) cur = ['127.0.0.1'];"));

// --- v0.3.1 滚动保持静态检查 ---
const scrollTokens = ['captureScrollState', 'restoreScrollState', 'scheduleScrollRestore', 'rerenderPreservingScroll',
  'requestAnimationFrame', 'setTimeout(restore, 60)', 'var _scrollState = this.captureScrollState(scrollRoot)',
  'self.rerenderPreservingScroll(container, savedScroll)', 'self.rerenderPreservingScroll(container)',
  'self.renderSubpageContent(pageKey, pageObj, savedScroll)', 'self.scheduleScrollRestore(savedScroll)'];
for (const token of scrollTokens) check('scroll_has_' + token.replace(/[^A-Za-z0-9_]/g, '_'), src.includes(token));
const rpStart = src.indexOf('    renderPanel: function (container, pageKey, pageObj) {');
const rpEnd = src.indexOf('\n  };', rpStart);
const rpBlock = rpStart >= 0 && rpEnd > rpStart ? src.slice(rpStart, rpEnd) : '';
const captureIdx = rpBlock.indexOf('var _scrollState = this.captureScrollState(scrollRoot);');
const emptyIdx = rpBlock.indexOf('empty(container);');
const restoreIdx = rpBlock.indexOf('self.scheduleScrollRestore(_scrollState);');
check('renderPanel_capture_before_empty', captureIdx >= 0 && emptyIdx > captureIdx, `capture=${captureIdx} empty=${emptyIdx}`);
check('renderPanel_restore_at_end', restoreIdx > emptyIdx && restoreIdx > rpBlock.lastIndexOf('runLogQuery(false)'), `restore=${restoreIdx}`);
check('save_uses_scroll_wrapper', /var save = function[\s\S]*?self\.rerenderPreservingScroll\(container, savedScroll\)[\s\S]*?\};/.test(src) &&
  /if \(isSubpage\) \{[\s\S]*?self\.renderSubpageContent\(pageKey, pageObj, savedScroll\);[\s\S]*?\}/.test(src));
check('tab_update_preserve_render', src.includes('update: function () { self.rerenderPreservingScroll(container); }') &&
  src.includes('renderTab: function () { self.renderPanel(container); }') &&
  src.includes('display: function () { self.renderPanel(container); }'));

// --- v0.3.5 原生 SettingPage 二级导航（app.setting.openPage） ---
check('subpage_entry_roles', src.includes("row.setAttribute('role', 'button')") &&
  src.includes("row.setAttribute('tabindex', '0')") &&
  src.includes("e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar'"));
check('native_setting_page_shape', src.includes("var rootEl = el('div', 'setting-page vertical-tab-content')") &&
  src.includes("rootEl.classList.add('eg-panel')") &&
  src.includes("var titlebarEl = el('div', 'setting-page-titlebar')") &&
  src.includes("var containerEl = el('div', 'setting-page-content')") &&
  src.includes('rootEl.appendChild(titlebarEl);') && src.includes('rootEl.appendChild(containerEl);') &&
  src.includes('titlebarEl: titlebarEl') && src.includes('containerEl: containerEl') &&
  src.includes('hide: function () {}'));
check('native_open_page_call', src.includes('openSubpage: function (key, title)') &&
  src.includes("if (a && a.setting && typeof a.setting.openPage === 'function')") &&
  src.includes('var page = this.createSettingPage(key, title);') &&
  src.includes('a.setting.openPage(page);') &&
  src.includes('display: function () {') && src.includes('self.renderSubpage(key, page);'));
check('native_page_rerender_lifecycle', src.includes('renderSubpageContent: function (key, page, preSaved)') &&
  src.includes('var saved = preSaved || this.captureScrollState(page.rootEl);') &&
  src.includes('this.renderPanel(page.containerEl, key, page);') &&
  src.includes('this.scheduleScrollRestore(saved);') &&
  src.includes('renderTab: function () { self.renderPanel(container); }'));
check('no_custom_back_or_subpage_state', !src.includes('installBackIntercept') &&
  !src.includes('handleSystemBack') && !src.includes('notifyListeners') &&
  !src.includes('renderSubpageHeader') && !src.includes('setting-page-back-button') &&
  !src.includes('clickable-icon') && !src.includes('eg-subpage-') &&
  !src.includes('panelState.subpage') && !src.includes('ps.subpage') &&
  !src.includes('openPrimary') && !src.includes('backToPrimary'));
const rpBlockAll = rpBlock || '';
const primaryStart = rpBlockAll.indexOf('function renderPrimary() {');
const subpagesStart = rpBlockAll.indexOf('/* ======================= 二级页');
const primaryBlock = primaryStart >= 0 && subpagesStart > primaryStart ? rpBlockAll.slice(primaryStart, subpagesStart) : '';
const subpageBlock = subpagesStart >= 0 ? rpBlockAll.slice(subpagesStart) : '';
check('primary_uses_subpage_entries', (primaryBlock.match(/self\.subpageEntry\(/g) || []).length >= 9);
check('native_groups_everywhere', primaryBlock.includes("beginGroup(container, 'MCP 服务')") &&
  primaryBlock.includes("beginGroup(container, 'WebDAV 云端备份')") &&
  primaryBlock.includes("beginGroup(container, '官方远端')") &&
  primaryBlock.includes("beginGroup(container, '日志')") &&
  subpageBlock.includes('beginGroup(content, ') &&
  src.includes("el('div', 'setting-group')") && src.includes("el('div', 'setting-item setting-item-heading')") &&
  src.includes("el('div', 'setting-items')") && src.includes('group._items = items;'));
check('native_no_bare_setting_item_on_container', primaryBlock.length > 0 &&
  !primaryBlock.includes('container.appendChild(self.settingRow(') &&
  !primaryBlock.includes('container.appendChild(self.subpageEntry(') &&
  !primaryBlock.includes('container.appendChild(self.statusRow(') &&
  !primaryBlock.includes('container.appendChild(self.button(') &&
  !primaryBlock.includes('container.appendChild(self.noteLine(') &&
  !primaryBlock.includes('self.sectionTitle(') && !primaryBlock.includes('container.appendChild(davStatus)') &&
  !subpageBlock.includes('content.appendChild(self.settingRow(') &&
  !subpageBlock.includes('container.appendChild(self.settingRow(') &&
  !rpBlockAll.includes('self.sectionTitle('));
check('native_switch_rows_mod_toggle', src.includes("if (isToggle) row.classList.add('mod-toggle');") &&
  src.includes("row.classList.add('mod-toggle')"));
check('native_navigable_row_markup', src.includes("'setting-item mod-navigable tappable'") &&
  src.includes("'setting-item-value'") && src.includes("'setting-item-chevron'") &&
  src.includes("egIcon('chevron-right', 18)") && src.includes("role', 'button'") && src.includes("tabindex', '0'"));
check('native_actions_and_status_in_cards', src.includes('self.settingRow(title, desc, wrap)') &&
  src.includes("el('div', 'setting-item eg-status-row')") &&
  src.includes("el('div', 'eg-button-row')") && src.includes('addActionRow(mcpGroup') &&
  src.includes('addActionRow(davGroup') && src.includes('addStatus(mcpGroup') && src.includes('addStatus(davGroup'));
check('native_titlebar_not_overridden', !src.includes('.eg-panel .setting-page-titlebar') &&
  !src.includes('setting-page-back-button') && !src.includes('.setting-page-title {') &&
  !src.includes('display: inline-flex !important; align-items: center; justify-content: center; color'));
check('native_titlebar_preserved_not_hidden', src.includes("var titlebarEl = el('div', 'setting-page-titlebar')") &&
  src.includes('rootEl.appendChild(titlebarEl);') &&
  !src.includes("'.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar { display: none !important; }'") &&
  !src.includes("'.is-phone .modal.mod-settings .setting-page.eg-panel > .setting-page-titlebar + .setting-page-content { padding-top: 8px !important; }'") &&
  !src.includes("'.setting-page.eg-panel > .setting-page-content > .setting-group:first-child { margin-top: 0; }'") &&
  !/\.setting-page-titlebar[^'}]*\{[^}]*display:\s*none/i.test(src) &&
  !/\.setting-page-titlebar\s*\+\s*\.setting-page-content/.test(src) &&
  !/titlebar[^'}]*\{[^}]*margin-top:\s*-/.test(src));
check('session_nonce_bridge_guard', src.includes("var SESSION_NONCE = String(window.__EG_OBSIDIAN_SESSION__ || '');") &&
  src.includes('try { delete window.__EG_OBSIDIAN_SESSION__; } catch (e) {}') &&
  src.includes('return !!(SESSION_NONCE && window.EGObsidianNative') &&
  src.includes('if (!SESSION_NONCE) return null;') &&
  src.includes('args.unshift(SESSION_NONCE);') &&
  src.includes("bridge.call('getNetworkCandidates')") &&
  !/(?:window\.)?EGObsidianNative\s*\.\s*\w+\s*\(/.test(src));
check('primary_has_no_long_lists', primaryBlock.length > 0 &&
  !primaryBlock.includes('self.stepper(') && !primaryBlock.includes('self.chips(') &&
  !primaryBlock.includes('EXCLUDE_PRESETS') && !primaryBlock.includes('passwordField(') &&
  !primaryBlock.includes("self.settingRow('读工具'") &&
  !primaryBlock.includes("self.settingRow('服务器地址'") &&
  !primaryBlock.includes("self.settingRow('日志级别筛选'") &&
  !primaryBlock.includes('ipBox') && !primaryBlock.includes('snapList = el(') &&
  !primaryBlock.includes('logList = el('));
check('subpages_have_controls', subpageBlock.includes('self.stepper(') && subpageBlock.includes('self.chips(') &&
  subpageBlock.includes('EXCLUDE_PRESETS') && subpageBlock.includes('passwordField(') &&
  subpageBlock.includes("self.settingRow('读工具'") && subpageBlock.includes("self.settingRow('服务器地址'") &&
  subpageBlock.includes("self.settingRow('日志级别筛选'") && subpageBlock.includes('eg-log-list') &&
  subpageBlock.includes('eg-snapshot-list'));
check('primary_log_detail_not_rendered', primaryBlock.includes("self.subpageEntry('日志查询与导出'") &&
  !primaryBlock.includes("self.settingRow('target 列表'") && !primaryBlock.includes("self.settingRow('每页条数'"));
check('subpage_keys_all_mapped', ["'mcp.port'", "'mcp.network'", "'mcp.tools'", "'webdav.connection'",
  "'webdav.interval'", "'webdav.excludes'", "'webdav.snapshots'", "'log.level'", "'log.query'"]
  .every(k => rpBlockAll.includes(k)));
check('subpage_content_uses_page_container', subpageBlock.includes('var content = container;') &&
  !subpageBlock.includes('renderSubpageHeader'));
// --- v0.3.6 去重二级页标题/说明 / 一级 desc 精简 ---
check('subpage_no_duplicate_group_titles', (subpageBlock.match(/beginGroup\(content, ''\)/g) || []).length >= 9 &&
  ['端口','监听网卡','工具权限','连接配置','备份间隔','排除项（开启的项不备份）','快照操作','最低记录级别','日志筛选']
    .every(t => !subpageBlock.includes("beginGroup(content, '" + t + "')")) &&
  subpageBlock.includes("beginGroup(content, '备份快照')") && subpageBlock.includes("beginGroup(content, '日志结果')"));
check('primary_desc_concise', ["self.subpageEntry('端口',", "self.subpageEntry('监听网卡',", "self.subpageEntry('工具权限',",
  "self.subpageEntry('连接配置',", "self.subpageEntry('备份间隔',", "self.subpageEntry('排除项',",
  "self.subpageEntry('快照列表',", "self.subpageEntry('最低记录级别',", "self.subpageEntry('日志查询与导出',"]
  .every(t => primaryBlock.includes(t)) &&
  ["'1024–65535'", "'选择监听的 IPv4 地址'", "'MCP 读写删权限'", "'WebDAV 地址与账号'", "'自动备份周期'",
   "'不参与备份的路径'", "'查看与恢复备份'", "'日志落盘最低级别'", "'筛选、查看与导出'"].every(t => primaryBlock.includes(t)));
check('subpage_no_redundant_footers', !src.includes('端口范围 1024–65535') &&
  !src.includes('Obsidian 在前台可见时按该间隔自动备份；退后台或锁屏时停止。') &&
  !src.includes('级别顺序：trace < debug < info < warn < error < fatal。') &&
  !src.includes('恢复前会自动生成 pre-restore 快照；本地新改动会另存冲突副本，不会自动合并。') &&
  src.includes("self.settingRow('端口号', '1024–65535，冲突自动顺延。'") &&
  src.includes("self.settingRow('最低级别', ''") &&
  src.includes("preset.pattern + ' · ' + preset.desc"));

// --- v0.3.1 紧凑横向 CSS 静态检查 ---
const styleStart = src.indexOf("'.eg-chips {");
const styleEnd = src.indexOf("'.eg-password-wrap {", styleStart);
const styleBlockRaw = styleStart >= 0 && styleEnd > styleStart ? src.slice(styleStart, styleEnd) : '';
// 将 JS 字符串数组拼接的 CSS 还原为单一文本，便于跨行断言声明。
const styleBlock = styleBlockRaw.replace(/'\s*,\s*\n\s*'/g, '\n');
check('css_chips_compact_start', /\.eg-chips \{[^}]*justify-content:\s*flex-start\s*!important/.test(styleBlock));
check('css_chips_compact_wrap', /\.eg-chips \{[^}]*flex-wrap:\s*wrap\s*!important/.test(styleBlock));
check('css_chips_tight_spacing', /\.eg-chips \{[^}]*gap:\s*5px\s*!important/.test(styleBlock) &&
  /\.eg-chip[^{]*\{[^}]*padding:\s*4px 9px\s*!important/.test(styleBlock));
check('css_chip_auto_width', /\.eg-chip[^{]*\{[^}]*width:\s*auto\s*!important/.test(styleBlock) &&
  /\.eg-chip[^{]*\{[^}]*flex:\s*0 0 auto\s*!important/.test(styleBlock));
check('css_chip_no_full_width', !/\.eg-chip(?![a-zA-Z-])[^{]*\{[^}]*width:\s*100%/.test(styleBlock));
check('css_stepper_single_row', /\.eg-stepper \{[^}]*flex-wrap:\s*nowrap\s*!important/.test(styleBlock) &&
  /\.eg-stepper \{[^}]*width:\s*100%/.test(styleBlock));
check('css_step_btn_auto_width', /\.eg-step-btn\.button,\s*\.eg-step-btn\s*\{[^}]*width:\s*auto\s*!important/.test(styleBlock) &&
  /\.eg-step-btn\.button,\s*\.eg-step-btn\s*\{[^}]*flex:\s*0 0 auto\s*!important/.test(styleBlock));
check('css_step_btn_no_full_width', !/\.eg-step-btn[^{]*\{[^}]*width:\s*100%/.test(styleBlock));
check('css_stepper_value_styled_not_black', /\.eg-stepper-value \{[^}]*background:\s*var\(--background-secondary\)/.test(styleBlock) &&
  /\.eg-stepper-value \{[^}]*color:\s*var\(--text-normal\)/.test(styleBlock) &&
  /\.eg-stepper-value \{[^}]*white-space:\s*nowrap/.test(styleBlock));
check('css_locked_toggle_not_dim', src.includes('.checkbox-container.is-locked { opacity: 1; pointer-events: none;') &&
  src.includes('.checkbox-container.is-locked.is-enabled { opacity: 0.92; }'));
check('setting_row_wide_control', src.includes("ctl.classList.add('eg-control-wide')") &&
  src.includes("'.eg-setting-row > .setting-item-control.eg-control-wide"));

// 迁移/归一化必备逻辑（仅旧配置兼容代码允许出现旧字段名）
check('migration_bindAddresses', src.includes('m.bindAddresses = bind') && src.includes('delete m.networkMode') &&
  src.includes('delete m.selectedIps') && src.includes('delete s.keepalive'));
check('exclude_presets_cover_required', (() => {
  const m = src.match(/var EXCLUDE_PRESETS = \[([\s\S]*?)\];/);
  if (!m) return false;
  return ['.obsidian/workspace*.json', '.obsidian/eg-obsidian/', '.obsidian/cache/',
    '.obsidian/plugins/', '.trash/', '.git/', '.DS_Store'].every(p => m[1].includes("'" + p + "'"));
})());

// ---- 2. 提取排除项 / IPv4 函数并测试 ----
function extractFn(name) {
  const idx = src.indexOf('function ' + name + '(');
  if (idx < 0) throw new Error('missing function ' + name);
  const brace = src.indexOf('{', idx);
  let depth = 0, i = brace;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(idx, i);
}
const presetsMatch = src.match(/var EXCLUDE_PRESETS = \[[\s\S]*?\];/);
const legacyMatch = src.match(/var LEGACY_WORKSPACE_EXCLUDES = \{[^\n]*\};/);
const ipv4ReMatch = src.match(/var IPV4_RE = [^\n]*;/);
const helperCode = [
  presetsMatch[0], legacyMatch[0], ipv4ReMatch[0],
  extractFn('parseExcludesState'), extractFn('composeExcludes'), extractFn('isValidBindIpv4')
].join('\n');
const helpers = new Function(helperCode + '\nreturn { EXCLUDE_PRESETS, parseExcludesState, composeExcludes, isValidBindIpv4 };')();

const ex = helpers.parseExcludesState([
  '.obsidian/workspace.json',
  '.obsidian/workspace-mobile.json',
  '.obsidian/cache/',
  '.trash/',
  'custom/private/',
  'another/custom.md'
].join('\n'));
check('exclude_legacy_workspace_maps_wildcard', ex.selected['.obsidian/workspace*.json'] === true);
check('exclude_presets_parsed', ex.selected['.obsidian/cache/'] === true && ex.selected['.trash/'] === true);
check('exclude_custom_preserved', ex.custom.join('|') === 'custom/private/|another/custom.md', JSON.stringify(ex.custom));
const composed = helpers.composeExcludes(ex.selected, ex.custom);
check('exclude_compose_contains_all_selected', composed.includes('.obsidian/workspace*.json') &&
  composed.includes('.obsidian/cache/') && composed.includes('.trash/') &&
  composed.includes('custom/private/') && composed.includes('another/custom.md'), composed);
check('exclude_compose_drops_legacy_dup', !composed.includes('.obsidian/workspace.json'));

for (const ip of ['127.0.0.1', '192.168.1.226', '10.8.0.2']) {
  check('valid_ip_' + ip, helpers.isValidBindIpv4(ip) === true);
}
for (const ip of ['0.0.0.0', '169.254.1.2', '224.0.0.1', '255.255.255.255', 'not-an-ip', '192.168.1']) {
  check('invalid_ip_' + ip, helpers.isValidBindIpv4(ip) === false);
}

// ---- 3. DOM stub + 提取 chips / stepper 并测试 ----
class ClassList {
  constructor() { this.set = new Set(); }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
}
class El {
  constructor(tag, cls, text) {
    this.tagName = String(tag || '').toUpperCase();
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.textContent = text == null ? '' : String(text);
    this.style = {};
    this.classList = new ClassList();
    if (cls) String(cls).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
  }
  setAttribute(k, v) { this.attrs[String(k)] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  click() { (this.listeners.click || []).forEach(fn => fn({ preventDefault() {} })); }
}
function el(tag, cls, text, attrs) {
  const node = new El(tag, cls, text);
  if (attrs) Object.keys(attrs).forEach(k => node.setAttribute(k, attrs[k]));
  return node;
}
const uiStart = src.indexOf('    chips: function (value, options, onChange, opts) {');
const uiEnd = src.indexOf('\n    noteLine: function (text, cls) {', uiStart);
if (uiStart < 0 || uiEnd < 0) {
  console.error('FAIL extract_ui_controls');
  process.exit(1);
}
const uiBlock = src.slice(uiStart, uiEnd).replace(/,\s*$/, '');
let ui;
try {
  ui = new Function('el', 'return {' + uiBlock + '};')(el);
} catch (e) {
  console.error('FAIL compile_ui_controls: ' + e.message);
  process.exit(1);
}

// chips: 初始选中 + 点击切换 + 单次回调 + appendCurrent
{
  let calls = [];
  const box = ui.chips('b', [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], v => calls.push(v));
  check('chips_initial_selected', box.children[1].classList.contains('is-selected') &&
    box.children[1].getAttribute('aria-pressed') === 'true');
  check('chips_initial_unselected', !box.children[0].classList.contains('is-selected') &&
    box.children[0].getAttribute('aria-pressed') === 'false');
  box.children[0].click();
  check('chips_click_callback', calls.length === 1 && calls[0] === 'a', JSON.stringify(calls));
  check('chips_click_selected_moves', box.children[0].classList.contains('is-selected') &&
    !box.children[1].classList.contains('is-selected'));
  box.children[0].click();
  check('chips_click_same_no_duplicate', calls.length === 1);
  check('chips_role_group', box.getAttribute('role') === 'group');
  const appended = ui.chips('777', [{ value: '50', label: '50' }], null, { appendCurrent: true });
  check('chips_append_current', appended.children.length === 2 &&
    appended.children[1].textContent === '777（当前）' && appended.children[1].classList.contains('is-selected'));
}

// stepper: ±1 / ±100、边界钳制、值非输入框
{
  let calls = [];
  const box = ui.stepper(27125, { min: 1024, max: 65535, step: 1, largeStep: 100, 'default': 27125 }, v => calls.push(v));
  const minusLarge = box.children[0], minus = box.children[1], val = box.children[2], plus = box.children[3], plusLarge = box.children[4];
  check('stepper_value_span', val.tagName === 'SPAN' && val.textContent === '27125' && val.classList.contains('eg-stepper-value'));
  plusLarge.click();
  check('stepper_plus100', val.textContent === '27225' && calls[calls.length - 1] === 27225);
  minusLarge.click();
  check('stepper_minus100', val.textContent === '27125' && calls[calls.length - 1] === 27125);
  plus.click();
  check('stepper_plus1', val.textContent === '27126' && calls[calls.length - 1] === 27126);
  minus.click();
  check('stepper_minus1_back', val.textContent === '27125' && calls[calls.length - 1] === 27125);
  const low = ui.stepper(1024, { min: 1024, max: 65535, step: 1, largeStep: 100 }, () => { calls.push('low'); });
  low.children[1].click();
  check('stepper_min_clamp', low.children[2].textContent === '1024');
  low.children[0].click();
  check('stepper_min_large_clamp', low.children[2].textContent === '1024');
  const high = ui.stepper(65535, { min: 1024, max: 65535, step: 1, largeStep: 100 }, () => { calls.push('high'); });
  high.children[3].click();
  check('stepper_max_clamp', high.children[2].textContent === '65535');
  check('stepper_buttons_labeled', plusLarge.textContent === '+100' && minusLarge.textContent === '−100');
}


// ---- 4. 滚动保持 helper 单测（多级滚动容器） ----
function extractMethod(name) {
  const sig = '    ' + name + ': function';
  const idx = src.indexOf(sig);
  if (idx < 0) throw new Error('missing method ' + name);
  const brace = src.indexOf('{', idx);
  let depth = 0, i = brace;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(idx, i).replace(/,\s*$/, '');
}
try {
  const scrollCode = ['captureScrollState', 'restoreScrollState', 'scheduleScrollRestore'].map(extractMethod).join(',\n');
  let rafQueue = [], timeoutQueue = [];
  const fakeDoc = {
    querySelectorAll: function () { return [documentShell]; },
    scrollingElement: null, documentElement: null, body: null
  };
  let documentShell = { scrollTop: 0, scrollLeft: 0 };
  const containerStub = { scrollTop: 777, scrollLeft: 3, parentElement: null };
  const ancestorStub = { scrollTop: 1234, scrollLeft: 0, parentElement: null };
  const modalStub = { scrollTop: 55, scrollLeft: 2, parentElement: null };
  containerStub.parentElement = ancestorStub;
  ancestorStub.parentElement = modalStub;
  fakeDoc.scrollingElement = { scrollTop: 0, scrollLeft: 0 };
  fakeDoc.documentElement = { scrollTop: 0, scrollLeft: 0 };
  fakeDoc.body = { scrollTop: 0, scrollLeft: 0 };
  documentShell = { scrollTop: 99, scrollLeft: 1 };
  let winX = 0, winY = 444;
  const fakeWindow = {
    scrollX: winX, scrollY: winY,
    scrollTo: function (x, y) { this.scrollX = x; this.scrollY = y; }
  };
  const fakeRaf = fn => { rafQueue.push(fn); };
  const fakeSetTimeout = (fn, ms) => { timeoutQueue.push({ fn, ms }); };
  const scrollObj = new Function('document', 'window', 'requestAnimationFrame', 'setTimeout',
    'return {' + scrollCode + '};')(fakeDoc, fakeWindow, fakeRaf, fakeSetTimeout);
  const saved = scrollObj.captureScrollState(containerStub);
  check('scroll_capture_sets', saved.some(x => x.node === containerStub && x.top === 777) &&
    saved.some(x => x.node === ancestorStub && x.top === 1234) &&
    saved.some(x => x.node === modalStub && x.top === 55) &&
    saved.some(x => x.node === documentShell && x.top === 99) &&
    saved.some(x => x.win && x.top === 444), JSON.stringify(saved.map(x => ({ top: x.top, win: !!x.win }))));
  // 模拟重渲染/WebView 将全部滚动清零
  containerStub.scrollTop = 0; ancestorStub.scrollTop = 0; modalStub.scrollTop = 0;
  documentShell.scrollTop = 0; fakeWindow.scrollY = 0;
  scrollObj.restoreScrollState(saved);
  check('scroll_restore_sync', containerStub.scrollTop === 777 && ancestorStub.scrollTop === 1234 &&
    modalStub.scrollTop === 55 && documentShell.scrollTop === 99 && fakeWindow.scrollY === 444);
  // schedule: 立即恢复 + rAF 恢复 + 60ms 延时恢复
  containerStub.scrollTop = 0; ancestorStub.scrollTop = 0; modalStub.scrollTop = 0;
  documentShell.scrollTop = 0; fakeWindow.scrollY = 0;
  scrollObj.scheduleScrollRestore(saved);
  check('scroll_schedule_immediate', containerStub.scrollTop === 777 && ancestorStub.scrollTop === 1234 &&
    modalStub.scrollTop === 55 && documentShell.scrollTop === 99 && fakeWindow.scrollY === 444);
  check('scroll_schedule_registered', rafQueue.length >= 1 && timeoutQueue.some(t => t.ms === 60) &&
    timeoutQueue.some(t => t.ms === 0));
  // WebView 在 rAF 前再次归零
  containerStub.scrollTop = 0; ancestorStub.scrollTop = 0; modalStub.scrollTop = 0;
  documentShell.scrollTop = 0; fakeWindow.scrollY = 0;
  while (rafQueue.length) { const fn = rafQueue.shift(); fn(); }
  check('scroll_schedule_raf_restore', containerStub.scrollTop === 777 && ancestorStub.scrollTop === 1234 &&
    modalStub.scrollTop === 55 && documentShell.scrollTop === 99 && fakeWindow.scrollY === 444);
  // WebView 在 60ms 延时前再次归零
  containerStub.scrollTop = 0; ancestorStub.scrollTop = 0; modalStub.scrollTop = 0;
  documentShell.scrollTop = 0; fakeWindow.scrollY = 0;
  timeoutQueue.filter(t => t.ms === 60).forEach(t => t.fn());
  check('scroll_schedule_timeout_restore', containerStub.scrollTop === 777 && ancestorStub.scrollTop === 1234 &&
    modalStub.scrollTop === 55 && documentShell.scrollTop === 99 && fakeWindow.scrollY === 444);
  // rerenderPreservingScroll：renderPanel 清空并重建导致滚动归零后需恢复
  const rerenderCode = ['captureScrollState', 'restoreScrollState', 'scheduleScrollRestore', 'rerenderPreservingScroll'].map(extractMethod).join(',\n');
  rafQueue = []; timeoutQueue = [];
  const rerenderObj = new Function('document', 'window', 'requestAnimationFrame', 'setTimeout',
    'return {' + rerenderCode + '};')(fakeDoc, fakeWindow, fakeRaf, fakeSetTimeout);
  containerStub.scrollTop = 777; ancestorStub.scrollTop = 1234; modalStub.scrollTop = 55; documentShell.scrollTop = 99; fakeWindow.scrollY = 444;
  rerenderObj.renderPanel = function (c) { c.scrollTop = 0; ancestorStub.scrollTop = 0; modalStub.scrollTop = 0; documentShell.scrollTop = 0; fakeWindow.scrollY = 0; };
  rerenderObj.rerenderPreservingScroll(containerStub);
  check('rerender_restores_scroll', containerStub.scrollTop === 777 && ancestorStub.scrollTop === 1234 &&
    modalStub.scrollTop === 55 && documentShell.scrollTop === 99 && fakeWindow.scrollY === 444);
} catch (e) {
  check('scroll_helper_compile_and_run', false, e.message + '\n' + e.stack);
}


// ---- 5. 原生 setting-row / 分组 / 二级入口行 DOM/键盘交互单测 ----
try {
  const entryCode = extractMethod('subpageEntry');
  const fakeIcon = (name) => el('svg', 'eg-icon svg-icon', '', { viewBox: '0 0 24 24', 'data-icon': name });
  const entryUi = new Function('el', 'egIcon', 'return {' + entryCode + '};')(el, fakeIcon);
  let opened = 0;
  const row = entryUi.subpageEntry('端口', '说明', '27125', () => { opened++; });
  check('subpage_entry_dom_role', row.getAttribute('role') === 'button' && row.getAttribute('tabindex') === '0' &&
    row.classList.contains('setting-item') && row.classList.contains('mod-navigable') && row.classList.contains('tappable') &&
    !Array.from(row.classList.set).some(c => c.indexOf('eg-subpage') >= 0) && row._summaryEl.textContent === '27125');
  const ctl = row.children[1];
  check('subpage_entry_dom_meta', ctl.classList.contains('setting-item-control') &&
    ctl.children[0].classList.contains('setting-item-value') && ctl.children[0].classList.contains('eg-subpage-summary') === false &&
    ctl.children[1].classList.contains('setting-item-chevron') && ctl.children[1].classList.contains('eg-subpage-arrow') === false &&
    ctl.children[1].children[0].tagName === 'SVG' && ctl.children[1].children[0].getAttribute('viewBox') === '0 0 24 24');
  row.click();
  check('subpage_entry_click', opened === 1);
  row.listeners.keydown.forEach(fn => fn({ key: 'Enter', preventDefault() {} }));
  row.listeners.keydown.forEach(fn => fn({ key: ' ', preventDefault() {} }));
  check('subpage_entry_keyboard', opened === 3);
  row.listeners.keydown.forEach(fn => fn({ key: 'Enter', repeat: true, preventDefault() {} }));
  check('subpage_entry_keyboard_repeat_ignored', opened === 3);
  const rowCode = ['settingRow', 'settingGroup', 'statusRow'].map(extractMethod).join(',\n');
  const rowUi = new Function('el', 'return {' + rowCode + '};')(el);
  const grp = rowUi.settingGroup('MCP 服务');
  check('setting_group_dom', grp.classList.contains('setting-group') && grp.children.length === 2 &&
    grp.children[0].classList.contains('setting-item') && grp.children[0].classList.contains('setting-item-heading') &&
    grp.children[0].children[0].textContent === 'MCP 服务' && grp.children[0].children[1].classList.contains('setting-item-control') &&
    grp.children[1].classList.contains('setting-items') && grp._items === grp.children[1]);
  const tRow = rowUi.settingRow('启用', '说明', el('label', 'checkbox-container'));
  check('setting_row_toggle_mod', tRow.classList.contains('setting-item') && tRow.classList.contains('mod-toggle'));
  const sRow = rowUi.settingRow('端口', '说明', el('div', 'eg-stepper'));
  check('setting_row_stepper_no_mod', !sRow.classList.contains('mod-stepper') &&
    sRow.children[1].classList.contains('eg-control-wide'));
  const aRow = rowUi.settingRow('操作', '说明', el('div', 'eg-button-row'));
  check('setting_row_action_mod', aRow.classList.contains('mod-action') &&
    aRow.children[1].classList.contains('eg-control-wide'));
  const stRow = rowUi.statusRow('状态文本');
  check('setting_status_row_dom', stRow.classList.contains('setting-item') &&
    stRow.classList.contains('eg-status-row') && stRow._textEl.textContent === '状态文本' &&
    stRow._textEl.classList.contains('setting-item-description'));
} catch (e) {
  check('subpage_entry_dom', false, e.message + '\n' + e.stack);
}

// ---- 6. 原生 SettingPage 导航单测（mock app.setting.openPage / closePage / renderTab） ----
try {
  const pageMethods = ['createSettingPage', 'renderSubpageContent', 'renderSubpage', 'openSubpage', 'installSettingsTab'].map(extractMethod).join(',\n');
  const originalSetting = {};
  let activeTab = null;
  const pageStack = [];
  const fakeSetting = {
    addSettingTab: function (tab) { this._tab = tab; activeTab = tab; },
    openPage: function (page) {
      if (pageStack.some(x => x.page === page)) return;
      // 模拟原生：清空 titlebarEl 并创建返回按钮/标题，清空 containerEl，display，入栈
      page.titlebarEl.empty();
      page.titlebarEl.appendChild(el('div', 'clickable-icon setting-page-back-button'));
      page.titlebarEl.appendChild(el('div', 'setting-page-title', page.title));
      page.containerEl.empty();
      pageStack.push({ page: page });
      page.display();
    },
    onHistoryBack: function () { this.closePage(); },
    closePage: function () {
      const item = pageStack.pop();
      if (!item) return;
      item.page.hide();
      if (pageStack.length) pageStack[pageStack.length - 1].page.display();
      else if (activeTab) activeTab.renderTab();
    }
  };
  const fakeApp = { setting: fakeSetting };
  const renderCalls = [];
  const scrollCalls = [];
  const restoreCalls = [];
  const fakeSelf = {
    panelState: {},
    captureScrollState: function (root) { scrollCalls.push(root); return [{ node: root, top: 321 }]; },
    renderPanel: function (containerArg, key, page) { renderCalls.push({ container: containerArg, key: key || null, page: page || null }); },
    scheduleScrollRestore: function (saved) { restoreCalls.push(saved); },
    rerenderPreservingScroll: function (c) { this.renderPanel(c); }
  };
  const uiObj = new Function('el', 'app', 'EgLog', 'return {' + pageMethods + '};')((t, c, x) => {
    const n = el(t, c, x);
    n.empty = function () { this.children = []; };
    return n;
  }, () => fakeApp, () => {});
  Object.keys(uiObj).forEach(k => { if (typeof uiObj[k] === 'function') uiObj[k] = uiObj[k].bind(uiObj); });
  // 把 stub 注入到 uiObj（uiObj 自己含 installSettingsTab）；合并 self 方法
  Object.keys(fakeSelf).forEach(k => {
    if (typeof fakeSelf[k] === 'function') uiObj[k] = fakeSelf[k].bind(uiObj);
    else uiObj[k] = fakeSelf[k];
  });
  // installSettingsTab
  uiObj.installSettingsTab();
  const tab = fakeSetting._tab;
  check('tab_has_render_tab_display_update', !!tab && typeof tab.renderTab === 'function' && typeof tab.display === 'function' &&
    typeof tab.update === 'function' && tab.containerEl.classList.contains('vertical-tab-content') &&
    tab.setting === fakeSetting);
  renderCalls.length = 0;
  tab.renderTab();
  check('tab_render_tab_renders_primary', renderCalls.length === 1 && renderCalls[0].container === tab.containerEl &&
    renderCalls[0].key === null && renderCalls[0].page === null);
  renderCalls.length = 0;
  tab.display();
  check('tab_display_renders_primary', renderCalls.length === 1 && renderCalls[0].container === tab.containerEl && renderCalls[0].key === null);
  renderCalls.length = 0; scrollCalls.length = 0; restoreCalls.length = 0;
  const opened = uiObj.openSubpage('mcp.network', '监听网卡');
  check('open_subpage_uses_native_openPage', pageStack.length === 1 && pageStack[0].page === opened &&
    opened.title === '监听网卡' && opened._egPage === 'mcp.network' &&
    opened.rootEl.classList.contains('setting-page') && opened.rootEl.classList.contains('vertical-tab-content') &&
    opened.rootEl.classList.contains('eg-panel') && opened.titlebarEl.classList.contains('setting-page-titlebar') &&
    opened.containerEl.classList.contains('setting-page-content') &&
    opened.titlebarEl.children.some(c => c.classList.contains('setting-page-title') && c.textContent === '监听网卡') &&
    renderCalls.length === 1 && renderCalls[0].container === opened.containerEl &&
    renderCalls[0].key === 'mcp.network' && renderCalls[0].page === opened);
  check('open_subpage_page_display_renders_container', scrollCalls[scrollCalls.length - 1] === opened.rootEl &&
    restoreCalls.length >= 1);
  // 页面内保存：只重渲染 page.containerEl，捕获/恢复 page.rootEl 滚动，不触碰一级
  renderCalls.length = 0; scrollCalls.length = 0; restoreCalls.length = 0;
  const saved = [{ node: opened.rootEl, top: 456 }];
  uiObj.renderSubpageContent('mcp.network', opened, saved);
  check('subpage_save_keeps_page_and_scroll', renderCalls.length === 1 && renderCalls[0].container === opened.containerEl &&
    renderCalls[0].key === 'mcp.network' && renderCalls[0].page === opened && pageStack.length === 1 &&
    restoreCalls.length >= 1 && restoreCalls[0] === saved);
  // 页面内默认保存（无预存）：捕获 page.rootEl
  renderCalls.length = 0; scrollCalls.length = 0; restoreCalls.length = 0;
  uiObj.renderSubpageContent('mcp.network', opened);
  check('subpage_save_captures_page_root', scrollCalls[0] === opened.rootEl && renderCalls.length === 1 &&
    renderCalls[0].container === opened.containerEl && restoreCalls.length >= 1);
  // 模拟原生 closePage：弹栈并触发 activeTab.renderTab() 重绘一级
  renderCalls.length = 0;
  fakeSetting.onHistoryBack();
  check('native_close_page_returns_primary_via_renderTab', pageStack.length === 0 && renderCalls.length === 1 &&
    renderCalls[0].container === tab.containerEl && renderCalls[0].key === null && renderCalls[0].page === null);
  // 无原生 openPage 时 DOM 兜底 inline 二级页
  renderCalls.length = 0;
  const fallbackHost = el('div', 'vertical-tab-content eg-panel');
  uiObj.panel = fallbackHost;
  const oldAppSetting = fakeApp.setting;
  fakeApp.setting = {};
  const fb = uiObj.openSubpage('log.level', '最低记录级别');
  check('fallback_inline_subpage_no_openPage', fb && fb._egFallback === true && fb.rootEl === fallbackHost &&
    renderCalls.length === 1 && renderCalls[0].container === fallbackHost && renderCalls[0].key === 'log.level' &&
    renderCalls[0].page === fb);
  fakeApp.setting = oldAppSetting;
} catch (e) {
  check('native_setting_page_methods', false, e.message + '\n' + e.stack);
}

if (failures) {
  console.error('UI CONTROLS TEST FAILED: ' + failures);
  process.exit(1);
}
console.log('ALL PASS');
