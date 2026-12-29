/* =============================================================================
 * EGObsidian v0.3.2 —— 注入前端脚本（单文件、无外部依赖、可重复注入幂等）
 *
 * 目标宿主：Obsidian Android 1.16.x（WebView，Capacitor 壳）。
 * 本文件只在 WebView 内运行，不修改官方 APK、不引用任何 CDN / 字体 / 第三方 UI 库，
 * 样式全部复用 Obsidian 自身 CSS 变量与 `.setting-item*` / `.checkbox-container` /
 * `.vertical-tab-*` 等既有类名。
 *
 * 暴露面：
 *   window.__EG_OBSIDIAN__.invoke(op, argsJson)  全套 vault / 备份工具（异步）
 *   window.__EG_OBSIDIAN__.version
 *   window.__EG_OBSIDIAN__.logs()
 *   window.__EG_OBSIDIAN__.state()
 *
 * 原生桥（@JavascriptInterface 注入名 `EGObsidianNative`）：
 *   getBridgeState()            -> JSON 字符串：runtime + settings（含凭据，仅原生持有）
 *   saveSettings(settingsJson)  -> JSON 字符串：合并持久化配置，返回 {ok, settings, runtime}
 *   log(level, msg)             -> 可选：把 JS 日志转发到原生 EGLC
 *   postResult(id, json)        -> 可选：异步工具结果回包
 *   copyText(text)              -> 可选：复制到剪贴板
 *   queryLogs(reqJson)          -> EGLC 查询：{ok, items, nextCursor, hasMore, count, stats}
 *   exportLogs(reqJson)         -> EGLC 导出 JSONL：{ok, path, count} 或 {ok:false, error}
 *   getNetworkCandidates()       -> {ok, port, items:[{ip, family, iface, label, url}]}
 *
 * 0.3.0 配置 schema（v6）：
 *   mcp:      enabled / port / bindAddresses[]（具体 IPv4，默认 127.0.0.1）/
 *             toolRead / toolWrite / toolDelete / autoSaveActive
 *   webdav / official / logging
 *   （旧 networkMode/selectedIps 与 keepalive 字段在归一化时迁移/清理）
 *
 * 凭据（MCP Token、WebDAV 账号密码、加密密钥）一律只经原生桥读写，不写入 vault、
 * 不进入备份快照、不出现在 MCP 可读的配置回包里。
 * ========================================================================== */

(function () {
  'use strict';

  /* 幂等保护：重复注入直接退出，不重复挂载观察者 / 面板 / 队列。 */
  if (window.__EG_OBSIDIAN_INJECTED__) {
    return;
  }
  window.__EG_OBSIDIAN_INJECTED__ = true;

  var VERSION = '0.3.5';

  /* ---------------------------------------------------------------------------
   * 0. 常量与默认配置
   * ------------------------------------------------------------------------ */

  var TRASH_ROOT = '.trash/eg-obsidian';
  var OBJECT_BUCKET_LEN = 2;

  var EXCLUDE_PRESETS = [
    { pattern: '.obsidian/workspace*.json', name: '工作区布局', desc: 'workspace / workspace-mobile 等布局缓存' },
    { pattern: '.obsidian/eg-obsidian/', name: 'EGObsidian 数据', desc: '模块日志与私有数据' },
    { pattern: '.obsidian/cache/', name: 'Obsidian 缓存', desc: '可重建的缓存目录' },
    { pattern: '.obsidian/plugins/', name: '社区插件', desc: '插件目录' },
    { pattern: '.trash/', name: '回收站', desc: 'Obsidian 回收站' },
    { pattern: '.git/', name: 'Git 版本库', desc: '版本库元数据' },
    { pattern: '.DS_Store', name: 'macOS 元数据', desc: '系统隐藏文件' }
  ];
  var DEFAULT_EXCLUDES = EXCLUDE_PRESETS.map(function (x) { return x.pattern; }).join('\n');
  var LEGACY_WORKSPACE_EXCLUDES = { '.obsidian/workspace.json': true, '.obsidian/workspace-mobile.json': true };

  /** 解析排除项：预设开关 + 旧 workspace 等价项 + 保留的自定义规则。 */
  function parseExcludesState(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    var selected = {}, custom = [], legacyWorkspace = false;
    var presetMap = {};
    for (var i = 0; i < EXCLUDE_PRESETS.length; i++) presetMap[EXCLUDE_PRESETS[i].pattern] = true;
    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      if (presetMap[line]) selected[line] = true;
      else if (LEGACY_WORKSPACE_EXCLUDES[line]) legacyWorkspace = true;
      else if (custom.indexOf(line) < 0) custom.push(line);
    }
    if (legacyWorkspace) selected['.obsidian/workspace*.json'] = true;
    return { selected: selected, custom: custom };
  }

  /** 由预设开关 + 自定义规则生成规范 excludes 行列表。 */
  function composeExcludes(selected, custom) {
    var out = [];
    for (var i = 0; i < EXCLUDE_PRESETS.length; i++) {
      var p = EXCLUDE_PRESETS[i].pattern;
      if (selected && selected[p]) out.push(p);
    }
    var list = Array.isArray(custom) ? custom : [];
    for (var j = 0; j < list.length; j++) {
      var line = String(list[j] == null ? '' : list[j]).trim();
      if (line && out.indexOf(line) < 0) out.push(line);
    }
    return out.join('\n');
  }

  /** 官方远端：默认放行的官方域（更新 / 插件市场不能误伤），其余 *.obsidian.md 拦截。 */
  var OFFICIAL_ALLOWLIST = [
    'releases.obsidian.md',
    'community.obsidian.md',
    'help.obsidian.md',
    'forum.obsidian.md',
    'obsidian.md'
  ];
  var OFFICIAL_BLOCK_SUFFIX = '.obsidian.md';

  var DEFAULT_SETTINGS = {
    mcp: {
      enabled: true,
      port: 27125,
      bindAddresses: ['127.0.0.1'], // 具体 IPv4 监听地址列表（EGM 0.7.0：127.0.0.1 只是普通可选项，默认选中；至少保留一个）
      toolRead: true,
      toolWrite: true,
      toolDelete: true,
      autoSaveActive: false      // 写活动中的未保存笔记前，先触发保存
    },
    webdav: {
      url: '',
      username: '',
      password: '',
      remoteDir: '',
      enabledAuto: false,
      intervalSec: 300,
      excludes: DEFAULT_EXCLUDES,
      note: ''
    },
    official: {
      hideEntries: true,
      blockDomains: true,
      disableCoreSync: true
    },
    logging: {
      enabled: true,
      level: 'info'
    },
    cryptoKeyB64: '',            // 32 字节随机 AES-GCM 密钥，仅原生持久化，不落 vault
    pendingFirstBackup: false,   // 引导页暂存：建库打开后自动跑首次备份
    version: VERSION
  };

  var LOG_LEVELS = { trace: 1, debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };
  var LOG_LEVEL_NAMES = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

  /* ---------------------------------------------------------------------------
   * 1. 通用工具
   * ------------------------------------------------------------------------ */

  function safeJsonParse(text, fallback) {
    if (text == null) return fallback;
    if (typeof text === 'object') return text;
    try { return JSON.parse(text); } catch (e) { return fallback; }
  }

  function safeJsonStringify(value) {
    try { return JSON.stringify(value); }
    catch (e) { return JSON.stringify({ ok: false, error: 'SERIALIZE_ERROR' }); }
  }

  function normPath(p) {
    var s = String(p == null ? '' : p);
    s = s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
    if (s === '/') return '';
    return s;
  }

  function dirOf(p) {
    var s = normPath(p);
    var i = s.lastIndexOf('/');
    return i < 0 ? '' : s.slice(0, i);
  }

  function baseOf(p) {
    var s = normPath(p);
    var i = s.lastIndexOf('/');
    return i < 0 ? s : s.slice(i + 1);
  }

  function joinPath(a, b) {
    var x = normPath(a), y = normPath(b);
    return x ? (y ? x + '/' + y : x) : y;
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

  /** 具体 IPv4 字面量校验：允许 127.0.0.1 回环；拒绝 0 段、链路本地、组播、广播。 */
  function isValidBindIpv4(ip) {
    var m = IPV4_RE.exec(String(ip || '').trim());
    if (!m) return false;
    var parts = [+m[1], +m[2], +m[3], +m[4]];
    for (var i = 0; i < 4; i++) if (parts[i] > 255) return false;
    if (parts[0] === 0) return false;
    if (parts[0] === 169 && parts[1] === 254) return false;
    if (parts[0] >= 224 && parts[0] <= 239) return false;
    if (parts[0] === 255 && parts[1] === 255 && parts[2] === 255 && parts[3] === 255) return false;
    return true;
  }

  /** 旧版本 all 迁移兜底：从原生桥同步枚举当前可用非回环 IPv4；失败返回空列表。 */
  function legacyCandidateIps() {
    var out = [];
    try {
      if (window.EGObsidianNative && typeof window.EGObsidianNative.getNetworkCandidates === 'function') {
        var parsed = safeJsonParse(window.EGObsidianNative.getNetworkCandidates(), null);
        var items = parsed && Array.isArray(parsed.items) ? parsed.items : [];
        for (var i = 0; i < items.length; i++) {
          var ip = items[i] && items[i].ip ? String(items[i].ip).trim() : '';
          if (ip && ip !== '127.0.0.1' && isValidBindIpv4(ip) && out.indexOf(ip) < 0) out.push(ip);
        }
      }
    } catch (e) {}
    return out;
  }

  /** 旧版本配置归一化：networkMode/selectedIps（及更早 bindLan/whitelistCsv）迁移为 bindAddresses。 */
  function normalizeSettings(s) {
    if (!s || typeof s !== 'object') s = {};
    if (!s.mcp || typeof s.mcp !== 'object') s.mcp = {};
    var m = s.mcp;
    if (!Array.isArray(m.bindAddresses)) {
      var bind = ['127.0.0.1'];
      var mode = typeof m.networkMode === 'string' ? m.networkMode : '';
      var selectedRaw = Array.isArray(m.selectedIps) ? m.selectedIps :
        (String(m.whitelistCsv || '').split(',').map(function (x) { return x.trim(); }));
      if (!mode && m.bindLan === true) mode = selectedRaw.filter(isValidBindIpv4).length ? 'selected' : 'all';
      if (mode === 'selected') {
        for (var i = 0; i < selectedRaw.length; i++) {
          var sip = String(selectedRaw[i] == null ? '' : selectedRaw[i]).trim();
          if (sip && isValidBindIpv4(sip) && bind.indexOf(sip) < 0) bind.push(sip);
        }
      } else if (mode === 'all') {
        var cand = legacyCandidateIps();
        for (var j = 0; j < cand.length; j++) if (bind.indexOf(cand[j]) < 0) bind.push(cand[j]);
      }
      m.bindAddresses = bind;
    }
    var clean = [];
    if (Array.isArray(m.bindAddresses)) {
      for (var k = 0; k < m.bindAddresses.length; k++) {
        var ip = typeof m.bindAddresses[k] === 'string' ? m.bindAddresses[k].trim() : '';
        if (ip && isValidBindIpv4(ip) && clean.indexOf(ip) < 0) clean.push(ip);
      }
    }
    // EGM 0.7.0：127.0.0.1 只是列表里的普通可选项，可取消；但至少保留一个具体 IPv4，空列表回退 127.0.0.1。
    if (!clean.length) clean.push('127.0.0.1');
    m.bindAddresses = clean;
    delete m.networkMode;
    delete m.selectedIps;
    delete m.bindLan;
    delete m.whitelistCsv;
    delete s.keepalive; // 0.2.4 起旧版保活配置已废弃，忽略/清理
    if (!s.official || typeof s.official !== 'object' || Array.isArray(s.official)) s.official = {};
    if (typeof s.official.hideEntries !== 'boolean') s.official.hideEntries = true;
    if (typeof s.official.blockDomains !== 'boolean') s.official.blockDomains = true;
    if (typeof s.official.disableCoreSync !== 'boolean') s.official.disableCoreSync = true;
    if (!s.logging || typeof s.logging !== 'object') s.logging = { enabled: true, level: 'info' };
    if (LOG_LEVELS[s.logging.level] == null) s.logging.level = 'info';
    return s;
  }

  function timestampSlug(d) {
    d = d || new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function nowIso() { return new Date().toISOString(); }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    var units = ['KB', 'MB', 'GB'];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(1) + ' ' + units[i];
  }

  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /** UTF-8 文本 -> Uint8Array */
  function utf8Encode(text) {
    return new TextEncoder().encode(String(text == null ? '' : text));
  }

  /** Uint8Array -> UTF-8 文本 */
  function utf8Decode(buf) {
    return new TextDecoder().decode(buf);
  }

  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    var bin = atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** UTF-8 安全的 Base64（账号密码含非 Latin1 字符时不炸）。 */
  function b64Utf8(text) {
    var bytes = utf8Encode(text);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function randomHex(n) {
    var arr = new Uint8Array(n);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr);
    else for (var i = 0; i < n; i++) arr[i] = Math.floor(Math.random() * 256);
    var s = '';
    for (var j = 0; j < arr.length; j++) s += arr[j].toString(16).padStart(2, '0');
    return s;
  }

  /** SHA-256（WebCrypto 优先；不可用时退化为 FNV 占位，仅用于去重比较，不作为安全哈希）。 */
  function sha256Hex(arrayBuffer) {
    var bytes = new Uint8Array(arrayBuffer);
    if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest) {
      return window.crypto.subtle.digest('SHA-256', bytes).then(function (digest) {
        var out = '', b = new Uint8Array(digest);
        for (var i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
        return out;
      });
    }
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var k = 0; k < bytes.length; k++) {
      h1 ^= bytes[k]; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = (Math.imul(h2 ^ bytes[k], 0x85ebca6b) + k) >>> 0;
    }
    return Promise.resolve('fnv-' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + '-' + bytes.length);
  }

  /** DOM 构造助手（不依赖 Obsidian 插件 API，纯 DOM）。 */
  function el(tag, cls, text, attrs) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, String(attrs[k]));
      }
    }
    return node;
  }

  function empty(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /* Lucide 风格内嵌 SVG 图标（无外部依赖；二级入口 chevron-right）。 */
  function egIcon(name, size) {
    var ns = 'http://www.w3.org/2000/svg';
    var sz = size || 18;
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'eg-icon svg-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(sz));
    svg.setAttribute('height', String(sz));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M9 18l6-6-6-6');
    svg.appendChild(path);
    return svg;
  }

  /* ---------------------------------------------------------------------------
   * 2. 原生桥适配
   * ------------------------------------------------------------------------ */

  var bridge = {
    _stateCache: null,
    available: function () {
      return !!(window.EGObsidianNative && typeof window.EGObsidianNative.getBridgeState === 'function');
    },
    call: function (method) {
      var iface = window.EGObsidianNative;
      if (!iface || typeof iface[method] !== 'function') return null;
      var args = Array.prototype.slice.call(arguments, 1);
      try { return iface[method].apply(iface, args); }
      catch (e) { return null; }
    },
    getState: function () {
      if (this._stateCache) return this._stateCache;
      var raw = this.call('getBridgeState');
      var parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object') parsed = { ok: false, settings: {} };
      // 深合并默认值，保证原生旧版本下发字段缺失时 UI 不崩；再归一化旧 schema。
      var settings = normalizeSettings(deepMerge(clone(DEFAULT_SETTINGS), parsed.settings || {}));
      var runtime = parsed.runtime || {};
      this._stateCache = { settings: settings, runtime: runtime, ok: parsed.ok !== false };
      return this._stateCache;
    },
    saveSettings: function (patch) {
      var merged = deepMerge(clone(this.getState().settings), patch || {});
      var resp = safeJsonParse(this.call('saveSettings', safeJsonStringify(merged)), { ok: false, error: 'native bridge unavailable' });
      this._stateCache = null; // 失效缓存，下次重新拉取
      if (resp && resp.ok) {
        if (resp.settings) this._stateCache = { settings: normalizeSettings(deepMerge(clone(DEFAULT_SETTINGS), resp.settings)), runtime: this.getState().runtime, ok: true };
      }
      return resp || { ok: false, error: 'saveSettings returned empty' };
    },
    postResult: function (id, json) { this.call('postResult', String(id), String(json)); },
    log: function (level, msg) { this.call('log', level, msg); },
    copyText: function (text) { return this.call('copyText', String(text)); },
    copyAiConfig: function () { return safeJsonParse(this.call('copyAiConfig'), { ok: false, error: '原生桥不可用' }); },
    copyAuthorization: function () { return safeJsonParse(this.call('copyAuthorization'), { ok: false, error: '原生桥不可用' }); },
    'resetToken': function () { return safeJsonParse(this.call('resetToken'), { ok: false, error: '原生桥不可用' }); },

    /**
     * EGLC 日志查询。req 可为对象或数字（兼容旧调用）；解析失败返回 null。
     * 原生返回 {ok, items, nextCursor, hasMore, count, stats}。
     */
    queryLogs: function (req) {
      var body = typeof req === 'number' ? { limit: req } : (req && typeof req === 'object' ? req : { limit: 50 });
      return safeJsonParse(this.call('queryLogs', safeJsonStringify(body)), null);
    },

    /** EGLC 日志导出 JSONL；返回 {ok, path, count} 或 {ok:false, error}。 */
    exportLogs: function (req) {
      var body = req && typeof req === 'object' ? req : {};
      var parsed = safeJsonParse(this.call('exportLogs', safeJsonStringify(body)), null);
      if (parsed && typeof parsed === 'object') return parsed;
      return { ok: false, error: '日志导出失败：原生桥不可用或返回格式异常' };
    },

    /** 候选网卡列表；优先取 runtime.availableIps（同结构），缺失时回退原生枚举接口。 */
    getNetworkCandidates: function () {
      var rt = runtime();
      if (rt && Array.isArray(rt.availableIps) && rt.availableIps.length) {
        return { ok: true, port: rt.effectivePort || rt.port || 0, items: rt.availableIps };
      }
      var parsed = safeJsonParse(this.call('getNetworkCandidates'), null);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) return parsed;
      return { ok: false, port: rt && (rt.effectivePort || rt.port) || 0, items: [] };
    }
  };

  function clone(v) { return safeJsonParse(safeJsonStringify(v), v); }

  function deepMerge(base, over) {
    if (Array.isArray(base) || typeof base !== 'object' || base === null) return over == null ? base : clone(over);
    var out = {};
    var k;
    for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = clone(base[k]);
    for (k in over) {
      if (!Object.prototype.hasOwnProperty.call(over, k)) continue;
      var ov = over[k];
      if (ov && typeof ov === 'object' && !Array.isArray(ov) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMerge(out[k], ov);
      } else {
        out[k] = clone(ov);
      }
    }
    return out;
  }

  function settings() { return bridge.getState().settings; }
  function runtime() { return bridge.getState().runtime; }

  /* ---------------------------------------------------------------------------
   * 3. 日志（环形缓冲 + 脱敏 + 原生转发）
   * ------------------------------------------------------------------------ */

  var logBuffer = [];
  var LOG_MAX = 300;

  function redact(msg) {
    var s = String(msg == null ? '' : msg);
    // 脱敏：Token / 密码 / Authorization 头，避免全量进入日志。
    s = s.replace(/(eyJ[A-Za-z0-9_-]{8,})/g, '$1***');
    s = s.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
    s = s.replace(/(password["':=\s]+)[^,"\s}]+/gi, '$1***');
    s = s.replace(/(token["':=\s]+)[A-Za-z0-9._-]+/gi, '$1***');
    return s;
  }

  function EgLog(level, msg, data) {
    var cfg = settings().logging || { enabled: true, level: 'info' };
    if (!cfg.enabled) return;
    if ((LOG_LEVELS[level] || 20) < (LOG_LEVELS[cfg.level] || 20)) return;
    var entry = { ts: nowIso(), level: level, msg: redact(msg), data: data ? redact(safeJsonStringify(data)) : '' };
    logBuffer.push(entry);
    if (logBuffer.length > LOG_MAX) logBuffer.shift();
    try { bridge.log(level, entry.msg); } catch (e) { /* ignore */ }
    try {
      var fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      fn('[eg-obsidian]', entry.msg, data || '');
    } catch (e) { /* ignore */ }
  }

  /* ---------------------------------------------------------------------------
   * 4. 应用就绪 / 生命周期守卫
   * ------------------------------------------------------------------------ */

  function app() { return window.app || null; }

  function appReady() {
    var a = app();
    return !!(a && a.vault && a.fileManager && a.metadataCache);
  }

  function waitForApp(timeoutMs) {
    return new Promise(function (resolve) {
      if (appReady()) return resolve(true);
      var deadline = Date.now() + (timeoutMs || 60000);
      var timer = setInterval(function () {
        if (appReady()) { clearInterval(timer); resolve(true); }
        else if (Date.now() > deadline) { clearInterval(timer); resolve(false); }
      }, 200);
    });
  }

  /** 锁屏 / 退后台快速失败：写操作不排队重试，避免挂起后产生重复写。 */
  function lifecycleGuard() {
    var rt = runtime();
    if (rt.locked === true) return 'LOCKED: 设备已锁屏，写操作已快速失败';
    if (document.visibilityState === 'hidden') return 'BACKGROUND: Obsidian 退至后台，写操作已快速失败';
    if (!navigator.onLine) return 'OFFLINE: 设备离线';
    return null;
  }

  /* ---------------------------------------------------------------------------
   * 5. 路径安全
   * ------------------------------------------------------------------------ */

  var WRITE_FORBIDDEN_PREFIXES = ['.obsidian/', '.git/', '.trash/'];
  var READ_BLOCKED_PREFIXES = ['.obsidian/plugins/eg-obsidian/'];

  /** 归一化并校验 vault 相对路径；非法路径抛错。 */
  function normalizeRelPath(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) throw new Error('EMPTY_PATH: 路径不能为空');
    s = s.replace(/\\/g, '/');
    if (/^[A-Za-z]+:\/\//.test(s) || s.charAt(0) === '/') throw new Error('PATH_OUTSIDE: 拒绝绝对路径: ' + raw);
    var parts = s.split('/');
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (seg === '..') throw new Error('PATH_TRAVERSAL: 拒绝包含 .. 的路径: ' + raw);
      if (seg === '.' || seg === '') continue;
    }
    return normPath(s);
  }

  function checkRead(path) {
    var p = normalizeRelPath(path);
    for (var i = 0; i < READ_BLOCKED_PREFIXES.length; i++) {
      if (p.indexOf(READ_BLOCKED_PREFIXES[i]) === 0) throw new Error('PATH_BLOCKED: 禁止读取: ' + p);
    }
    return p;
  }

  function checkWrite(path, opts) {
    var p = normalizeRelPath(path);
    opts = opts || {};
    // 内部回收站 / 恢复目录属于本模块允许写入的范围。
    var internal = p.indexOf(TRASH_ROOT + '/') === 0;
    if (!internal) {
      for (var i = 0; i < WRITE_FORBIDDEN_PREFIXES.length; i++) {
        if (p.indexOf(WRITE_FORBIDDEN_PREFIXES[i]) === 0) {
          throw new Error('PATH_FORBIDDEN: 禁止写入受保护目录: ' + p);
        }
      }
    }
    if (/^\.obsidian\/plugins\/eg-/.test(p)) throw new Error('PATH_FORBIDDEN: 禁止写入 EG 插件目录: ' + p);
    return p;
  }

  function getFile(path) {
    var a = app();
    return a.vault.getAbstractFileByPath(path);
  }

  /* ---------------------------------------------------------------------------
   * 6. 并发保护 + 活动未保存文件保护
   * ------------------------------------------------------------------------ */

  var writeQueue = Promise.resolve();

  function enqueueWrite(handler) {
    var run = function () { return Promise.resolve().then(handler); };
    writeQueue = writeQueue.then(run, run);
    return writeQueue;
  }

  /** 检测目标文件是否为当前活动编辑器且存在未保存改动。 */
  function isActiveDirty(file) {
    var a = app();
    if (!file) return Promise.resolve(false);
    var activeFile = a.workspace.getActiveFile ? a.workspace.getActiveFile() : null;
    if (!activeFile || activeFile.path !== file.path) return Promise.resolve(false);
    var editor = a.workspace.activeEditor && a.workspace.activeEditor.editor;
    if (!editor || typeof editor.getValue !== 'function') return Promise.resolve(false);
    var editorValue = editor.getValue();
    return a.vault.cachedRead(file).then(function (cached) {
      return editorValue !== cached;
    }).catch(function () { return true; });
  }

  /** 活动文件保护：dirty 时默认拒绝；允许配置为先保存再写。 */
  function guardActiveDirty(file, opts) {
    var cfg = settings().mcp;
    return isActiveDirty(file).then(function (dirty) {
      if (!dirty) return true;
      if (cfg.autoSaveActive) {
        try { a_workspaceSave(); } catch (e) { /* ignore */ }
        return new Promise(function (r) { setTimeout(r, 300); }).then(function () { return true; });
      }
      var err = new Error('FILE_OPEN_IN_EDITOR: 当前文件在编辑器中有未保存改动，已拒绝写入。请先在 Obsidian 中保存或关闭。');
      err.code = 'FILE_OPEN_IN_EDITOR';
      throw err;
    });
  }

  function a_workspaceSave() {
    var a = app();
    if (a.commands && typeof a.commands.executeCommandById === 'function') {
      a.commands.executeCommandById('editor:save-file');
    }
  }

  /** 乐观锁：ifMatch 传入当前内容 sha256；不一致返回 409。 */
  function assertIfMatch(file, ifMatch) {
    if (!ifMatch) return Promise.resolve();
    return app().vault.cachedRead(file).then(function (cur) {
      return sha256Hex(utf8Encode(cur));
    }).then(function (curHash) {
      if (curHash !== ifMatch) {
        var err = new Error('CONFLICT: 内容已变化，ifMatch 不匹配（409）。');
        err.code = 'CONFLICT';
        err.currentHash = curHash;
        throw err;
      }
    });
  }

  /* ---------------------------------------------------------------------------
   * 7. 备份引擎所需：WebCrypto 客户端加密
   *    密钥只来自原生桥 cryptoKeyB64；快照清单与对象内容上传前全部加密，
   *    密文落在 WebDAV，明文与密钥都不写入 vault。
   * ------------------------------------------------------------------------ */

  var crypto = {
    _keyPromise: null,
    ensureKey: function () {
      if (this._keyPromise) return this._keyPromise;
      var self = this;
      this._keyPromise = Promise.resolve().then(function () {
        var k = settings().cryptoKeyB64;
        if (!k) {
          var rawKey = new Uint8Array(32);
          if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(rawKey);
          else for (var bi = 0; bi < 32; bi++) rawKey[bi] = Math.floor(Math.random() * 256);
          var freshB64 = bytesToB64(rawKey);
          var resp = bridge.saveSettings({ cryptoKeyB64: freshB64 });
          k = (resp && resp.ok && resp.settings && resp.settings.cryptoKeyB64) || freshB64;
        }
        var raw = b64ToBytes(k);
        if (window.crypto && window.crypto.subtle && window.crypto.subtle.importKey) {
          return window.crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']).then(function (key) {
            return { webcrypto: true, key: key, raw: raw };
          });
        }
        return { webcrypto: false, key: null, raw: raw };
      });
      return this._keyPromise;
    },
    encrypt: function (plaintextBuf) {
      return this.ensureKey().then(function (k) {
        if (!k.webcrypto) {
          // 无 subtle 环境：退化为 base64 包装（非加密），记录警告；正常 WebView 不会走到这里。
          EgLog('warn', 'crypto.subtle 不可用，备份内容仅做编码包装');
          return Promise.resolve('plain:' + bytesToB64(plaintextBuf));
        }
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        return window.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, k.key, plaintextBuf).then(function (ct) {
          var out = new Uint8Array(iv.length + ct.byteLength);
          out.set(iv, 0); out.set(new Uint8Array(ct), iv.length);
          return 'gcm:' + bytesToB64(out);
        });
      });
    },
    decrypt: function (blob) {
      return this.ensureKey().then(function (k) {
        if (typeof blob !== 'string') return Promise.resolve(new Uint8Array());
        if (blob.indexOf('plain:') === 0) return Promise.resolve(b64ToBytes(blob.slice(6)));
        if (blob.indexOf('gcm:') !== 0) return Promise.resolve(b64ToBytes(blob));
        var raw = b64ToBytes(blob.slice(4));
        if (!k.webcrypto) return Promise.resolve(raw.slice(12));
        var iv = raw.slice(0, 12), ct = raw.slice(12);
        return window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, k.key, ct).then(function (pt) {
          return new Uint8Array(pt);
        });
      });
    }
  };

  /* ---------------------------------------------------------------------------
   * 8. HTTP 传输解析（requestUrl / app.requestUrl / CapacitorHttp / fetch 兜底）
   * ------------------------------------------------------------------------ */

  var http = {
    _pick: function () {
      if (typeof window.requestUrl === 'function') return { kind: 'requestUrl', fn: window.requestUrl };
      var a = app();
      if (a && typeof a.requestUrl === 'function') return { kind: 'app.requestUrl', fn: function (o) { return a.requestUrl(o); } };
      var cap = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
      if (cap && typeof cap.request === 'function') {
        return { kind: 'capacitor', fn: function (o) {
          return cap.request({ url: o.url, method: o.method || 'GET', headers: o.headers || {}, data: o.body || null }).then(function (r) {
            return { status: r.status || r.statusCode || 0, headers: r.headers || {}, text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data), arrayBuffer: r.data };
          });
        }};
      }
      return { kind: 'fetch', fn: function (o) {
        return fetch(o.url, { method: o.method || 'GET', headers: o.headers, body: o.body }).then(function (r) {
          return r.arrayBuffer().then(function (ab) {
            var h = {}; r.headers.forEach(function (v, k) { h[k] = v; });
            return { status: r.status, headers: h, text: '', arrayBuffer: ab };
          });
        });
      }};
    },
    request: function (options) {
      var transport = this._pick();
      var req = { url: options.url, method: options.method || 'GET', headers: options.headers || {}, throw: false };
      if (options.body != null) req.body = options.body;
      EgLog('debug', 'HTTP ' + req.method + ' ' + req.url + ' via ' + transport.kind);
      return Promise.resolve(transport.fn(req)).then(function (res) {
        res = res || { status: 0, headers: {}, text: '', arrayBuffer: null };
        if (typeof res.text !== 'string') res.text = res.arrayBuffer ? utf8Decode(new Uint8Array(res.arrayBuffer)) : '';
        return res;
      });
    }
  };

  /* ---------------------------------------------------------------------------
   * 9. WebDAV 客户端（302 去 Authorization / 逐级 MKCOL / PROPFIND 兼容）
   * ------------------------------------------------------------------------ */

  var PROPFIND_BODY =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:"><d:prop>' +
    '<d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/>' +
    '</d:prop></d:propfind>';

  function davJoinUrl(base, remoteDir, relPath, isDir) {
    var baseTrim = String(base || '').replace(/\/+$/, '');
    var enc = function (p) {
      return normPath(p).split('/').filter(Boolean).map(function (seg) { return encodeURIComponent(seg); }).join('/');
    };
    var parts = [enc(remoteDir), enc(relPath)].filter(Boolean);
    var url = baseTrim + (parts.length ? '/' + parts.join('/') : '');
    if (isDir && !url.endsWith('/')) url += '/';
    return url;
  }

  function parseMultistatus(xml) {
    var out = [];
    if (!xml || typeof xml !== 'string') return out;
    var respRe = /<(?:[A-Za-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;
    var m;
    var pick = function (block, tag) {
      var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?' + tag + '>', 'i');
      var mm = block.match(re);
      return mm ? mm[1].trim() : null;
    };
    while ((m = respRe.exec(xml))) {
      var block = m[1];
      var href = pick(block, 'href');
      if (!href) continue;
      var sizeRaw = pick(block, 'getcontentlength');
      out.push({
        href: href,
        etag: pick(block, 'getetag'),
        lastModified: Date.parse(pick(block, 'getlastmodified') || '') || 0,
        size: parseInt(sizeRaw, 10) || 0,
        isDir: /<(?:[A-Za-z0-9_-]+:)?collection\b/i.test(block)
      });
    }
    return out;
  }

  function DavClient() {
    var cfg = settings().webdav;
    this.url = String(cfg.url || '').trim();
    this.username = String(cfg.username || '');
    this.password = String(cfg.password || '');
    this.remoteDir = normPath(cfg.remoteDir);
    this.authHeader = 'Basic ' + b64Utf8(this.username + ':' + this.password);
    this._ensured = {};
  }

  DavClient.prototype._basePath = function () {
    var base = '';
    try { base = new URL(this.url).pathname.replace(/\/+$/, ''); } catch (e) { base = ''; }
    return (base + (this.remoteDir ? '/' + this.remoteDir : '')).replace(/\/+$/, '');
  };

  DavClient.prototype._relFromHref = function (href) {
    var p = String(href || '').trim();
    if (/^https?:\/\//i.test(p)) { try { p = new URL(p).pathname; } catch (e) { /* keep */ } }
    p = p.split('?')[0].split('#')[0].replace(/\/+$/, '');
    try { p = decodeURIComponent(p); } catch (e) { /* keep */ }
    var base = this._basePath();
    if (p === base) return '';
    if (base && p.indexOf(base + '/') !== 0) return null;
    return normPath(base ? p.slice(base.length + 1) : p);
  };

  DavClient.prototype.request = function (method, relPath, opts) {
    opts = opts || {};
    var self = this;
    var url = davJoinUrl(this.url, this.remoteDir, relPath, !!opts.isDir);
    var headers = Object.assign({ Authorization: this.authHeader }, opts.headers || {});
    var run = function (u, h, hops) {
      var req = { url: u, method: method, headers: h };
      if (opts.body != null) req.body = opts.body;
      return http.request(req).then(function (res) {
        // 301/302/303/307/308 跟随；跨域跳转去掉 Authorization（123 云盘 302 到 CDN 的坑）。
        if (res.status >= 300 && res.status < 400 && res.status !== 304 && hops < 3) {
          var loc = '';
          var hh = res.headers || {};
          for (var k in hh) if (Object.prototype.hasOwnProperty.call(hh, k) && k.toLowerCase() === 'location') loc = hh[k];
          if (!loc) return res;
          var next;
          try { next = new URL(loc, u).toString(); } catch (e) { return res; }
          var sameOrigin;
          try { sameOrigin = new URL(next).origin === new URL(self.url).origin; } catch (e) { sameOrigin = false; }
          var nextHeaders = sameOrigin ? { Authorization: self.authHeader } : {};
          return run(next, nextHeaders, hops + 1);
        }
        return res;
      });
    };
    return run(url, headers, 0);
  };

  DavClient.prototype.propfindDepth1 = function (dirRel) {
    var self = this;
    return this.request('PROPFIND', dirRel, {
      isDir: true,
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY
    }).then(function (res) {
      if (res.status !== 207) {
        var err = new Error('PROPFIND ' + (dirRel || '/') + ' 返回 HTTP ' + res.status);
        err.status = res.status; throw err;
      }
      var items = parseMultistatus(res.text);
      var out = [];
      items.forEach(function (it) {
        var rel = self._relFromHref(it.href);
        if (rel == null || rel === '') return;
        out.push({ rel: rel, isDir: it.isDir, etag: it.etag, lastModified: it.lastModified, size: it.size });
      });
      return out;
    });
  };

  DavClient.prototype.ensureRemoteDir = function (dirRel) {
    var self = this;
    dirRel = normPath(dirRel);
    if (!dirRel) return Promise.resolve();
    var parts = dirRel.split('/');
    var chain = Promise.resolve();
    var cur = '';
    parts.forEach(function (part) {
      cur = cur ? cur + '/' + part : part;
      if (self._ensured[cur]) return;
      chain = chain.then(function () {
        return self.request('MKCOL', cur, { isDir: true }).then(function (res) {
          if ([200, 201, 204, 405, 301, 403].indexOf(res.status) >= 0) { self._ensured[cur] = true; return; }
          if (res.status === 401) throw new Error('认证失败（401），请检查 WebDAV 账号密码');
          throw new Error('MKCOL ' + cur + ' 返回 HTTP ' + res.status);
        });
      });
    });
    return chain;
  };

  DavClient.prototype.davGetBinary = function (relPath) {
    return this.request('GET', relPath, {}).then(function (res) {
      if (res.status !== 200) {
        var err = new Error('GET ' + relPath + ' 返回 HTTP ' + res.status);
        err.status = res.status; throw err;
      }
      return res.arrayBuffer || utf8Encode(res.text).buffer;
    });
  };

  DavClient.prototype.davPut = function (relPath, arrayBuffer, headers) {
    var self = this;
    return this.ensureRemoteDir(dirOf(relPath)).then(function () {
      return self.request('PUT', relPath, {
        headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, headers || {}),
        body: arrayBuffer
      });
    });
  };

  DavClient.prototype.davStat = function (relPath) {
    return this.request('PROPFIND', relPath, {
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY
    }).then(function (res) {
      return res.status === 207;
    }).catch(function () { return false; });
  };

  DavClient.prototype.davDelete = function (relPath) {
    return this.request('DELETE', relPath, {}).then(function (res) {
      if ([200, 204, 404].indexOf(res.status) < 0) throw new Error('DELETE ' + relPath + ' 返回 HTTP ' + res.status);
    });
  };

  DavClient.prototype.testConnection = function () {
    var self = this;
    if (!this.url) return Promise.reject(new Error('WebDAV 地址未配置'));
    return this.propfindDepth1('').then(function () { return { ok: true, message: '连接成功' }; }, function (e) {
      // 根目录 404/409 时逐级 MKCOL 再验证一次。
      return self.ensureRemoteDir(self.remoteDir).then(function () {
        return self.propfindDepth1('').then(function () { return { ok: true, message: '连接成功（已创建远端目录）' }; });
      });
    });
  };

  /* ---------------------------------------------------------------------------
   * 10. 备份引擎：内容寻址 objects + 快照 + pre-restore 快照 + 冲突副本
   * ------------------------------------------------------------------------ */

  var engine = {
    state: {
      running: false,
      lastBackupAt: null,
      lastSnapshotId: null,
      snapshotCount: 0,
      lastError: null,
      pendingBackup: false,
      snapshots: []
    },

    vaultId: function () {
      var name = (app().vault && app().vault.getName ? app().vault.getName() : 'vault') || 'vault';
      return sha256Hex(utf8Encode('eg-obsidian::' + name)).then(function (h) { return h.slice(0, 16); });
    },

    /** 排除项命中：行尾 `/` 为目录前缀，否则精确 / 前缀匹配。 */
    isExcluded: function (path, excludeLines) {
      var p = normPath(path);
      for (var i = 0; i < excludeLines.length; i++) {
        var line = normPath(excludeLines[i]);
        if (!line) continue;
        if (line.charAt(line.length - 1) === '/') {
          if (p.indexOf(line) === 0) return true;
        } else if (line.indexOf('*') >= 0) {
          var re = new RegExp('^' + line.split('*').map(escapeRegExp).join('.*') + '$');
          if (re.test(p)) return true;
        } else if (p === line || p.indexOf(line + '/') === 0) return true;
      }
      return false;
    },

    collectLocalFiles: function () {
      var self = this;
      var excludes = String(settings().webdav.excludes || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      var a = app();
      var files = [];
      var seen = {};
      var push = function (f) {
        if (f && f.path && typeof f.children === 'undefined' && !seen[f.path]) {
          seen[f.path] = true;
          if (!self.isExcluded(f.path, excludes)) files.push(f);
        }
      };
      (a.vault.getAllLoadedFiles ? a.vault.getAllLoadedFiles() : []).forEach(push);
      if (!files.length) (a.vault.getFiles ? a.vault.getFiles() : []).forEach(push);
      return files;
    },

    readBuffer: function (file) {
      var a = app();
      return a.vault.readBinary ? a.vault.readBinary(file).then(function (b) { return new Uint8Array(b); })
        : a.vault.cachedRead(file).then(function (t) { return utf8Encode(t); });
    },

    remoteObjectPath: function (hash) {
      return joinPath('eg-obsidian', joinPath(this._vaultIdSafe, joinPath('objects', hash.slice(0, OBJECT_BUCKET_LEN), hash)));
    },

    _vaultIdSafe: '',

    /** 全量备份：枚举 -> 哈希 -> 上传缺失 objects -> 写加密快照 -> 更新 latest/index。 */
    backup: function (opts) {
      opts = opts || {};
      var self = this;
      if (this.state.running) return Promise.reject(new Error('BACKUP_BUSY: 已有备份任务进行中'));
      if (!appReady()) return Promise.reject(new Error('APP_NOT_READY: vault 尚未打开'));
      var dav = new DavClient();
      if (!dav.url) return Promise.reject(new Error('WEBDAV_NOT_CONFIGURED: 未配置 WebDAV'));

      this.state.running = true;
      this.state.pendingBackup = true;
      var snapshotId = 'snap-' + timestampSlug(new Date()) + '-' + randomHex(3);
      var entries = {};
      var uploaded = 0, skipped = 0, errors = [];

      return this.vaultId().then(function (vid) {
        self._vaultIdSafe = vid;
        var files = self.collectLocalFiles();
        var chain = Promise.resolve();
        files.forEach(function (file) {
          chain = chain.then(function () {
            return self.readBuffer(file).then(function (buf) {
              return sha256Hex(buf).then(function (hash) {
                entries[file.path] = { hash: hash, size: buf.length, mtime: (file.stat && file.stat.mtime) || 0 };
                var objPath = self.remoteObjectPath(hash);
                return dav.davStat(objPath).then(function (exists) {
                  if (exists) { skipped++; return; }
                  return crypto.encrypt(buf).then(function (blob) {
                    return dav.davPut(objPath, utf8Encode(blob)).then(function () { uploaded++; });
                  });
                }).catch(function (e) { errors.push(file.path + ': ' + e.message); });
              });
            }).catch(function (e) { errors.push(file.path + ': ' + e.message); });
          });
        });
        return chain;
      }).then(function () {
        var snapshot = {
          version: 1,
          id: snapshotId,
          ts: nowIso(),
          trigger: opts.trigger || 'manual',
          device: runtime().device || 'android',
          appVersion: VERSION,
          note: opts.note || settings().webdav.note || '',
          entries: entries
        };
        return crypto.encrypt(utf8Encode(JSON.stringify(snapshot))).then(function (blob) {
          var snapPath = joinPath('eg-obsidian', joinPath(self._vaultIdSafe, joinPath('snapshots', snapshotId + '.json.enc')));
          return dav.davPut(snapPath, utf8Encode(blob)).then(function () {
            var latest = { snapshotId: snapshotId, ts: nowIso(), entryCount: Object.keys(entries).length };
            return crypto.encrypt(utf8Encode(JSON.stringify(latest))).then(function (latestBlob) {
              return dav.davPut(joinPath('eg-obsidian', joinPath(self._vaultIdSafe, 'latest.json.enc')), utf8Encode(latestBlob));
            });
          }).then(function () {
            self.state.lastBackupAt = nowIso();
            self.state.lastSnapshotId = snapshotId;
            self.state.snapshotCount = Object.keys(entries).length;
            self.state.lastError = errors.length ? errors.join('; ') : null;
            self.state.pendingBackup = false;
            EgLog('info', '备份完成: 上传 ' + uploaded + '，跳过 ' + skipped + '，错误 ' + errors.length);
            return { ok: true, snapshotId: snapshotId, uploaded: uploaded, skipped: skipped, errors: errors };
          });
        });
      }).catch(function (e) {
        self.state.pendingBackup = false;
        self.state.lastError = e.message;
        EgLog('error', '备份失败: ' + e.message);
        throw e;
      }).then(function (r) { self.state.running = false; return r; }, function (e) { self.state.running = false; throw e; });
    },

    listSnapshots: function () {
      var self = this;
      var dav = new DavClient();
      return this.vaultId().then(function (vid) {
        self._vaultIdSafe = vid;
        var dir = joinPath('eg-obsidian', joinPath(vid, 'snapshots'));
        return dav.propfindDepth1(dir).catch(function () { return []; }).then(function (items) {
          var list = [];
          var chain = Promise.resolve();
          items.filter(function (i) { return !i.isDir; }).forEach(function (it) {
            var name = baseOf(it.rel);
            chain = chain.then(function () {
              var objPath = joinPath('eg-obsidian', joinPath(vid, joinPath('snapshots', name)));
              return dav.davGetBinary(objPath).then(function (ab) {
                return crypto.decrypt(new Uint8Array(ab)).then(function (pt) {
                  var snap = safeJsonParse(utf8Decode(pt), null);
                  if (snap) {
                    var ent = snap.entries || {};
                    var size = 0;
                    Object.keys(ent).forEach(function (k) { size += (ent[k] && ent[k].size) || 0; });
                    list.push({ id: snap.id, ts: snap.ts, note: snap.note || '', entryCount: Object.keys(ent).length, size: size });
                  }
                });
              }).catch(function () { /* 单个快照解析失败跳过 */ });
            });
          });
          return chain.then(function () {
            list.sort(function (a, b) { return a.ts < b.ts ? 1 : -1; });
            self.state.snapshots = list;
            return { ok: true, snapshots: list };
          });
        });
      });
    },

    /** 恢复：先自动做 pre-restore 快照，再按快照写回；本地新改动生成 conflict 副本；快照中已删文件进回收站。 */
    restore: function (snapshotId, opts) {
      opts = opts || {};
      var self = this;
      if (this.state.running) return Promise.reject(new Error('RESTORE_BUSY: 已有备份/恢复任务进行中'));
      var dav = new DavClient();
      var preRestore = null;
      var restored = 0, conflicts = 0, trashed = 0, errors = [];
      this.state.running = true;

      return this.backup({ trigger: 'pre-restore', note: 'pre-restore 快照：' + snapshotId }).then(function (pre) {
        preRestore = pre.snapshotId;
        return self.vaultId();
      }).then(function (vid) {
        self._vaultIdSafe = vid;
        var snapPath = joinPath('eg-obsidian', joinPath(vid, joinPath('snapshots', snapshotId + '.json.enc')));
        return dav.davGetBinary(snapPath);
      }).then(function (ab) {
        return crypto.decrypt(new Uint8Array(ab));
      }).then(function (pt) {
        var snap = safeJsonParse(utf8Decode(pt), null);
        if (!snap) throw new Error('快照解析失败: ' + snapshotId);
        var targetEntries = snap.entries || {};
        var localFiles = {};
        self.collectLocalFiles().forEach(function (f) { localFiles[f.path] = f; });

        // 快照中已不存在的本地文件 -> 回收站（不物理删除）。
        var chain = Promise.resolve();
        Object.keys(localFiles).forEach(function (p) {
          if (!targetEntries[p]) {
            var trashDest = joinPath(TRASH_ROOT, 'restore-' + timestampSlug(new Date()), p);
            chain = chain.then(function () {
              return enqueueWrite(function () {
                return app().vault.rename(localFiles[p], trashDest).then(function () { trashed++; })
                  .catch(function (e) { errors.push(p + ' 回收站: ' + e.message); });
              });
            });
          }
        });
        Object.keys(targetEntries).forEach(function (p) {
          var entry = targetEntries[p];
          chain = chain.then(function () {
            var objPath = joinPath('eg-obsidian', joinPath(self._vaultIdSafe, joinPath('objects', entry.hash.slice(0, OBJECT_BUCKET_LEN), entry.hash)));
            return dav.davGetBinary(objPath).then(function (ab2) {
              return crypto.decrypt(new Uint8Array(ab2)).then(function (plain) {
                var existing = getFile(p);
                var text = utf8Decode(plain);
                var writeBack = function () {
                  if (existing) return app().vault.modify(existing, text);
                  return ensureDir(dirOf(p)).then(function () { return app().vault.create(p, text); });
                };
                if (existing) {
                  // 本地版本与快照不一致：把本地当前内容另存为 conflict 副本，再写回快照版本。
                  return app().vault.cachedRead(existing).then(function (cur) {
                    return sha256Hex(utf8Encode(cur)).then(function (curHash) {
                      if (curHash !== entry.hash) {
                        var conflict = conflictPathFor(p, 'local');
                        return app().vault.create(conflict, cur).then(function () { conflicts++; });
                      }
                    });
                  }).then(writeBack);
                }
                return writeBack();
              });
            }).then(function () { restored++; })
              .catch(function (e) { errors.push(p + ': ' + e.message); });
          });
        });
        return chain;
      }).then(function () {
        self.state.running = false;
        EgLog('info', '恢复完成: 写回 ' + restored + '，冲突副本 ' + conflicts + '，回收 ' + trashed);
        return { ok: true, preRestore: preRestore, restored: restored, conflicts: conflicts, trashed: trashed, errors: errors };
      }, function (e) {
        self.state.running = false;
        throw e;
      });

      function ensureDir(dir) {
        if (!dir) return Promise.resolve();
        return app().vault.adapter.exists(dir).then(function (ex) {
          if (!ex) return app().vault.adapter.mkdir(dir).catch(function () {});
        });
      }
    },

    status: function () {
      return {
        ok: true,
        running: this.state.running,
        lastBackupAt: this.state.lastBackupAt,
        lastSnapshotId: this.state.lastSnapshotId,
        snapshotCount: this.state.snapshotCount,
        lastError: this.state.lastError,
        pendingBackup: this.state.pendingBackup,
        snapshots: this.state.snapshots.slice(0, 20)
      };
    }
  };

  function conflictPathFor(relPath, tag) {
    var dir = dirOf(relPath), base = baseOf(relPath);
    var dot = base.lastIndexOf('.');
    var stem = dot > 0 ? base.slice(0, dot) : base;
    var ext = dot > 0 ? base.slice(dot) : '';
    var name = stem + '.conflict-' + tag + '-' + timestampSlug(new Date()) + ext;
    return dir ? dir + '/' + name : name;
  }

  /* ---------------------------------------------------------------------------
   * 11. Vault 工具实现（MCP 桥调用面）
   * ------------------------------------------------------------------------ */

  var Tools = {

    /* ---- 读 ---- */

    vault_info: function () {
      var a = app();
      var active = a.workspace.getActiveFile ? a.workspace.getActiveFile() : null;
      var files = a.vault.getFiles ? a.vault.getFiles() : [];
      return Promise.resolve({
        ok: true,
        result: {
          name: a.vault.getName ? a.vault.getName() : '',
          fileCount: files.length,
          activeFile: active ? active.path : null,
          appVersion: VERSION,
          obsidianVersion: (a.version || '')
        }
      });
    },

    vault_list: function (args) {
      var folder = args.folder ? checkRead(args.folder) : '';
      var a = app();
      return a.vault.adapter.list(folder).then(function (res) {
        return {
          folder: folder,
          folders: (res.folders || []).map(normPath),
          files: (res.files || []).map(normPath)
        };
      }).then(function (out) {
        if (args.recursive) {
          var walk = function (dir, acc) {
            return a.vault.adapter.list(dir).then(function (r) {
              var chain = Promise.resolve();
              (r.folders || []).forEach(function (d) {
                var rel = normPath(d);
                acc.folders.push(rel);
                chain = chain.then(function () { return walk(rel, acc); });
              });
              (r.files || []).forEach(function (f) { acc.files.push(normPath(f)); });
              return chain.then(function () { return acc; });
            });
          };
          return walk(folder, out);
        }
        return out;
      }).then(function (result) { return { ok: true, result: result }; });
    },

    vault_read: function (args) {
      var p = checkRead(args.path);
      var file = getFile(p);
      if (!file) return Promise.reject(new Error('FILE_NOT_FOUND: ' + p));
      return app().vault.cachedRead(file).then(function (content) {
        if (args.heading) content = sliceHeading(content, args.heading);
        else if (args.startLine || args.endLine) {
          var lines = content.split(/\r?\n/);
          var s = Math.max(1, parseInt(args.startLine, 10) || 1);
          var e = Math.min(lines.length, parseInt(args.endLine, 10) || lines.length);
          content = lines.slice(s - 1, e).join('\n');
        }
        return { ok: true, result: { path: p, content: content } };
      });
    },

    vault_search: function (args) {
      var query = String(args.query || '').trim();
      if (!query) return Promise.reject(new Error('query 不能为空'));
      var terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      var folder = args.folder ? normPath(args.folder) : '';
      var tag = args.tag ? String(args.tag).trim().toLowerCase() : '';
      if (tag && tag.charAt(0) !== '#') tag = '#' + tag;
      var limit = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 50);
      var a = app();
      var files = a.vault.getMarkdownFiles ? a.vault.getMarkdownFiles() : a.vault.getFiles();
      var results = [];
      var chain = Promise.resolve();
      files.forEach(function (f) {
        if (folder && f.path !== folder && f.path.indexOf(folder + '/') !== 0) return;
        if (tag) {
          var cache = a.metadataCache.getFileCache(f);
          var inline = (cache && cache.tags ? cache.tags : []).map(function (t) { return String(t.tag || '').toLowerCase(); });
          var fmRaw = cache && cache.frontmatter ? cache.frontmatter.tags : null;
          if (typeof fmRaw === 'string') fmRaw = fmRaw.split(/[,\s]+/);
          var fmTags = Array.isArray(fmRaw) ? fmRaw.map(function (t) { return '#' + String(t).replace(/^#/, '').toLowerCase(); }) : [];
          if (inline.indexOf(tag) < 0 && fmTags.indexOf(tag) < 0) return;
        }
        chain = chain.then(function () {
          return a.vault.cachedRead(f).then(function (content) {
            var lc = content.toLowerCase();
            var title = String(f.basename || baseOf(f.path)).toLowerCase();
            var score = 0, first = -1, allHit = true;
            terms.forEach(function (t) {
              var inTitle = title.indexOf(t) >= 0;
              var idx = lc.indexOf(t);
              if (idx < 0 && !inTitle) { allHit = false; return; }
              score += 1;
              if (idx >= 0) {
                if (first < 0 || idx < first) first = idx;
                var matches = lc.match(new RegExp(escapeRegExp(t), 'g'));
                score += Math.min(matches ? matches.length : 1, 10) * 0.2;
              }
              if (inTitle) score += 5;
            });
            if (!allHit) return;
            var snippet = first >= 0
              ? content.slice(Math.max(0, first - 60), first + 160).replace(/\s+/g, ' ').trim()
              : '（标题匹配）';
            results.push({ path: f.path, score: Number(score.toFixed(2)), snippet: snippet });
          }).catch(function () { /* 跳过读取失败 */ });
        });
      });
      return chain.then(function () {
        results.sort(function (x, y) { return y.score - x.score; });
        return { ok: true, result: { total: results.length, results: results.slice(0, limit) } };
      });
    },

    vault_tags: function () {
      var a = app();
      var tags = {};
      (a.vault.getMarkdownFiles ? a.vault.getMarkdownFiles() : []).forEach(function (f) {
        var cache = a.metadataCache.getFileCache(f);
        (cache && cache.tags ? cache.tags : []).forEach(function (t) {
          var name = String(t.tag || '').replace(/^#/, '');
          tags[name] = (tags[name] || 0) + 1;
        });
        if (cache && cache.frontmatter && Array.isArray(cache.frontmatter.tags)) {
          cache.frontmatter.tags.forEach(function (t) {
            var name = String(t).replace(/^#/, '');
            tags[name] = (tags[name] || 0) + 1;
          });
        }
      });
      var out = Object.keys(tags).map(function (k) { return { tag: k, count: tags[k] }; });
      out.sort(function (x, y) { return y.count - x.count; });
      return Promise.resolve({ ok: true, result: { tags: out } });
    },

    vault_backlinks: function (args) {
      var p = checkRead(args.path);
      var resolved = app().metadataCache.resolvedLinks || {};
      var out = [];
      Object.keys(resolved).forEach(function (src) {
        var links = resolved[src];
        if (links && Object.prototype.hasOwnProperty.call(links, p) && links[p] > 0) out.push({ path: src, count: links[p] });
      });
      out.sort(function (x, y) { return y.count - x.count; });
      return Promise.resolve({ ok: true, result: { path: p, total: out.length, backlinks: out } });
    },

    vault_frontmatter_get: function (args) {
      var p = checkRead(args.path);
      var file = getFile(p);
      if (!file) return Promise.reject(new Error('FILE_NOT_FOUND: ' + p));
      return app().vault.cachedRead(file).then(function (content) {
        var parts = splitFrontmatter(content);
        var fm = parts.fm == null ? {} : parseFrontmatter(parts.fm);
        return { ok: true, result: { path: p, frontmatter: fm, raw: parts.fm == null ? '' : parts.fm } };
      });
    },

    /* ---- 写 ---- */

    vault_write: function (args) {
      var p = checkWrite(args.path);
      var content = args.content == null ? '' : String(args.content);
      var existing = getFile(p);
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      if (existing && typeof existing.children !== 'undefined') return Promise.reject(new Error('目标路径是文件夹: ' + p));
      if (existing && args.createOnly === true) return Promise.reject(new Error('FILE_EXISTS: createOnly 要求文件不存在: ' + p));

      var doWrite = function () {
        var work = existing
          ? guardActiveDirty(existing).then(function () { return assertIfMatch(existing, args.ifMatch); }).then(function () { return app().vault.modify(existing, content); })
          : ensureDir(dirOf(p)).then(function () { return app().vault.create(p, content); });
        return enqueueWrite(function () { return work; });
      };
      return doWrite().then(function () {
        return { ok: true, result: { path: p, bytes: utf8Encode(content).length } };
      });
    },

    vault_append: function (args) {
      var p = checkWrite(args.path);
      var text = args.content == null ? '' : String(args.content);
      var existing = getFile(p);
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      var work;
      if (existing) {
        if (typeof existing.children !== 'undefined') return Promise.reject(new Error('目标路径是文件夹: ' + p));
        work = guardActiveDirty(existing).then(function () {
          return app().vault.cachedRead(existing);
        }).then(function (cur) {
          if (args.newline !== false && cur.length && !cur.endsWith('\n')) text = '\n' + text;
          return app().vault.append(existing, text);
        });
      } else {
        work = ensureDir(dirOf(p)).then(function () { return app().vault.create(p, text); });
      }
      return enqueueWrite(function () { return work; }).then(function () {
        return { ok: true, result: { path: p, appended: text.length } };
      });
    },

    vault_patch: function (args) {
      var p = checkWrite(args.path);
      var file = getFile(p);
      if (!file) return Promise.reject(new Error('FILE_NOT_FOUND: ' + p));
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      return guardActiveDirty(file).then(function () {
        return app().vault.cachedRead(file);
      }).then(function (original) {
        var updated = applyPatch(original, args);
        return enqueueWrite(function () { return app().vault.modify(file, updated); });
      }).then(function () {
        return { ok: true, result: { path: p, bytes: utf8Encode(updated).length } };
      });
    },

    vault_frontmatter_set: function (args) {
      var p = checkWrite(args.path);
      var file = getFile(p);
      if (!file) return Promise.reject(new Error('FILE_NOT_FOUND: ' + p));
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      var incoming = args.frontmatter && typeof args.frontmatter === 'object' ? args.frontmatter : {};
      var merge = args.merge !== false;
      var next;
      return guardActiveDirty(file).then(function () {
        return app().vault.cachedRead(file);
      }).then(function (original) {
        var parts = splitFrontmatter(original);
        var existing = parts.fm == null ? {} : parseFrontmatter(parts.fm);
        next = merge ? deepMerge(existing, incoming) : clone(incoming);
        var eol = original.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
        var body = parts.fmEnd >= 0 ? parts.body : original;
        var lines = renderFrontmatterLines(next);
        var newContent = lines.length
          ? ['---'].concat(lines, '---', body).join(eol)
          : body;
        return enqueueWrite(function () { return app().vault.modify(file, newContent); });
      }).then(function () {
        return { ok: true, result: { path: p, frontmatter: next } };
      });
    },

    vault_move: function (args) {
      var from = checkWrite(args.from), to = checkWrite(args.to);
      if (from === to) return Promise.resolve({ ok: true, result: { from: from, to: to } });
      var f = getFile(from);
      if (!f) return Promise.reject(new Error('FILE_NOT_FOUND: 源文件不存在: ' + from));
      var target = getFile(to);
      if (target) return Promise.reject(new Error('TARGET_EXISTS: 目标已存在: ' + to));
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      return enqueueWrite(function () {
        return ensureDir(dirOf(to)).then(function () { return app().vault.rename(f, to); });
      }).then(function () { return { ok: true, result: { from: from, to: to } }; });
    },

    vault_delete: function (args) {
      var p = checkWrite(args.path);
      var f = getFile(p);
      if (!f) return Promise.reject(new Error('FILE_NOT_FOUND: ' + p));
      var gate = lifecycleGuard();
      if (gate) return Promise.reject(new Error(gate));
      var dest = joinPath(TRASH_ROOT, timestampSlug(new Date()), p);
      return enqueueWrite(function () {
        return ensureDir(dirOf(dest)).then(function () { return app().vault.rename(f, dest); });
      }).then(function () {
        return { ok: true, result: { deleted: p, movedTo: dest } };
      });
    },

    /* ---- 备份 ---- */

    backup_status: function () { return Promise.resolve(engine.status()); },

    backup_now: function (args) {
      return engine.backup({ trigger: args && args.trigger || 'manual', note: args && args.note || '' }).then(function (r) {
        return { ok: true, result: r };
      });
    },

    backup_list_snapshots: function () {
      return engine.listSnapshots().then(function (r) { return { ok: true, result: r }; });
    },

    webdav_test: function () {
      return new DavClient().testConnection().then(function (r) { return { ok: true, result: r }; });
    },

    webdav_restore: function (args) {
      if (!args || !args.snapshotId) return Promise.reject(new Error('snapshotId 不能为空'));
      return engine.restore(args.snapshotId, { dryRun: !!args.dryRun }).then(function (r) { return { ok: true, result: r }; });
    },

    /* ---- 配置 / 诊断 ---- */

    settings_get: function () {
      var s = settings();
      var rt = runtime();
      // 回包剔除凭据：token / password / cryptoKey 不暴露给 MCP；mcp 只带具体 IPv4 绑定地址列表。
      return Promise.resolve({
        ok: true,
        result: {
          mcp: {
            enabled: s.mcp.enabled,
            port: s.mcp.port,
            bindAddresses: clone(s.mcp.bindAddresses || ['127.0.0.1']),
            toolRead: s.mcp.toolRead, toolWrite: s.mcp.toolWrite, toolDelete: s.mcp.toolDelete,
            autoSaveActive: s.mcp.autoSaveActive,
            tokenMask: rt.tokenMask || ''
          },
          webdav: {
            url: s.webdav.url, username: s.webdav.username, remoteDir: s.webdav.remoteDir,
            enabledAuto: s.webdav.enabledAuto, intervalSec: s.webdav.intervalSec,
            excludes: s.webdav.excludes, note: s.webdav.note,
            passwordConfigured: !!s.webdav.password
          },
          official: s.official,
          logging: s.logging,
          pendingFirstBackup: s.pendingFirstBackup
        }
      });
    },

    settings_save: function (args) {
      var patch = args || {};
      var resp = bridge.saveSettings(patch);
      if (!resp.ok) return Promise.reject(new Error(resp.error || '配置保存失败'));
      return Promise.resolve({ ok: true, result: { saved: true } });
    },

    get_logs: function () {
      return Promise.resolve({ ok: true, result: { logs: logBuffer.slice(-100) } });
    },

    diagnose: function () {
      return Promise.resolve({
        ok: true,
        result: {
          version: VERSION,
          bridgeAvailable: bridge.available(),
          appReady: appReady(),
          visibility: document.visibilityState,
          online: navigator.onLine,
          nativeMethods: window.EGObsidianNative ? Object.keys(window.EGObsidianNative) : [],
          state: bridge.getState().ok
        }
      });
    }
  };

  function ensureDir(dir) {
    if (!dir) return Promise.resolve();
    return app().vault.adapter.exists(dir).then(function (ex) {
      if (!ex) return app().vault.adapter.mkdir(dir).catch(function () {});
    });
  }

  function sliceHeading(content, heading) {
    var lines = content.split(/\r?\n/);
    var target = String(heading || '').trim().toLowerCase();
    if (!target) throw new Error('heading 不能为空');
    var re = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
    var start = -1, level = 0;
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(re);
      if (m && m[2].trim().toLowerCase() === target) { start = i; level = m[1].length; break; }
    }
    if (start < 0) throw new Error('未找到标题: ' + heading);
    var end = lines.length;
    for (var j = start + 1; j < lines.length; j++) {
      var m2 = lines[j].match(re);
      if (m2 && m2[1].length <= level) { end = j; break; }
    }
    return lines.slice(start, end).join('\n');
  }

  function applyPatch(original, args) {
    var target = args.target || 'text';
    var lines, headLine, bodyLines, start, end, idx, blockId, key, value, del, fmLines;
    if (target === 'text') {
      if (typeof args.oldText !== 'string' || !args.oldText) throw new Error('target=text 需要 oldText');
      var at = original.indexOf(args.oldText);
      if (at < 0) throw new Error('未找到 oldText');
      return original.slice(0, at) + String(args.newText == null ? '' : args.newText) + original.slice(at + args.oldText.length);
    }
    if (target === 'heading') {
      var heading = String(args.heading || '').trim();
      if (!heading) throw new Error('target=heading 需要 heading');
      var body = args.content == null ? '' : String(args.content);
      var mode = args.mode === 'append' ? 'append' : 'replace';
      lines = original.split(/\r?\n/);
      var re = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
      start = -1; level = 0;
      for (var i = 0; i < lines.length; i++) {
        var m = lines[i].match(re);
        if (m && m[2].trim().toLowerCase() === heading.toLowerCase()) { start = i; level = m[1].length; break; }
      }
      if (start < 0) throw new Error('未找到标题: ' + args.heading);
      end = lines.length;
      for (var j = start + 1; j < lines.length; j++) {
        var m2 = lines[j].match(re);
        if (m2 && m2[1].length <= level) { end = j; break; }
      }
      headLine = lines[start];
      bodyLines = body ? body.split(/\r?\n/) : [];
      if (mode === 'append') {
        var section = lines.slice(start + 1, end);
        var trimEnd = section.length;
        while (trimEnd > 0 && section[trimEnd - 1].trim() === '') trimEnd--;
        var newSection = section.slice(0, trimEnd).concat(bodyLines).concat(section.slice(trimEnd));
        lines.splice(start + 1, end - start - 1);
        Array.prototype.splice.apply(lines, [start + 1, 0].concat(newSection));
      } else {
        lines.splice(start, end - start);
        Array.prototype.splice.apply(lines, [start, 0].concat([headLine], bodyLines));
      }
      return lines.join('\n');
    }
    if (target === 'block') {
      blockId = String(args.blockId || '').replace(/^\^/, '').trim();
      if (!blockId) throw new Error('target=block 需要 blockId');
      body = args.content == null ? '' : String(args.content);
      lines = original.split(/\r?\n/);
      var suffix = ' ^' + blockId;
      idx = -1;
      for (var k = 0; k < lines.length; k++) {
        if (lines[k].trimEnd().endsWith(suffix)) { idx = k; break; }
      }
      if (idx < 0) for (var k2 = 0; k2 < lines.length; k2++) {
        if (lines[k2].trimEnd().endsWith('^' + blockId)) { idx = k2; break; }
      }
      if (idx < 0) throw new Error('未找到 blockId: ^' + blockId);
      lines[idx] = body + suffix;
      return lines.join('\n');
    }
    if (target === 'frontmatter') {
      key = String(args.key || '').trim();
      if (!key) throw new Error('target=frontmatter 需要 key');
      del = args.delete === true || args.value === null;
      if (!del && args.value === undefined) throw new Error('target=frontmatter 需要 value，或使用 delete:true 删除');
      return patchFrontmatter(original, key, args.value, del);
    }
    throw new Error('未知 target: ' + target);
  }

  function yamlScalar(v) {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return String(v);
    var s = String(v);
    if (s === '' || /^\s|\s$/.test(s) || /[:#\[\]{},&*!|>'"%@`]/.test(s) || /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(s)) return JSON.stringify(s);
    return s;
  }

  /** 切分 YAML frontmatter：返回 { fm: 原始文本|null, body: 正文, fmEnd: 结束行号 }。 */
  function splitFrontmatter(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    if (!lines.length || lines[0].trim() !== '---') return { fm: null, body: text == null ? '' : text, fmEnd: -1 };
    for (var i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---' || lines[i].trim() === '...') {
        return { fm: lines.slice(1, i).join('\n'), body: lines.slice(i + 1).join('\n'), fmEnd: i };
      }
    }
    return { fm: null, body: text == null ? '' : text, fmEnd: -1 };
  }

  function parseScalar(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (s === '') return '';
    var q = s.charAt(0);
    if ((q === '"' || q === "'") && s.length >= 2 && s.charAt(s.length - 1) === q) return s.slice(1, -1);
    if (/^\[.*\]$/.test(s)) {
      return s.slice(1, -1).split(',').map(function (x) { return parseScalar(x.trim()); }).filter(function (x) { return x !== ''; });
    }
    if (/^true$/i.test(s)) return true;
    if (/^false$/i.test(s)) return false;
    if (/^(null|~)$/i.test(s)) return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  }

  /** 最小 YAML 解析：标量、行内数组、块级数组；tags/aliases/status 等键够用。 */
  function parseFrontmatter(raw) {
    var fm = {};
    if (!raw) return fm;
    var lines = raw.split(/\r?\n/);
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var m = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (!m) { i++; continue; }
      var key = m[1], val = m[2];
      if (val.trim() === '') {
        var arr = [];
        var j = i + 1;
        while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
          arr.push(parseScalar(lines[j].replace(/^\s+-\s+/, '')));
          j++;
        }
        fm[key] = arr;
        i = j;
      } else {
        fm[key] = parseScalar(val);
        i++;
      }
    }
    return fm;
  }

  function renderFrontmatterLines(fm) {
    var out = [];
    Object.keys(fm).forEach(function (k) {
      var v = fm[k];
      if (Array.isArray(v)) {
        if (!v.length) { out.push(k + ': []'); return; }
        out.push(k + ':');
        v.forEach(function (x) { out.push('  - ' + yamlScalar(x)); });
      } else {
        out.push(k + ': ' + yamlScalar(v));
      }
    });
    return out;
  }

  function patchFrontmatter(content, key, value, del) {
    var eol = content.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
    var lines = content.split(/\r?\n/);
    var fmStart = -1, fmEnd = -1;
    if (lines.length && lines[0].trim() === '---') {
      for (var i = 1; i < lines.length; i++) {
        if (lines[i].trim() === '---' || lines[i].trim() === '...') { fmEnd = i; break; }
      }
      if (fmEnd > 0) fmStart = 0;
    }
    var keyRe = new RegExp('^' + escapeRegExp(key) + '\\s*:');
    if (fmStart < 0) {
      if (del) return content;
      var fm = ['---', key + ': ' + yamlScalar(value), '---'].join(eol);
      return fm + eol + content;
    }
    var fmLines = lines.slice(1, fmEnd);
    var found = -1;
    for (var j = 0; j < fmLines.length; j++) if (keyRe.test(fmLines[j])) { found = j; break; }
    if (del) { if (found >= 0) fmLines.splice(found, 1); }
    else if (found >= 0) fmLines[found] = key + ': ' + yamlScalar(value);
    else fmLines.push(key + ': ' + yamlScalar(value));
    return ['---'].concat(fmLines, '---', lines.slice(fmEnd + 1)).join(eol);
  }

  /* ---------------------------------------------------------------------------
   * 12. invoke 分发（原生桥入口）
   * ------------------------------------------------------------------------ */

  var WRITE_OPS = {
    vault_write: 'toolWrite', vault_append: 'toolWrite', vault_patch: 'toolWrite',
    vault_frontmatter_set: 'toolWrite',
    vault_move: 'toolWrite', vault_delete: 'toolDelete',
    webdav_restore: 'toolWrite'
  };
  var READ_OPS = {
    vault_info: 1, vault_list: 1, vault_read: 1, vault_search: 1, vault_tags: 1, vault_backlinks: 1,
    vault_frontmatter_get: 1,
    backup_status: 1, backup_now: 1, backup_list_snapshots: 1,
    settings_get: 1, get_logs: 1, diagnose: 1, webdav_test: 1
  };
  var APP_REQUIRED_OPS = {
    vault_info: 1, vault_list: 1, vault_read: 1, vault_search: 1, vault_tags: 1, vault_backlinks: 1,
    vault_frontmatter_get: 1,
    vault_write: 1, vault_append: 1, vault_patch: 1, vault_frontmatter_set: 1,
    vault_move: 1, vault_delete: 1,
    backup_now: 1, backup_list_snapshots: 1, webdav_restore: 1
  };

  function gateForOp(op) {
    var s = settings().mcp;
    if (WRITE_OPS[op]) {
      if (!s[WRITE_OPS[op]]) return 'PERMISSION_DENIED: 写/删除工具已在设置中关闭';
    } else if (READ_OPS[op]) {
      if (!s.toolRead) return 'PERMISSION_DENIED: 读工具已在设置中关闭';
    }
    return null;
  }

  function invoke(op, argsJson) {
    var args = safeJsonParse(argsJson, {}) || {};
    var callbackId = args.callbackId != null ? String(args.callbackId) : null;
    var reply = function (payload) {
      var json = safeJsonStringify(payload);
      if (callbackId) bridge.postResult(callbackId, json);
      return json;
    };

    var handler = Tools[op];
    if (!handler) {
      return Promise.resolve(reply({ ok: false, error: 'UNKNOWN_OP: ' + String(op) }));
    }
    var gate = gateForOp(op);
    if (gate) return Promise.resolve(reply({ ok: false, error: gate, code: 'PERMISSION_DENIED' }));
    if (APP_REQUIRED_OPS[op] && !appReady()) {
      return Promise.resolve(reply({ ok: false, error: 'APP_NOT_READY: vault 尚未打开，请先进入知识库', code: 'APP_NOT_READY' }));
    }

    return Promise.resolve().then(function () {
      return handler(args);
    }).then(function (result) {
      // handler 已统一返回 {ok, result}；兜底包装。
      if (result && typeof result === 'object' && 'ok' in result) return reply(result);
      return reply({ ok: true, result: result });
    }).catch(function (e) {
      EgLog('warn', 'invoke ' + op + ' 失败: ' + e.message);
      return reply({ ok: false, error: String(e.message || e), code: e.code || 'INTERNAL' });
    });
  }

  /* ---------------------------------------------------------------------------
   * 13. 设置面板 UI（1:1 复用 Obsidian 原生样式）
   * ------------------------------------------------------------------------ */

  var ui = {
    styleEl: null,
    tabInstalled: false,
    panel: null,

    injectStyle: function () {
      if (document.getElementById('eg-obsidian-style')) return;
      var style = el('style', '', [
        '/* EGObsidian 注入样式：仅覆盖本模块自定义类，颜色全部取原生 CSS 变量。 */',
        '.eg-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
        '.eg-setting-row > .setting-item-info { flex: 1 1 auto; }',
        '.eg-setting-row > .setting-item-control { flex: 0 0 auto; max-width: unset; }',
        '.eg-input {',
        '  background: var(--background-modifier-form-field);',
        '  color: var(--text-normal);',
        '  border: 1px solid var(--background-modifier-border);',
        '  border-radius: var(--radius-s);',
        '  padding: 8px 10px; font: inherit; width: 100%; min-height: 36px; box-sizing: border-box;',
        '}',
        '.eg-input:focus { border-color: var(--interactive-accent); }',
        '.eg-button-row { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; }',
        '.eg-panel .setting-item-control { flex-wrap: wrap; min-width: 0; }',
        '/* 移动端 Obsidian 原生 .button 可能带 width:100%，chips / stepper 必须用 !important 压回紧凑横向布局。 */',
        '.eg-setting-row > .setting-item-control.eg-control-wide { flex: 1 1 240px; max-width: 100%; min-width: 0; }',
        '.eg-chips { display: flex !important; flex-wrap: wrap !important; gap: 6px !important; justify-content: flex-start !important; align-items: center !important; max-width: 100%; width: 100%; }',
        '.eg-chip, .eg-panel .button.eg-chip {',
        '  appearance: none; -webkit-appearance: none;',
        '  display: inline-flex !important; align-items: center !important; justify-content: center !important;',
        '  width: auto !important; min-width: 0 !important; max-width: none !important; flex: 0 0 auto !important;',
        '  height: auto !important; min-height: 32px !important; padding: 5px 12px !important; margin: 0 !important;',
        '  background: var(--background-secondary); color: var(--text-normal);',
        '  border: 1px solid var(--background-modifier-border); border-radius: 999px;',
        '  font: inherit; font-size: var(--font-ui-small, inherit); line-height: 1.2; cursor: pointer;',
        '  white-space: nowrap; box-shadow: none !important; text-decoration: none;',
        '}',
        '.eg-chip:hover { border-color: var(--interactive-accent); background: var(--background-modifier-hover); }',
        '.eg-chip:active { transform: scale(0.97); }',
        '.eg-chip.is-selected, .eg-panel .button.eg-chip.is-selected { background: var(--interactive-accent) !important; color: var(--text-on-accent, #ffffff) !important; border-color: var(--interactive-accent) !important; font-weight: 600; }',
        '.eg-chip:focus-visible, .eg-step-btn:focus-visible, .eg-eye-btn:focus-visible { outline: 2px solid var(--interactive-accent); outline-offset: 1px; }',
        '.eg-stepper { display: flex !important; align-items: center !important; gap: 6px !important; flex-wrap: nowrap !important; justify-content: flex-start !important; width: 100%; max-width: 100%; }',
        '.eg-stepper-value { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 68px; min-width: 68px; max-width: 84px; height: 36px; box-sizing: border-box; text-align: center; font-weight: 600; font-variant-numeric: tabular-nums; padding: 0 8px; white-space: nowrap; border: 1px solid var(--background-modifier-border); border-radius: var(--radius-s); background: var(--background-secondary); color: var(--text-normal); }',
        '.eg-stepper .eg-step-btn.button, .eg-step-btn { display: inline-flex !important; align-items: center !important; justify-content: center !important; width: auto !important; min-width: 40px !important; max-width: none !important; flex: 0 0 auto !important; height: 36px; min-height: 36px; padding: 4px 8px !important; margin: 0 !important; border-radius: var(--radius-s); cursor: pointer; touch-action: manipulation; user-select: none; -webkit-user-select: none; white-space: nowrap; }',
        '.eg-step-btn:active { transform: scale(0.96); }',
        '.eg-password-wrap { display: flex; align-items: center; gap: 8px; width: 100%; }',
        '.eg-password-wrap .eg-input { flex: 1 1 auto; min-width: 0; }',
        '.eg-eye-btn { flex: 0 0 auto; min-height: 34px; padding: 4px 10px; cursor: pointer; }',
        '.eg-toggle-grid { display: flex; flex-direction: column; gap: 2px; margin: 4px 0 8px; }',
        '.eg-toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--background-modifier-border); }',
        '.eg-toggle-row:last-child { border-bottom: none; }',
        '.eg-toggle-row .setting-item-info { flex: 1 1 auto; min-width: 0; }',
        '.eg-toggle-row .setting-item-control { flex: 0 0 auto; }',
        '.checkbox-container.is-locked { opacity: 1; pointer-events: none; cursor: not-allowed; }',
        '.checkbox-container.is-locked.is-enabled { opacity: 0.92; }',
        '/* 二级入口/页面使用 Obsidian 原生 setting-group / setting-item / setting-page-titlebar 结构；以下仅做必要兜底与测试钩子。 */',
        '.setting-group .setting-items .eg-snapshot-list, .setting-group .setting-items .eg-log-list { padding: var(--setting-items-padding-y) var(--setting-items-padding-x); }',
        '.eg-snapshot-list .setting-item, .eg-log-list .setting-item { padding: var(--size-4-2) 0; border: none; background: transparent; margin: 0; }',
        '.eg-button-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: flex-end; }',
        '.eg-button-row .button { width: auto !important; flex: 0 0 auto !important; }',
        '.eg-status-row .setting-item-info { width: 100%; }',
        '.eg-status-row .setting-item-description.eg-status-line { margin: 0; }',
        '.eg-custom-rules { margin: 4px 0 8px; padding: 8px; border: 1px solid var(--background-modifier-border); border-radius: var(--radius-s); background: var(--background-secondary); }',
        '.eg-custom-rule { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }',
        '.eg-custom-rule-text { flex: 1 1 auto; word-break: break-all; }',
        '.eg-warn-btn, .eg-warn-btn.mod-warning { background: var(--text-error, var(--text-warning, var(--interactive-accent))); color: var(--text-on-accent, #ffffff); border-color: transparent; }',
        '.eg-status-line { color: var(--text-muted); font-size: var(--font-ui-smaller); margin: 6px 0; }',
        '.eg-overlay-mask {',
        '  position: fixed; inset: 0; z-index: 1000;',
        '  background: var(--background-modifier-cover);',
        '  display: flex; align-items: flex-end; justify-content: center;',
        '}',
        '.eg-overlay {',
        '  width: 100%; max-width: 640px; max-height: 86vh; overflow-y: auto;',
        '  background: var(--background-primary); color: var(--text-normal);',
        '  border-radius: var(--radius-l) var(--radius-l) 0 0; padding: 16px;',
        '  box-shadow: 0 -8px 24px var(--background-modifier-box-shadow);',
        '}',
        '.eg-snapshot-list { margin: 8px 0; display: flex; flex-direction: column; gap: 8px; }',
        '.eg-onboarding-card {',
        '  margin: 16px 0; padding: 14px;',
        '  background: var(--background-secondary);',
        '  border: 1px solid var(--background-modifier-border);',
        '  border-radius: var(--radius-m);',
        '}',
        '.eg-dropdown { width: auto; min-width: 160px; }',
        '.eg-ip-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }',
        '.eg-ip-row .setting-item-info { flex: 1 1 auto; }',
        '.eg-ip-meta { color: var(--text-muted); font-size: var(--font-ui-smaller); }',
        '.eg-warn-line { color: var(--text-warning, var(--text-normal)); margin: 6px 0; }',
        '.eg-form-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 8px 0; }',
        '.eg-form-row .eg-input, .eg-form-row .eg-dropdown { width: auto; }',
        '.eg-log-list { display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }',
        '.eg-log-row { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }',
        '.eg-log-ts { color: var(--text-muted); font-size: var(--font-ui-smaller); white-space: nowrap; }',
        '.eg-log-level { font-weight: 600; min-width: 44px; }',
        '.eg-log-target { color: var(--text-muted); font-size: var(--font-ui-smaller); }',
        '.eg-log-msg { flex: 1 1 auto; }',
        '.eg-log-error { color: var(--text-warning, var(--text-normal)); }',
        '.eg-disabled { opacity: 0.5; }'
      ].join('\n'));
      style.id = 'eg-obsidian-style';
      document.head.appendChild(style);
      this.styleEl = style;
    },

    /* 构造一个原生风格 setting 行。 */
    settingRow: function (name, desc, control) {
      var row = el('div', 'setting-item');
      var info = el('div', 'setting-item-info');
      if (name) info.appendChild(el('div', 'setting-item-name', name));
      if (desc) info.appendChild(el('div', 'setting-item-description', desc));
      row.appendChild(info);
      var ctl = el('div', 'setting-item-control');
      var isToggle = !!(control && control.classList && control.classList.contains('checkbox-container'));
      var isButtons = !!(control && control.classList && control.classList.contains('eg-button-row'));
      var isStepper = !!(control && control.classList && control.classList.contains('eg-stepper'));
      if (isToggle) row.classList.add('mod-toggle');
      if (isButtons) row.classList.add('mod-action');
      if (isStepper) row.classList.add('mod-stepper');
      if (control && control.classList && (control.classList.contains('eg-chips') ||
          isStepper || control.classList.contains('eg-password-wrap') || isButtons)) {
        ctl.classList.add('eg-control-wide');
      }
      if (control) ctl.appendChild(control);
      row.appendChild(ctl);
      return row;
    },

    /** 原生 setting-group：setting-item-heading 分组标题 + setting-items 圆角卡片容器。 */
    settingGroup: function (title) {
      var group = el('div', 'setting-group');
      if (title) {
        var head = el('div', 'setting-item setting-item-heading');
        head.appendChild(el('div', 'setting-item-name', title));
        head.appendChild(el('div', 'setting-item-control'));
        group.appendChild(head);
      }
      var items = el('div', 'setting-items');
      group.appendChild(items);
      group._items = items;
      return group;
    },

    /** 原生风状态行：放在 setting-items 卡片内，避免裸露文本块。 */
    statusRow: function (text, cls) {
      var row = el('div', 'setting-item eg-status-row');
      var info = el('div', 'setting-item-info');
      var tx = el('div', 'setting-item-description eg-status-line' + (cls ? ' ' + cls : ''), text);
      info.appendChild(tx);
      row.appendChild(info);
      row.appendChild(el('div', 'setting-item-control'));
      row._textEl = tx;
      return row;
    },

    toggle: function (checked, onChange, locked) {
      var label = el('label', 'checkbox-container');
      label.setAttribute('tabindex', locked ? '-1' : '0');
      label.setAttribute('role', 'switch');
      if (locked) {
        label.classList.add('is-locked');
        label.setAttribute('aria-disabled', 'true');
      }
      var input = el('input', '', '', { type: 'checkbox', tabindex: '-1' });
      if (locked) input.disabled = true;
      var apply = function (on) {
        on = !!on;
        input.checked = on;
        // Obsidian 原生开关通过 .is-enabled 驱动轨道/滑块样式；仅设置 input.checked 不会显示为开启。
        if (on) label.classList.add('is-enabled');
        else label.classList.remove('is-enabled');
        if (locked) {
          if (on) label.classList.add('is-locked-on');
          else label.classList.remove('is-locked-on');
        }
        label.setAttribute('aria-checked', on ? 'true' : 'false');
      };
      apply(checked);
      input.addEventListener('change', function () {
        if (locked) { apply(checked); return; }
        apply(input.checked);
        if (typeof onChange === 'function') onChange(input.checked);
      });
      label.addEventListener('keydown', function (e) {
        if (locked || e.repeat) return;
        if (e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter') {
          e.preventDefault();
          var next = !input.checked;
          apply(next);
          if (typeof onChange === 'function') onChange(next);
        }
      });
      label.appendChild(input);
      return label;
    },

    textInput: function (value, placeholder, onChange, password) {
      var input = el('input', 'eg-input', '', { type: password ? 'password' : 'text', placeholder: placeholder || '' });
      input.value = String(value == null ? '' : value);
      if (typeof onChange === 'function') input.addEventListener('change', function () { onChange(input.value); });
      return input;
    },

    /** 密码输入框 + 显示/隐藏交互按钮；返回 wrapper（内部 input 挂 wrapper._input）。 */
    passwordField: function (value, placeholder, onChange) {
      var wrap = el('div', 'eg-password-wrap');
      var input = el('input', 'eg-input', '', { type: 'password', placeholder: placeholder || '' });
      input.value = String(value == null ? '' : value);
      if (typeof onChange === 'function') input.addEventListener('change', function () { onChange(input.value); });
      var btn = el('button', 'button eg-eye-btn', '显示', { type: 'button', 'aria-label': '显示或隐藏密码', 'aria-pressed': 'false' });
      btn.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? '隐藏' : '显示';
        btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      });
      wrap.appendChild(input);
      wrap.appendChild(btn);
      wrap._input = input;
      return wrap;
    },

    /** Obsidian 原生风格交互 chips（单选）；选中态明显高亮，不呈现为输入框。 */
    chips: function (value, options, onChange, opts) {
      var wrap = el('div', 'eg-chips');
      wrap.setAttribute('role', 'group');
      var list = [];
      var seen = {};
      for (var i = 0; i < (options || []).length; i++) {
        var o = options[i];
        if (!o || seen[String(o.value)] != null) continue;
        seen[String(o.value)] = true;
        list.push({ value: String(o.value), label: String(o.label == null ? o.value : o.label) });
      }
      var cur = String(value == null ? '' : value);
      if (opts && opts.appendCurrent && seen[cur] == null) list.push({ value: cur, label: cur + '（当前）' });
      var buttons = [];
      var sync = function (selected) {
        for (var b = 0; b < buttons.length; b++) {
          var on = buttons[b]._value === selected;
          if (on) buttons[b].classList.add('is-selected');
          else buttons[b].classList.remove('is-selected');
          buttons[b].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      };
      for (var k = 0; k < list.length; k++) {
        (function (item) {
          var btn = el('button', 'button eg-chip', item.label, { type: 'button', 'data-value': item.value });
          btn._value = item.value;
          btn.addEventListener('click', function () {
            if (btn._value === cur) return;
            cur = btn._value;
            sync(cur);
            if (typeof onChange === 'function') onChange(cur);
          });
          buttons.push(btn);
          wrap.appendChild(btn);
        })(list[k]);
      }
      sync(cur);
      wrap._sync = sync;
      return wrap;
    },

    /** 数值 stepper（−100/−1/值/+1/+100），支持长按连续步进与连点；值以非输入框显示。 */
    stepper: function (value, opts, onChange) {
      opts = opts || {};
      var min = opts.min != null ? opts.min : 1024;
      var max = opts.max != null ? opts.max : 65535;
      var small = opts.step != null ? opts.step : 1;
      var large = opts.largeStep != null ? opts.largeStep : 100;
      var current = parseInt(value, 10);
      if (isNaN(current)) current = opts['default'] != null ? opts['default'] : min;
      if (current < min) current = min;
      if (current > max) current = max;
      var wrap = el('div', 'eg-stepper');
      var valEl = el('span', 'eg-stepper-value', String(current), { 'aria-live': 'polite' });
      var makeBtn = function (label, delta, aria) {
        var btn = el('button', 'button eg-step-btn', label, { type: 'button', 'aria-label': aria, title: aria });
        var holdTimer = null, holdInterval = null, held = false;
        var stopHold = function () {
          if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
          if (holdInterval) { clearInterval(holdInterval); holdInterval = null; }
        };
        var step = function () {
          var next = current + delta;
          if (next < min) next = min;
          if (next > max) next = max;
          if (next === current) return;
          current = next;
          valEl.textContent = String(current);
          if (typeof onChange === 'function') onChange(current);
        };
        var startHold = function () {
          stopHold();
          held = false;
          holdTimer = setTimeout(function () {
            held = true;
            step();
            holdInterval = setInterval(step, 90);
          }, 450);
        };
        btn.addEventListener('mousedown', startHold);
        btn.addEventListener('touchstart', startHold);
        btn.addEventListener('mouseup', stopHold);
        btn.addEventListener('mouseleave', stopHold);
        btn.addEventListener('touchend', stopHold);
        btn.addEventListener('touchcancel', stopHold);
        btn.addEventListener('click', function () {
          if (held) { held = false; return; }
          step();
        });
        return btn;
      };
      wrap.appendChild(makeBtn('−' + large, -large, '减少 ' + large));
      wrap.appendChild(makeBtn('−' + small, -small, '减少 ' + small));
      wrap.appendChild(valEl);
      wrap.appendChild(makeBtn('+' + small, small, '增加 ' + small));
      wrap.appendChild(makeBtn('+' + large, large, '增加 ' + large));
      wrap._value = function () { return current; };
      return wrap;
    },

    noteLine: function (text, cls) {
      return el('div', cls || 'eg-status-line', text);
    },

    button: function (text, onClick, cta) {
      var b = el('button', 'button' + (cta ? ' mod-cta' : ''), text);
      b.addEventListener('click', function () { onClick(b); });
      return b;
    },

    /** 一级页二级入口行：Obsidian 原生 mod-navigable.tappable + setting-item-value + lucide chevron SVG。 */
    subpageEntry: function (title, desc, summary, onOpen) {
      var row = el('div', 'setting-item mod-navigable tappable');
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      var info = el('div', 'setting-item-info');
      info.appendChild(el('div', 'setting-item-name', title));
      if (desc) info.appendChild(el('div', 'setting-item-description', desc));
      var ctl = el('div', 'setting-item-control');
      var sum = el('span', 'setting-item-value', summary == null ? '' : String(summary));
      ctl.appendChild(sum);
      var chev = el('span', 'setting-item-chevron');
      chev.appendChild(egIcon('chevron-right', 18));
      ctl.appendChild(chev);
      row.appendChild(info);
      row.appendChild(ctl);
      var activate = function (e) {
        if (e && e.preventDefault) e.preventDefault();
        if (e && e.repeat) return;
        if (typeof onOpen === 'function') onOpen();
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', function (e) {
        if (!e) return;
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') activate(e);
      });
      row._summaryEl = sum;
      return row;
    },

    installSettingsTab: function () {
      var self = this;
      var a = app();
      if (!a || !a.setting || typeof a.setting.addSettingTab !== 'function') {
        EgLog('warn', 'app.setting 不可用，设置 tab 走 DOM 兜底');
        return this.installSettingsTabDom();
      }
      if (this.tabInstalled) return;

      var container = el('div', 'vertical-tab-content');
      var tab = {
        id: 'eg-obsidian',
        name: 'EGObsidian',
        icon: 'cloud',
        app: a,
        setting: a.setting,
        containerEl: container,
        settingItems: [],
        renderedItems: [],
        getSettingDefinitions: function () { return this.settingItems; },
        loadSettingItems: function () { this.settingItems = this.getSettingDefinitions(); },
        update: function () { self.rerenderPreservingScroll(container); },
        renderTab: function () { self.renderPanel(container); },
        display: function () { self.renderPanel(container); },
        hide: function () {},
        navEl: null
      };

      try {
        a.setting.addSettingTab(tab);
        this.tabInstalled = true;
        EgLog('info', '设置 tab 已注册（duck-type）');
      } catch (e) {
        EgLog('warn', 'duck-type 注册失败，DOM 兜底: ' + e.message);
        return this.installSettingsTabDom();
      }
      this.panel = container;
    },

    installSettingsTabDom: function () {
      // 兜底：在设置侧栏导航注入条目 + 独立面板（不进入设置搜索）。
      var self = this;
      var MO = window.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      var tryAttach = function () {
        var header = document.querySelector('.vertical-tab-header, .modal-sidebar-list');
        if (!header || document.getElementById('eg-obsidian-nav-item')) return;
        var nav = el('div', 'vertical-tab-nav-item tappable');
        nav.id = 'eg-obsidian-nav-item';
        nav.setAttribute('data-setting-id', 'eg-obsidian');
        nav.appendChild(el('div', 'vertical-tab-nav-item-title', 'EGObsidian'));
        nav.addEventListener('click', function () { self.openDomPanel(); });
        header.appendChild(nav);
      };
      tryAttach();
      if (!MO) return;
      var mo = new MO(tryAttach);
      mo.observe(document.body, { childList: true, subtree: true });
    },

    openDomPanel: function () {
      var existing = document.getElementById('eg-obsidian-dom-panel');
      if (existing) { existing.style.display = 'block'; return; }
      var panel = el('div', 'vertical-tab-content eg-panel');
      panel.id = 'eg-obsidian-dom-panel';
      var host = document.querySelector('.vertical-tab-content-container, .setting-tab-content, .modal-content');
      if (host) {
        empty(host);
        host.appendChild(panel);
      } else {
        panel.style.cssText = 'position:fixed;inset:0;z-index:900;background:var(--background-primary);overflow-y:auto;padding:16px;';
        document.body.appendChild(panel);
      }
      this.panel = panel;
      this.renderPanel(panel);
    },

    /** 捕获当前设置面板及全部滚动祖先（含 webview 根滚动）的滚动位置。 */
    captureScrollState: function (container) {
      var nodes = [];
      var add = function (node) {
        if (!node) return;
        for (var i = 0; i < nodes.length; i++) if (nodes[i] === node) return;
        nodes.push(node);
      };
      if (container) {
        add(container);
        var parent = container.parentElement;
        while (parent) { add(parent); parent = parent.parentElement; }
      }
      if (typeof document !== 'undefined') {
        var selectors = '.vertical-tab-content-container, .setting-tab-content, .vertical-tab-content, .modal-content, .eg-panel';
        var list = document.querySelectorAll ? document.querySelectorAll(selectors) : [];
        for (var k = 0; k < list.length; k++) add(list[k]);
        add(document.scrollingElement);
        add(document.documentElement);
        add(document.body);
      }
      var states = [];
      for (var j = 0; j < nodes.length; j++) {
        var top = 0, left = 0;
        try {
          if (typeof nodes[j].scrollTop === 'number') top = nodes[j].scrollTop;
          if (typeof nodes[j].scrollLeft === 'number') left = nodes[j].scrollLeft;
        } catch (e) {}
        states.push({ node: nodes[j], top: top, left: left });
      }
      if (typeof window !== 'undefined') {
        var wx = typeof window.scrollX === 'number' ? window.scrollX : (window.pageXOffset || 0);
        var wy = typeof window.scrollY === 'number' ? window.scrollY : (window.pageYOffset || 0);
        states.push({ win: true, top: wy, left: wx });
      }
      return states;
    },

    restoreScrollState: function (states) {
      if (!states || !states.length) return;
      for (var i = 0; i < states.length; i++) {
        var st = states[i];
        try {
          if (st.win) {
            if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(st.left || 0, st.top || 0);
          } else if (st.node) {
            st.node.scrollTop = st.top || 0;
            st.node.scrollLeft = st.left || 0;
          }
        } catch (e) {}
      }
    },

    /** 同步恢复 + requestAnimationFrame + 短延时多保险，防止 WebView 重组 DOM 后把滚动归零。 */
    scheduleScrollRestore: function (states) {
      var self = this;
      var restore = function () { self.restoreScrollState(states); };
      restore();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { restore(); requestAnimationFrame(restore); });
      }
      if (typeof setTimeout === 'function') {
        setTimeout(restore, 0);
        setTimeout(restore, 60);
      }
    },

    /** 重渲染设置面板并在重建前后保持滚动位置（所有 save/重置/刷新路径统一走这里）。 */
    rerenderPreservingScroll: function (container, preSaved) {
      var saved = preSaved || this.captureScrollState(container);
      this.renderPanel(container);
      this.scheduleScrollRestore(saved);
    },

    /** 按 Obsidian 1.16.2 原生 SettingPage（Od）结构创建二级页对象；标题栏与返回由 app.setting.openPage 生成。 */
    createSettingPage: function (key, title) {
      var self = this;
      var rootEl = el('div', 'setting-page vertical-tab-content');
      if (rootEl.classList && rootEl.classList.add) rootEl.classList.add('eg-panel');
      var titlebarEl = el('div', 'setting-page-titlebar');
      var containerEl = el('div', 'setting-page-content');
      rootEl.appendChild(titlebarEl);
      rootEl.appendChild(containerEl);
      var page = {
        title: title || key || 'EGObsidian',
        rootEl: rootEl,
        titlebarEl: titlebarEl,
        containerEl: containerEl,
        _egPage: key,
        _egDisplayed: false,
        display: function () {
          self.renderSubpage(key, page);
          page._egDisplayed = true;
        },
        hide: function () {}
      };
      return page;
    },

    /** 原生 SettingPage.display / 页面内保存重渲染：内容写入 page.containerEl，保持 page.rootEl 滚动。 */
    renderSubpageContent: function (key, page, preSaved) {
      if (!page) return;
      var saved = preSaved || this.captureScrollState(page.rootEl);
      this.renderPanel(page.containerEl, key, page);
      this.scheduleScrollRestore(saved);
    },

    renderSubpage: function (key, page) {
      this.renderSubpageContent(key, page);
    },

    /** 打开二级页：优先交给 Obsidian 原生 app.setting.openPage（压栈/标题栏/滑动/系统返回全由原生处理）。 */
    openSubpage: function (key, title) {
      var a = app();
      if (a && a.setting && typeof a.setting.openPage === 'function') {
        var page = this.createSettingPage(key, title);
        a.setting.openPage(page);
        return page;
      }
      // 无原生 setting 环境（DOM 兜底）：简单 inline 渲染，不接管返回键。
      var host = this.panel;
      if (!host) return null;
      var fallbackPage = {
        title: title || key || 'EGObsidian',
        rootEl: host,
        titlebarEl: null,
        containerEl: host,
        _egPage: key,
        _egFallback: true,
        display: function () {},
        hide: function () {}
      };
      this._fallbackPage = fallbackPage;
      this.renderPanel(host, key, fallbackPage);
      return fallbackPage;
    },

    renderPanel: function (container, pageKey, pageObj) {
      var self = this;
      var isSubpage = !!(pageKey && pageObj);
      var scrollRoot = (pageObj && pageObj.rootEl) ? pageObj.rootEl : container;
      var _scrollState = this.captureScrollState(scrollRoot);
      if (container.classList && container.classList.add) container.classList.add('eg-panel');
      empty(container);
      var s = settings();
      var rt = runtime();
      var ps = self.panelState = self.panelState || {};
      var lq = ps.logQuery = ps.logQuery || {
        minLevel: '', targetPrefix: '', targetCustom: '', keyword: '', limit: '50', order: 'newest',
        items: [], nextCursor: null, hasMore: false, count: 0, stats: null, error: null, loaded: false, fallback: false
      };
      var knownTargets = ['', 'mcp.tool', 'mcp.diag', 'mcp.bridge', 'app', 'ui', '__custom__'];
      if (lq.targetPrefix && knownTargets.indexOf(lq.targetPrefix) < 0) {
        lq.targetCustom = lq.targetPrefix;
        lq.targetPrefix = '__custom__';
      }
      var snapshotSummaryEl = null;
      var querySummaryEl = null;
      var logMeta = null;
      var logList = null;
      var moreBtn = null;
      var exportNote = null;

      var save = function (patch, skipRender) {
        var savedScroll = self.captureScrollState(scrollRoot);
        var resp = bridge.saveSettings(patch);
        if (!resp.ok) { EgLog('error', '配置保存失败: ' + (resp.error || '')); return false; }
        if (skipRender) {
          // stepper 等不整页重绘的保存也兜底恢复滚动（移动端 WebView 可能因布局变化重置）。
          self.scheduleScrollRestore(savedScroll);
          return true;
        }
        bridge._stateCache = null; // 保存后失效缓存，重渲染以读取原生最新运行态
        if (isSubpage) {
          // 页面内保存：只重渲染当前 page.containerEl 并恢复 page.rootEl 滚动，保持当前二级页。
          self.renderSubpageContent(pageKey, pageObj, savedScroll);
        } else {
          self.rerenderPreservingScroll(container, savedScroll);
        }
        return true;
      };

      /* 原生分组：所有内容统一挂在 .setting-group > .setting-item-heading + .setting-items 下。 */
      function beginGroup(root, title) {
        var group = self.settingGroup(title);
        root.appendChild(group);
        return group._items;
      }
      function addStatus(itemsEl, text, cls) {
        var row = self.statusRow(text, cls);
        itemsEl.appendChild(row);
        return row._textEl;
      }
      function addActionRow(itemsEl, title, desc, buttons) {
        var wrap = el('div', 'eg-button-row');
        for (var bi = 0; bi < buttons.length; bi++) wrap.appendChild(buttons[bi]);
        itemsEl.appendChild(self.settingRow(title, desc, wrap));
        return wrap;
      }
      if (isSubpage && pageObj && pageObj._egFallback) {
        var fallbackNav = beginGroup(container, '导航');
        addActionRow(fallbackNav, '返回', '返回 EGObsidian 设置一级页。', [
          self.button('返回一级', function () { self._fallbackPage = null; self.renderPanel(container); })
        ]);
      }

      function effectiveAddrs() {
        if (Array.isArray(rt.effectiveAddrs) && rt.effectiveAddrs.length) return rt.effectiveAddrs.slice();
        var port = rt.effectivePort || rt.port || s.mcp.port || 27125;
        var list = (s.mcp.bindAddresses && s.mcp.bindAddresses.length ? s.mcp.bindAddresses : ['127.0.0.1']).slice();
        return list.map(function (ip) { return ip + ':' + port; });
      }

      /* EGM 0.7.0：只用单一多选具体 IPv4 列表；127.0.0.1 只是普通一项，可勾选/取消（至少保留一个）。 */
      var collectCandidateItems = function () {
        var cand = bridge.getNetworkCandidates();
        var raw = (cand && Array.isArray(cand.items)) ? cand.items : [];
        var seenIp = {};
        var loopItem = null;
        var rest = [];
        for (var ci = 0; ci < raw.length; ci++) {
          var it = raw[ci];
          var ip = it && it.ip ? String(it.ip).trim() : '';
          if (!ip || !isValidBindIpv4(ip) || seenIp[ip]) continue;
          seenIp[ip] = true;
          if (ip === '127.0.0.1') loopItem = it;
          else rest.push(it);
        }
        if (!loopItem) loopItem = { ip: '127.0.0.1', family: 'IPv4', iface: 'lo', label: '本机回环' };
        return [loopItem].concat(rest);
      };
      var selectedAddresses = function () {
        var cur = settings().mcp.bindAddresses;
        if (!Array.isArray(cur)) return ['127.0.0.1'];
        var out = [];
        for (var i = 0; i < cur.length; i++) {
          var ip = cur[i] == null ? '' : String(cur[i]).trim();
          if (ip && isValidBindIpv4(ip) && out.indexOf(ip) < 0) out.push(ip);
        }
        return out.length ? out : ['127.0.0.1'];
      };

      var intervalValue = parseInt(s.webdav.intervalSec, 10);
      if (isNaN(intervalValue) || intervalValue < 20) intervalValue = 300;
      var intervalOpts = [
        { value: '30', label: '30 秒' },
        { value: '60', label: '1 分钟' },
        { value: '300', label: '5 分钟' },
        { value: '900', label: '15 分钟' },
        { value: '1800', label: '30 分钟' },
        { value: '3600', label: '1 小时' }
      ];
      function intervalLabel(n) {
        for (var ii = 0; ii < intervalOpts.length; ii++) if (String(n) === intervalOpts[ii].value) return intervalOpts[ii].label;
        return n + ' 秒';
      }

      /* ---- 日志查询/导出共享逻辑（一级只显示摘要，二级页显示明细） ---- */
      function updateQuerySummary() {
        if (querySummaryEl) querySummaryEl.textContent = '共 ' + (lq.count || 0) + ' 条 / 最近查询';
      }

      function buildLogReq(cursor) {
        var req = { limit: parseInt(lq.limit, 10) || 50, order: lq.order };
        if (lq.minLevel) req.minLevel = lq.minLevel;
        var tp = lq.targetPrefix === '__custom__' ? lq.targetCustom.trim() : lq.targetPrefix;
        if (tp) req.targetPrefix = tp;
        if (lq.keyword && lq.keyword.trim()) req.keyword = lq.keyword.trim();
        if (cursor != null) req.cursor = cursor;
        return req;
      }

      function applyLogResult(resp, append) {
        if (!resp) {
          lq.error = '原生桥不可用或返回格式异常（EGLC_UNAVAILABLE）；以下为本地 JS 缓冲。';
          lq.items = append ? lq.items : logBuffer.slice(-100);
          lq.hasMore = false; lq.count = lq.items.length; lq.stats = null; lq.fallback = true;
          return;
        }
        if (resp.ok === false) {
          lq.error = resp.error || '日志查询失败';
          lq.items = append ? lq.items : [];
          lq.hasMore = false; lq.count = 0; lq.stats = null; lq.fallback = false;
          return;
        }
        var items = resp.items || resp.logs || [];
        lq.items = append ? lq.items.concat(items) : items;
        lq.nextCursor = resp.nextCursor != null ? resp.nextCursor : null;
        lq.hasMore = !!resp.hasMore;
        lq.count = typeof resp.count === 'number' ? resp.count : items.length;
        lq.stats = resp.stats || null;
        lq.error = null; lq.fallback = false;
      }

      function renderLogPanel() {
        updateQuerySummary();
        if (!logList) return;
        empty(logList);
        logMeta.classList.remove('eg-log-error');
        var metaParts = [];
        if (lq.error) {
          logMeta.textContent = lq.error;
          logMeta.classList.add('eg-log-error');
        } else {
          metaParts.push('共 ' + lq.count + ' 条');
          if (lq.stats) {
            if (lq.stats.records != null) metaParts.push('records=' + lq.stats.records);
            if (lq.stats.bytes != null) metaParts.push(formatSize(lq.stats.bytes));
            if (lq.stats.segments != null) metaParts.push('segments=' + lq.stats.segments);
            if (lq.stats.dropped != null) metaParts.push('dropped=' + lq.stats.dropped);
          }
          if (lq.hasMore) metaParts.push('还有更多可加载');
          if (lq.fallback) metaParts.push('本地缓冲（原生 EGLC 不可用）');
          logMeta.textContent = metaParts.join(' · ');
        }
        for (var i = 0; i < lq.items.length; i++) {
          (function (x) {
            var row = el('div', 'eg-log-row');
            row.appendChild(el('span', 'eg-log-ts', String(x.ts || x.timestamp || x.time || '')));
            row.appendChild(el('span', 'eg-log-level', String(x.level || '')));
            row.appendChild(el('span', 'eg-log-target', String(x.target || x.targetPrefix || '')));
            row.appendChild(el('span', 'eg-log-msg', String(x.message || x.msg || '')));
            var fields = x.fields || x.data;
            if (fields) {
              var fText = typeof fields === 'string' ? fields : safeJsonStringify(fields);
              if (fText && fText !== '{}') row.appendChild(el('span', 'eg-log-target', fText));
            }
            logList.appendChild(row);
          })(lq.items[i]);
        }
        if (!lq.items.length && !lq.error) logList.appendChild(self.noteLine('暂无日志'));
        if (moreBtn) {
          moreBtn.disabled = !lq.hasMore;
          moreBtn.classList.toggle('eg-disabled', !lq.hasMore);
        }
      }

      function runLogQuery(append) {
        var resp = bridge.queryLogs(buildLogReq(append ? lq.nextCursor : null));
        applyLogResult(resp, !!append);
        renderLogPanel();
      }

      function exportLogs() {
        // 导出全部匹配记录（不受页面分页 limit 限制），按时间升序写 JSONL。
        var req = buildLogReq(null);
        delete req.limit;
        delete req.cursor;
        req.order = 'oldest';
        var resp = bridge.exportLogs(req);
        if (!exportNote) return;
        if (resp && resp.ok) {
          exportNote.textContent = '已导出 ' + (resp.count != null ? resp.count : lq.count) + ' 条日志 → ' + (resp.path || '');
          exportNote.classList.remove('eg-log-error');
        } else {
          exportNote.textContent = '导出失败：' + ((resp && resp.error) || '未知');
          exportNote.classList.add('eg-log-error');
        }
      }

      /* ---- 快照列表共享逻辑：一级摘要 + 二级列表/恢复 ---- */
      function refreshSnapshots(snapList, setStatus) {
        var setMsg = function (m) { if (typeof setStatus === 'function') setStatus(m); };
        return Tools.backup_list_snapshots().then(function (r) {
          var list = (r.result && r.result.snapshots) || [];
          ps.snapshotCount = list.length;
          if (snapshotSummaryEl) snapshotSummaryEl.textContent = list.length + ' 个快照 / 查看快照';
          if (!snapList) return;
          empty(snapList);
          if (!list.length) { snapList.appendChild(self.statusRow('暂无快照')); return; }
          list.forEach(function (snap) {
            var row = el('div', 'setting-item eg-snapshot-row');
            var info = el('div', 'setting-item-info');
            info.appendChild(el('div', 'setting-item-name', snap.id));
            info.appendChild(el('div', 'setting-item-description',
              (snap.ts || '') + ' · ' + snap.entryCount + ' 个文件 · ' + formatSize(snap.size)));
            var ctl = el('div', 'setting-item-control');
            var restoreBtn = self.button('恢复', function () {
              var ok = typeof window.confirm !== 'function' ||
                window.confirm('确认恢复快照 ' + snap.id + '？\n恢复前会自动生成 pre-restore 快照，本地新改动会另存冲突副本。');
              if (!ok) return;
              setMsg('恢复中…');
              Tools.webdav_restore({ snapshotId: snap.id }).then(function (rr) {
                var res = rr.result || {};
                setMsg('恢复完成：写回 ' + res.restored + '，冲突 ' + res.conflicts + '，回收 ' + res.trashed);
                refreshSnapshots(snapList, setStatus);
              }).catch(function (e) { setMsg('恢复失败：' + e.message); });
            });
            ctl.appendChild(restoreBtn);
            row.appendChild(info); row.appendChild(ctl);
            snapList.appendChild(row);
          });
        }).catch(function (e) { setMsg('快照列表失败：' + e.message); });
      }

      /* ======================= 一级页：概览 + 二级入口 ======================= */
      function renderPrimary() {
        var mcpGroup = beginGroup(container, 'MCP 服务');
        mcpGroup.appendChild(self.settingRow('启用 MCP 服务', '在 Obsidian 进程内启动 Streamable HTTP 服务（原生侧负责端口监听与鉴权）。',
          self.toggle(s.mcp.enabled, function (v) { save({ mcp: { enabled: v } }); })));

        var portValue = parseInt(s.mcp.port, 10);
        if (isNaN(portValue) || portValue < 1024 || portValue > 65535) portValue = 27125;
        mcpGroup.appendChild(self.subpageEntry('端口',
          '1024–65535；用 − / + 步进（支持长按连点），端口冲突由原生侧顺延。',
          String(portValue), function () { self.openSubpage('mcp.port', '端口'); }));

        var selectedNow = selectedAddresses();
        mcpGroup.appendChild(self.subpageEntry('监听网卡',
          '选择 EGM 0.7.0 监听的具体 IPv4 地址；127.0.0.1 为普通可选项。',
          '已选 ' + selectedNow.length + ' 个地址', function () { self.openSubpage('mcp.network', '监听网卡'); }));

        var toolOn = [!!s.mcp.toolRead, !!s.mcp.toolWrite, !!s.mcp.toolDelete];
        var toolsSummary = toolOn[0] && toolOn[1] && toolOn[2] ? '读/写/删 已开'
          : (toolOn[0] || toolOn[1] || toolOn[2] ? '读/写/删 部分开启' : '读/写/删 已关');
        mcpGroup.appendChild(self.subpageEntry('工具权限',
          '控制 MCP 读 / 写 / 删除工具与写活动文件前先保存。',
          toolsSummary, function () { self.openSubpage('mcp.tools', '工具权限'); }));

        var mcpStatus = addStatus(mcpGroup, '');
        mcpStatus.textContent = 'MCP 状态：' + (rt.mcpStatus || '未知') + ' · 端点：' + effectiveAddrs().join(', ') +
          (rt.tokenMask ? ' · Token：' + rt.tokenMask : '');
        if (rt.lastError) mcpStatus.textContent += ' · 错误：' + rt.lastError;
        var resetBtn = self.button('重置 Token', function (btn) {
          if (!btn._resetConfirming) {
            btn._resetConfirming = true;
            btn.textContent = '确认重置';
            btn.classList.add('eg-warn-btn');
            btn._resetTimer = setTimeout(function () {
              btn._resetConfirming = false;
              btn.textContent = '重置 Token';
              btn.classList.remove('eg-warn-btn');
            }, 4000);
            return;
          }
          if (btn._resetTimer) clearTimeout(btn._resetTimer);
          btn._resetConfirming = false;
          btn.textContent = '重置 Token';
          btn.classList.remove('eg-warn-btn');
          var r = bridge.resetToken();
          if (r.ok) { bridge._stateCache = null; self.rerenderPreservingScroll(container); }
          else mcpStatus.textContent = '重置失败：' + (r.error || '未知');
        });
        addActionRow(mcpGroup, '快捷操作', '复制 AI 客户端配置 / Authorization，或重置 Token（4 秒两步确认）。', [
          self.button('复制 AI 客户端配置', function () {
            var r = bridge.copyAiConfig();
            mcpStatus.textContent = r.ok ? '已复制 AI 客户端配置' : ('复制失败：' + (r.error || '未知'));
          }),
          self.button('复制 Authorization', function () {
            var r = bridge.copyAuthorization();
            mcpStatus.textContent = r.ok ? '已复制 Authorization' : ('复制失败：' + (r.error || '未知'));
          }),
          resetBtn
        ]);

        /* ---- WebDAV 概览 ---- */
        var davGroup = beginGroup(container, 'WebDAV 云端备份');
        davGroup.appendChild(self.settingRow('自动备份', 'Obsidian 在前台可见时按间隔备份；退后台 / 锁屏停止。',
          self.toggle(s.webdav.enabledAuto, function (v) { save({ webdav: { enabledAuto: v } }); })));
        var davConfigured = !!(s.webdav.url && String(s.webdav.url).trim());
        davGroup.appendChild(self.subpageEntry('连接配置',
          '服务器地址、账号、密码（可显隐）与远端目录；配置后可测试连接。',
          davConfigured ? '已配置' : '未配置', function () { self.openSubpage('webdav.connection', '连接配置'); }));
        davGroup.appendChild(self.subpageEntry('备份间隔',
          '点选自动备份间隔；下限 20 秒。',
          intervalLabel(intervalValue), function () { self.openSubpage('webdav.interval', '备份间隔'); }));

        var excludeStatePrimary = parseExcludesState(s.webdav.excludes);
        var excludedCount = 0;
        for (var ek in excludeStatePrimary.selected) {
          if (Object.prototype.hasOwnProperty.call(excludeStatePrimary.selected, ek) && excludeStatePrimary.selected[ek]) excludedCount++;
        }
        excludedCount += excludeStatePrimary.custom.length;
        davGroup.appendChild(self.subpageEntry('排除项',
          '开启的项不参与备份；旧自定义规则默认折叠保留，不会静默丢失。',
          '已排除 ' + excludedCount + ' 项', function () { self.openSubpage('webdav.excludes', '排除项'); }));

        var snapEntry = self.subpageEntry('快照列表',
          '查看备份快照并恢复（恢复前自动生成 pre-restore 快照）。',
          ps.snapshotCount != null ? ps.snapshotCount + ' 个快照 / 查看快照' : '查看快照',
          function () { self.openSubpage('webdav.snapshots', '快照列表'); });
        snapshotSummaryEl = snapEntry._summaryEl;
        davGroup.appendChild(snapEntry);

        var davStatus = addStatus(davGroup, '备份状态：' + (engine.state.lastBackupAt ? '最近 ' + engine.state.lastBackupAt : '尚未备份'));
        addActionRow(davGroup, '备份操作', '立即备份或刷新快照列表。', [
          self.button('立即备份', function () {
            davStatus.textContent = '备份中…';
            Tools.backup_now({}).then(function (r) {
              davStatus.textContent = '备份完成：快照 ' + r.result.snapshotId;
              refreshSnapshots(null, function (msg) { davStatus.textContent = msg; });
            }).catch(function (e) { davStatus.textContent = '备份失败：' + e.message; });
          }, true),
          self.button('刷新快照列表', function () {
            refreshSnapshots(null, function (msg) { davStatus.textContent = msg; });
          })
        ]);
        if (!ps.snapshotsLoaded && Tools && typeof Tools.backup_list_snapshots === 'function') {
          ps.snapshotsLoaded = true;
          refreshSnapshots(null, null);
        }

        /* ---- 官方远端 ---- */
        var officialGroup = beginGroup(container, '官方远端');
        officialGroup.appendChild(self.settingRow('隐藏官方同步 / 发布入口', 'UI 层隐藏账户、Sync、Publish 相关入口（不删除官方代码）。',
          self.toggle(s.official.hideEntries, function (v) { save({ official: { hideEntries: v } }); })));
        officialGroup.appendChild(self.settingRow('拦截官方远端域名', 'JS 层拦截 *.obsidian.md（保留 releases/community/help/forum 放行）。',
          self.toggle(s.official.blockDomains, function (v) { save({ official: { blockDomains: v } }); })));
        officialGroup.appendChild(self.settingRow('禁用 Sync / Publish 核心插件', '写入 core-plugins.json：sync=false、publish=false。',
          self.toggle(s.official.disableCoreSync, function (v) { save({ official: { disableCoreSync: v } }); })));

        /* ---- 日志概览 ---- */
        var logGroup = beginGroup(container, '日志');
        logGroup.appendChild(self.settingRow('启用日志', '关闭后原生 EGLC 不再接收本模块日志。',
          self.toggle(s.logging.enabled, function (v) { save({ logging: { enabled: v, level: s.logging.level } }); })));
        logGroup.appendChild(self.subpageEntry('最低记录级别',
          '低于该级别的日志不落盘。',
          String(s.logging.level || 'info'), function () { self.openSubpage('log.level', '最低记录级别'); }));
        var queryEntry = self.subpageEntry('日志查询与导出',
          '按级别 / target / 每页 / 排序筛选，关键字搜索，导出 JSONL。',
          '共 ' + (lq.count || 0) + ' 条 / 最近查询', function () { self.openSubpage('log.query', '日志查询与导出'); });
        querySummaryEl = queryEntry._summaryEl;
        logGroup.appendChild(queryEntry);
      }

      /* ======================= 二级页 ======================= */
      function renderMcpPortSubpage() {
        var content = container;
        var group = beginGroup(content, '端口');
        var portValue = parseInt(s.mcp.port, 10);
        if (isNaN(portValue) || portValue < 1024 || portValue > 65535) portValue = 27125;
        group.appendChild(self.settingRow('端口', '1024–65535；用 − / + 步进（支持长按连点），端口冲突由原生侧顺延。',
          self.stepper(portValue, { min: 1024, max: 65535, step: 1, largeStep: 100, 'default': 27125 }, function (nv) {
            save({ mcp: { port: nv } }, true);
          })));
        var commonPorts = [27125, 27126, 8765, 8080, 3000];
        var portOpts = commonPorts.map(function (p) { return { value: String(p), label: String(p) }; });
        group.appendChild(self.settingRow('常用端口', '点选快速切换；可继续用上方步进微调。',
          self.chips(String(portValue), portOpts, function (v) { save({ mcp: { port: parseInt(v, 10) } }); }, { appendCurrent: true })));
        addStatus(group, '端口范围 1024–65535；首选端口被占用时原生侧在邻近候选端口内自动顺延，并在 MCP 状态中显示实际端口。');
      }

      function renderMcpNetworkSubpage() {
        var content = container;
        var group = beginGroup(content, '监听网卡');
        addStatus(group, 'EGM 0.7.0 只监听勾选的具体 IPv4；127.0.0.1 与其它网卡同为普通可选项。未勾选的地址不会开放端口；至少保留一个地址（清空或全部离线时回退 127.0.0.1）。');
        var ipBox = el('div', 'eg-toggle-grid');
        var refreshIps = function () {
          empty(ipBox);
          var items = collectCandidateItems();
          var onlineIps = {};
          for (var ci = 0; ci < items.length; ci++) onlineIps[items[ci].ip] = items[ci];
          var selected = selectedAddresses();
          var toggleIp = function (ip, checked) {
            var cur = selectedAddresses();
            var idx = cur.indexOf(ip);
            if (checked && idx < 0) cur.push(ip);
            if (!checked && idx >= 0) cur.splice(idx, 1);
            // 不自动叠加回环；仅当用户取消掉最后一个地址时回退 127.0.0.1，永不把空列表传给 SDK。
            if (!cur.length) cur = ['127.0.0.1'];
            save({ mcp: { bindAddresses: cur } });
          };
          for (var ii = 0; ii < items.length; ii++) {
            (function (it) {
              var ip = String(it.ip);
              var isLoop = ip === '127.0.0.1';
              var meta = isLoop ? '本机回环 · 普通可选项（可勾选/取消）'
                : [it.label || '', it.iface || ''].filter(Boolean).join(' · ');
              ipBox.appendChild(self.settingRow(isLoop ? '127.0.0.1 · 本机回环' : ip, meta || '具体 IPv4 网卡',
                self.toggle(selected.indexOf(ip) >= 0, function (v) { toggleIp(ip, v); })));
            })(items[ii]);
          }
          var offlineCount = 0;
          for (var si = 0; si < selected.length; si++) {
            (function (ip) {
              if (onlineIps[ip]) return;
              offlineCount++;
              ipBox.appendChild(self.settingRow(ip, '当前离线，保留已选；上线前不会监听',
                self.toggle(true, function (v) { toggleIp(ip, v); })));
            })(selected[si]);
          }
          if (items.length <= 1 && !offlineCount) {
            ipBox.appendChild(self.statusRow('未发现其他可用 IPv4 网卡；当前仅提供 127.0.0.1 本机回环，可点下方刷新重试。'));
          }
        };
        refreshIps();
        group.appendChild(ipBox);
        var netRow = el('div', 'eg-button-row');
        netRow.appendChild(self.button('全选', function () {
          var cur = selectedAddresses();
          var items = collectCandidateItems();
          for (var i = 0; i < items.length; i++) {
            var ip = String(items[i].ip);
            if (isValidBindIpv4(ip) && cur.indexOf(ip) < 0) cur.push(ip);
          }
          if (!cur.length) cur = ['127.0.0.1'];
          save({ mcp: { bindAddresses: cur } });
        }));
        netRow.appendChild(self.button('清空', function () {
          // 清空后至少保留一个地址：回退 127.0.0.1（不向 SDK 传空列表）。
          save({ mcp: { bindAddresses: ['127.0.0.1'] } });
        }));
        netRow.appendChild(self.button('刷新网卡', function () {
          var savedScroll = self.captureScrollState(scrollRoot);
          bridge._stateCache = null;
          bridge.getState();
          refreshIps();
          self.scheduleScrollRestore(savedScroll);
        }));
        group.appendChild(self.settingRow('监听操作', '全选 / 清空（回退 127.0.0.1）/ 刷新网卡。', netRow));
      }

      function renderMcpToolsSubpage() {
        var content = container;
        var group = beginGroup(content, '工具权限');
        group.appendChild(self.settingRow('读工具', '允许 MCP 读取 vault 内容。',
          self.toggle(s.mcp.toolRead, function (v) { save({ mcp: { toolRead: v } }); })));
        group.appendChild(self.settingRow('写工具', '允许 MCP 新建 / 覆盖 / 追加笔记。',
          self.toggle(s.mcp.toolWrite, function (v) { save({ mcp: { toolWrite: v } }); })));
        group.appendChild(self.settingRow('删除工具', '允许 MCP 删除文件（进 .trash/eg-obsidian 回收站，可恢复）。',
          self.toggle(s.mcp.toolDelete, function (v) { save({ mcp: { toolDelete: v } }); })));
        group.appendChild(self.settingRow('写活动文件前先保存', '目标笔记在编辑器中有未保存改动时，先触发保存再写入；关闭则直接拒绝。',
          self.toggle(s.mcp.autoSaveActive, function (v) { save({ mcp: { autoSaveActive: v } }); })));
      }

      function renderWebdavConnectionSubpage() {
        var content = container;
        var group = beginGroup(content, '连接配置');
        group.appendChild(self.settingRow('服务器地址', 'https:// 开头；坚果云 / Nextcloud / 123 云盘 / 自建均可。',
          self.textInput(s.webdav.url, 'https://dav.example.com/dav/', function (v) { save({ webdav: { url: v } }); })));
        group.appendChild(self.settingRow('账号', 'WebDAV 用户名 / 邮箱。',
          self.textInput(s.webdav.username, '', function (v) { save({ webdav: { username: v } }); })));
        group.appendChild(self.settingRow('密码 / 应用密码', '仅存原生私有配置，不进入 vault 与备份。',
          self.passwordField(s.webdav.password, '', function (v) { save({ webdav: { password: v } }); })));
        group.appendChild(self.settingRow('远端目录', '相对于服务器根路径的目录，逐级自动创建。',
          self.textInput(s.webdav.remoteDir, 'eg-obsidian', function (v) { save({ webdav: { remoteDir: v } }); })));
        var connStatus = addStatus(group, '');
        addActionRow(group, '连接测试', '使用当前服务器地址与账号测试 WebDAV 连接。', [
          self.button('测试连接', function () {
            connStatus.textContent = '测试中…';
            Tools.webdav_test().then(function (r) {
              connStatus.textContent = '连接结果：' + (r.result && r.result.message || r.error || '未知');
            }).catch(function (e) { connStatus.textContent = '连接失败：' + e.message; });
          })
        ]);
      }

      function renderWebdavIntervalSubpage() {
        var content = container;
        var group = beginGroup(content, '备份间隔');
        group.appendChild(self.settingRow('自动备份间隔', '点选间隔；下限 20 秒。',
          self.chips(String(intervalValue), intervalOpts, function (v) {
            var n = parseInt(v, 10);
            if (n >= 20) save({ webdav: { intervalSec: n } });
          }, { appendCurrent: true })));
        addStatus(group, 'Obsidian 在前台可见时按该间隔自动备份；退后台或锁屏时停止。');
      }

      function renderWebdavExcludesSubpage() {
        var content = container;
        var group = beginGroup(content, '排除项（开启的项不备份）');
        addStatus(group, '开启开关的项不参与备份；关闭后该项会被备份。修改立即保存。');
        var excludeState = parseExcludesState(s.webdav.excludes);
        for (var ep = 0; ep < EXCLUDE_PRESETS.length; ep++) {
          (function (preset) {
            var checked = !!excludeState.selected[preset.pattern];
            group.appendChild(self.settingRow(preset.name, preset.pattern + ' · ' + preset.desc + ' · 开启的项不备份',
              self.toggle(checked, function (v) {
                var cur = parseExcludesState(settings().webdav.excludes);
                var sel = {};
                for (var key in cur.selected) if (Object.prototype.hasOwnProperty.call(cur.selected, key)) sel[key] = cur.selected[key];
                sel[preset.pattern] = v;
                save({ webdav: { excludes: composeExcludes(sel, cur.custom) } });
              })));
          })(EXCLUDE_PRESETS[ep]);
        }
        if (excludeState.custom.length) {
          var customBox = el('div', 'eg-custom-rules');
          customBox.style.display = 'none';
          for (var cr = 0; cr < excludeState.custom.length; cr++) {
            (function (rule) {
              var ruleRow = el('div', 'eg-custom-rule');
              ruleRow.appendChild(el('span', 'eg-custom-rule-text', rule));
              ruleRow.appendChild(self.button('移除', function () {
                var cur = parseExcludesState(settings().webdav.excludes);
                var rest = cur.custom.filter(function (x) { return x !== rule; });
                save({ webdav: { excludes: composeExcludes(cur.selected, rest) } });
              }));
              customBox.appendChild(ruleRow);
            })(excludeState.custom[cr]);
          }
          var toggleCustomBtn = self.button('展开 / 收起', function () {
            customBox.style.display = customBox.style.display === 'none' ? 'block' : 'none';
          });
          group.appendChild(self.settingRow('保留的自定义规则 ' + excludeState.custom.length + ' 条',
            '旧 excludes 中不在预设内的规则；默认隐藏，不会静默丢失。', toggleCustomBtn));
          group.appendChild(customBox);
        }
      }

      function renderWebdavSnapshotsSubpage() {
        var content = container;
        var infoGroup = beginGroup(content, '快照操作');
        addStatus(infoGroup, '恢复前会自动生成 pre-restore 快照；本地新改动会另存冲突副本，不会自动合并。');
        var snapStatus = addStatus(infoGroup, '');
        addActionRow(infoGroup, '刷新快照', '重新读取服务器与本地可用快照。', [
          self.button('刷新快照列表', function () {
            snapStatus.textContent = '刷新中…';
            refreshSnapshots(snapList, function (m) { snapStatus.textContent = m; }).then(function () {
              if (snapStatus.textContent === '刷新中…') snapStatus.textContent = '';
            });
          })
        ]);
        var snapList = beginGroup(content, '备份快照');
        snapList.classList.add('eg-snapshot-list');
        refreshSnapshots(snapList, function (m) { snapStatus.textContent = m; });
      }

      function renderLogLevelSubpage() {
        var content = container;
        var group = beginGroup(content, '最低记录级别');
        group.appendChild(self.settingRow('最低记录级别', '低于该级别的日志不落盘。',
          self.chips(s.logging.level, LOG_LEVEL_NAMES.map(function (n) { return { value: n, label: n }; }),
            function (v) { save({ logging: { enabled: s.logging.enabled, level: v } }); }, { appendCurrent: true })));
        addStatus(group, '级别顺序：trace < debug < info < warn < error < fatal。');
      }

      function renderLogQuerySubpage() {
        var content = container;
        var group = beginGroup(content, '日志筛选');
        addStatus(group, '筛选条件用 chips 点选（选中态高亮）；关键字保留输入。');
        var levelOpts = [{ value: '', label: '全部' }].concat(LOG_LEVEL_NAMES.map(function (n) { return { value: n, label: n }; }));
        group.appendChild(self.settingRow('日志级别筛选', '只查看选中的日志级别；点选后自动重新查询。',
          self.chips(lq.minLevel, levelOpts, function (v) { lq.minLevel = v; runLogQuery(false); }, { appendCurrent: true })));

        var customTargetInput = self.textInput(lq.targetCustom, '自定义 target 前缀，如 mcp.tool');
        customTargetInput.addEventListener('change', function () { lq.targetCustom = customTargetInput.value; });
        var customTargetRow = self.settingRow('自定义 target 前缀', '仅在 target 选择「自定义」时生效。', customTargetInput);
        customTargetRow.style.display = lq.targetPrefix === '__custom__' ? '' : 'none';

        group.appendChild(self.settingRow('target 列表', '按模块 / 工具 target 前缀筛选；选「自定义」才展开前缀输入。',
          self.chips(lq.targetPrefix, [
            { value: '', label: '全部' },
            { value: 'mcp.tool', label: 'mcp.tool' },
            { value: 'mcp.diag', label: 'mcp.diag' },
            { value: 'mcp.bridge', label: 'mcp.bridge' },
            { value: 'app', label: 'app' },
            { value: 'ui', label: 'ui' },
            { value: '__custom__', label: '自定义' }
          ], function (v) {
            lq.targetPrefix = v;
            customTargetRow.style.display = v === '__custom__' ? '' : 'none';
            runLogQuery(false);
          }, { appendCurrent: false })));
        group.appendChild(customTargetRow);

        group.appendChild(self.settingRow('关键字', '保留文本搜索（必需）。',
          self.textInput(lq.keyword, '搜索关键字', function (v) { lq.keyword = v; })));
        group.appendChild(self.settingRow('每页条数', '查询结果分页大小。',
          self.chips(lq.limit, [
            { value: '50', label: '50 条' }, { value: '100', label: '100 条' }, { value: '200', label: '200 条' }
          ], function (v) { lq.limit = v; runLogQuery(false); }, { appendCurrent: true })));
        group.appendChild(self.settingRow('排序', '时间顺序。',
          self.chips(lq.order, [
            { value: 'newest', label: '最新优先' }, { value: 'oldest', label: '最早优先' }
          ], function (v) { lq.order = v; runLogQuery(false); }, { appendCurrent: true })));

        moreBtn = self.button('加载更多', function () { runLogQuery(true); });
        exportNote = addStatus(group, '');
        addActionRow(group, '日志操作', '查询当前筛选条件、加载更多或导出全部匹配日志。', [
          self.button('查询', function () { runLogQuery(false); }, true),
          moreBtn,
          self.button('导出 JSONL', function () { exportLogs(); })
        ]);

        var resultGroup = beginGroup(content, '日志结果');
        logMeta = addStatus(resultGroup, '');
        logList = el('div', 'eg-log-list');
        resultGroup.appendChild(logList);
      }

      var subpages = {
        'mcp.port': renderMcpPortSubpage,
        'mcp.network': renderMcpNetworkSubpage,
        'mcp.tools': renderMcpToolsSubpage,
        'webdav.connection': renderWebdavConnectionSubpage,
        'webdav.interval': renderWebdavIntervalSubpage,
        'webdav.excludes': renderWebdavExcludesSubpage,
        'webdav.snapshots': renderWebdavSnapshotsSubpage,
        'log.level': renderLogLevelSubpage,
        'log.query': renderLogQuerySubpage
      };
      if (isSubpage && subpages[pageKey]) {
        subpages[pageKey]();
      } else {
        renderPrimary();
      }

      if (!lq.loaded) { lq.loaded = true; runLogQuery(false); } else { renderLogPanel(); }
      self.scheduleScrollRestore(_scrollState);
    }
  };

  /* ---------------------------------------------------------------------------
   * 14. 首启引导页注入（DOM 失败降级：不阻断建库）
   * ------------------------------------------------------------------------ */

  var onboarding = {
    observer: null,
    patched: false,

    start: function () {
      var self = this;
      var MO = window.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (!MO) { EgLog('warn', 'MutationObserver 不可用，引导页注入跳过'); return; }
      this.observer = new MO(function () { self.tryPatch(); });
      this.observer.observe(document.body, { childList: true, subtree: true });
      this.tryPatch();
    },

    /** 识别同步引导页：含「Continue without sync」与「Set up sync」两个按钮的屏幕。 */
    detectSyncScreen: function () {
      var screens = document.querySelectorAll('.mobile-onboarding-screen, .mobile-onboarding-page');
      for (var i = 0; i < screens.length; i++) {
        var text = screens[i].textContent || '';
        if (/Continue without sync|optionSkip/i.test(text) && /Set up sync|optionSetupSync/i.test(text)) return screens[i];
      }
      return null;
    },

    tryPatch: function () {
      if (this.patched) return;
      var screen = this.detectSyncScreen();
      if (!screen) return;
      this.patched = true;
      var self = this;

      var card = el('div', 'eg-onboarding-card');
      var title = el('div', 'setting-item-name', 'EG 云端备份（WebDAV）');
      var desc = el('div', 'setting-item-description', '不依赖 Obsidian 官方服务器；配置后可在打开库后自动备份到你自己的 WebDAV。');
      var row = el('div', 'eg-button-row');
      var cfgBtn = el('button', 'button mod-cta', '配置云端备份');
      var laterBtn = el('button', 'button', '稍后再说');
      row.appendChild(cfgBtn); row.appendChild(laterBtn);
      card.appendChild(title); card.appendChild(desc); card.appendChild(row);

      var form = screen.querySelector('form#form') || screen;
      form.insertBefore(card, form.firstChild);

      cfgBtn.addEventListener('click', function () { self.openOverlay(); });
      laterBtn.addEventListener('click', function () {
        // 走原「Continue without sync」按钮，不自行建库。
        var btns = screen.querySelectorAll('button, .button-container *');
        for (var i = 0; i < btns.length; i++) {
          if (/Continue without sync|optionSkip/i.test(btns[i].textContent || '')) { btns[i].click(); break; }
        }
      });
      EgLog('info', '引导页已注入 EG 云端备份入口');
    },

    openOverlay: function () {
      var self = this;
      var existing = document.getElementById('eg-onboarding-overlay');
      if (existing) { existing.style.display = 'flex'; return; }
      var mask = el('div', 'eg-overlay-mask');
      mask.id = 'eg-onboarding-overlay';
      var panel = el('div', 'eg-overlay');
      panel.appendChild(el('div', 'setting-item-name', '配置 WebDAV 云端备份'));
      panel.appendChild(el('div', 'setting-item-description', '凭据仅保存在本机原生配置；打开库后可立即做首次备份。'));

      var s = settings();
      var url = ui.textInput(s.webdav.url, 'https://dav.example.com/dav/');
      var user = ui.textInput(s.webdav.username, '账号');
      var passField = ui.passwordField(s.webdav.password, '密码 / 应用密码');
      var pass = passField._input;
      var dir = ui.textInput(s.webdav.remoteDir, 'eg-obsidian');
      var status = el('div', 'eg-status-line', '');
      var row = el('div', 'eg-button-row');

      var testBtn = ui.button('测试连接', function () {
        bridge.saveSettings({ webdav: { url: url.value, username: user.value, 'password': pass.value, remoteDir: dir.value } });
        Tools.webdav_test().then(function (r) {
          status.textContent = '连接成功：' + (r.result && r.result.message || '');
        }).catch(function (e) { status.textContent = '连接失败：' + e.message; });
      });
      var doneBtn = ui.button('保存并继续', function () {
        bridge.saveSettings({
          webdav: { url: url.value, username: user.value, 'password': pass.value, remoteDir: dir.value },
          pendingFirstBackup: true
        });
        mask.style.display = 'none';
        // 触发原「Continue without sync」继续建库。
        var btns = document.querySelectorAll('.mobile-onboarding-screen button, .mobile-onboarding-screen .button-container *');
        for (var i = 0; i < btns.length; i++) {
          if (/Continue without sync|optionSkip/i.test(btns[i].textContent || '')) { btns[i].click(); break; }
        }
      }, true);
      var closeBtn = ui.button('取消', function () { mask.style.display = 'none'; });
      row.appendChild(testBtn); row.appendChild(doneBtn); row.appendChild(closeBtn);

      [url, user, pass, dir].forEach(function (n) { panel.appendChild(n); panel.appendChild(el('div', 'eg-status-line', '')); });
      panel.appendChild(status); panel.appendChild(row);
      mask.appendChild(panel);
      document.body.appendChild(mask);
    }
  };

  /* ---------------------------------------------------------------------------
   * 15. 官方远端：CSS 隐藏 + fetch / WebSocket 拦截 + 禁用核心插件
   * ------------------------------------------------------------------------ */

  var official = {
    fetchPatched: false,
    wsPatched: false,

    hostAllowed: function (hostname) {
      if (!hostname) return true;
      for (var i = 0; i < OFFICIAL_ALLOWLIST.length; i++) if (hostname === OFFICIAL_ALLOWLIST[i] || hostname.endsWith('.' + OFFICIAL_ALLOWLIST[i])) return true;
      // 用户自己的 WebDAV 域放行。
      var davUrl = settings().webdav.url;
      if (davUrl) { try { if (hostname === new URL(davUrl).hostname) return true; } catch (e) { /* ignore */ } }
      if (hostname === 'github.com' || hostname === 'raw.githubusercontent.com' || hostname === 'objects.githubusercontent.com') return true;
      return !hostname.endsWith(OFFICIAL_BLOCK_SUFFIX);
    },

    patchNetwork: function () {
      var self = this;
      if (settings().official.blockDomains && !this.fetchPatched && typeof window.fetch === 'function') {
        var origFetch = window.fetch;
        window.fetch = function (input, init) {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          var host = '';
          try { host = new URL(url, window.location.href).hostname; } catch (e) { /* ignore */ }
          if (!self.hostAllowed(host)) {
            EgLog('info', '拦截官方远端请求: ' + host);
            return Promise.reject(new Error('BLOCKED_OFFICIAL_HOST: ' + host));
          }
          return origFetch.apply(this, arguments);
        };
        this.fetchPatched = true;
      }
      if (settings().official.blockDomains && !this.wsPatched && window.WebSocket) {
        var OrigWS = window.WebSocket;
        window.WebSocket = function (url, protocols) {
          var host = '';
          try { host = new URL(url).hostname; } catch (e) { /* ignore */ }
          if (!self.hostAllowed(host)) {
            EgLog('info', '拦截官方远端 WS: ' + host);
            throw new Error('BLOCKED_OFFICIAL_HOST: ' + host);
          }
          return protocols ? new OrigWS(url, protocols) : new OrigWS(url);
        };
        window.WebSocket.prototype = OrigWS.prototype;
        this.wsPatched = true;
      }
    },

    HIDE_RE: /(账户|账号|Account|Obsidian Sync|同步|Publish|发布|订阅|Subscription)/i,

    scanHide: function () {
      if (!settings().official.hideEntries) return;
      var re = this.HIDE_RE;
      var nodes = document.querySelectorAll('.setting-item, .vertical-tab-nav-item, .modal-sidebar-list-item, .setting-search-result-item');
      Array.prototype.forEach.call(nodes, function (n) {
        if (n.id && n.id.indexOf('eg-obsidian') === 0) return;
        if (typeof n.closest === 'function' && n.closest('.eg-panel, .eg-onboarding-card, #eg-onboarding-overlay')) return;
        var text = n.textContent || '';
        if (re.test(text)) n.setAttribute('data-eg-block', '1');
      });
    },

    applyHideCss: function () {
      if (!settings().official.hideEntries) return;
      if (document.getElementById('eg-obsidian-official-hide')) return;
      var style = el('style', '', [
        '/* EGObsidian：best-effort 隐藏官方同步 / 账户 / 发布入口，不删除官方代码。 */',
        '[data-eg-block="1"] { display: none !important; }'
      ].join('\n'));
      style.id = 'eg-obsidian-official-hide';
      document.head.appendChild(style);
      var self = this;
      this.scanHide();
      var MO = window.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (MO) {
        var mo = new MO(function () { self.scanHide(); });
        mo.observe(document.body, { childList: true, subtree: true });
      }
    },

    disableCorePlugins: function () {
      var a = app();
      if (!a || !settings().official.disableCoreSync) return;
      try {
        var cfg = safeJsonParse(a.vault.readConfigJson ? a.vault.readConfigJson('core-plugins') : null, {});
        cfg.sync = false;
        cfg.publish = false;
        if (a.vault.writeConfigJson) a.vault.writeConfigJson('core-plugins', cfg);
        ['sync', 'publish'].forEach(function (id) {
          try {
            var inst = a.internalPlugins && a.internalPlugins.getPluginById ? a.internalPlugins.getPluginById(id) : null;
            if (inst && inst.enabled && typeof inst.disable === 'function') inst.disable();
          } catch (e) { /* 个别版本无此 API，忽略 */ }
        });
        EgLog('info', '已写入 core-plugins.json：sync=false, publish=false');
      } catch (e) {
        EgLog('warn', '禁用核心插件失败: ' + e.message);
      }
    }
  };

  /* ---------------------------------------------------------------------------
   * 16. 自动备份调度（前台可见 + 防抖 + 间隔）
   * ------------------------------------------------------------------------ */

  var scheduler = {
    timer: null,
    lastFire: 0,
    mounted: false,

    mount: function () {
      if (this.mounted || !appReady()) return;
      this.mounted = true;
      var self = this;
      var debounced = debounce(function () {
        if (!settings().webdav.enabledAuto) return;
        if (document.visibilityState !== 'visible') return;
        var now = Date.now();
        var interval = Math.max(20, parseInt(settings().webdav.intervalSec, 10) || 300) * 1000;
        if (now - self.lastFire < interval) return;
        self.lastFire = now;
        engine.backup({ trigger: 'auto' }).catch(function (e) { EgLog('warn', '自动备份: ' + e.message); });
      }, 40000);

      var a = app();
      if (a.vault && typeof a.vault.on === 'function') {
        try {
          a.vault.on('modify', debounced);
          a.vault.on('create', debounced);
        } catch (e) { /* ignore */ }
      }
      this.timer = setInterval(function () {
        if (document.visibilityState !== 'visible') return;
        if (!settings().webdav.enabledAuto) return;
        var now = Date.now();
        var interval = Math.max(20, parseInt(settings().webdav.intervalSec, 10) || 300) * 1000;
        if (now - self.lastFire >= interval) {
          self.lastFire = now;
          engine.backup({ trigger: 'auto' }).catch(function (e) { EgLog('warn', '定时备份: ' + e.message); });
        }
      }, 30000);

      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') debounced();
      });
    }
  };

  /* ---------------------------------------------------------------------------
   * 17. 启动引导
   * ------------------------------------------------------------------------ */

  function applyPendingFirstBackup() {
    if (!settings().pendingFirstBackup) return;
    var files = app().vault.getFiles ? app().vault.getFiles() : [];
    if (!files.length) return;
    bridge.saveSettings({ pendingFirstBackup: false });
    engine.backup({ trigger: 'startup', note: '引导页暂存的首次备份' })
      .then(function (r) { EgLog('info', '首次备份完成: ' + r.snapshotId); })
      .catch(function (e) { EgLog('warn', '首次备份失败: ' + e.message); });
  }

  function bootstrap() {
    EgLog('info', 'EGObsidian 注入启动 v' + VERSION + '，原生桥=' + (bridge.available() ? 'on' : 'off'));
    ui.injectStyle();
    official.patchNetwork();
    official.applyHideCss();

    // 引导页注入不依赖 window.app，立即挂观察者。
    onboarding.start();

    waitForApp(60000).then(function (ready) {
      if (!ready) {
        EgLog('warn', '等待 window.app 超时，设置面板与备份功能暂不可用');
        return;
      }
      EgLog('info', 'vault 就绪，挂载设置 tab 与备份调度');
      ui.installSettingsTab();
      official.disableCorePlugins();
      scheduler.mount();
      applyPendingFirstBackup();

      // 配置变化后刷新面板状态（轻量：下次打开面板时重渲染）。
      var rt = runtime();
      EgLog('info', '运行态：MCP=' + (rt.mcpStatus || '未知') + '，可见=' + document.visibilityState);
    });
  }

  /* 暴露公共面。 */
  window.__EG_OBSIDIAN__ = {
    version: VERSION,
    invoke: invoke,
    logs: function () { return logBuffer.slice(); },
    state: function () { return bridge.getState(); },
    engine: { status: function () { return engine.status(); }, backup: function (o) { return engine.backup(o); }, listSnapshots: function () { return engine.listSnapshots(); } },
    tools: Tools
  };

  // DOM 就绪后启动；脚本可能在 head 或 body 注入。
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
