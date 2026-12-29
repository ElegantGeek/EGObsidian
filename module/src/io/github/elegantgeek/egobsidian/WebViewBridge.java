package io.github.elegantgeek.egobsidian;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.WebView;

import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Obsidian WebView 桥管理：跟踪全部 attach 的 WebView，优先选中最近成功执行过 MCP 调用的主进程 WebView；
 * 非幂等写操作只下发给真实可见/在前台的候选，并做未决跟踪防止重复写入。
 *
 * <p>回调 ID 为 String（注入 JS 把 callbackId 转成字符串）；桥入口为 {@code window.__EG_OBSIDIAN__.invoke}。</p>
 */
final class WebViewBridge {

    private static final long IN_FLIGHT_PRE_TIMEOUT_GRACE_MS = 5 * 60 * 1000L;

    /** 后备注入脚本前缀缓存（含进程级 session nonce 设置）；只在可信 http(s)://localhost 页面使用。 */
    private static volatile String sCallScriptPrefix;

    /** 主页面仅允许 Obsidian Capacitor 的 http(s)://localhost；严格 host 匹配，防 localhost.evil.com / IP / file。 */
    static boolean isTrustedObsidianUrl(String url) {
        if (url == null) return false;
        String s = url.trim();
        if (s.isEmpty()) return false;
        try {
            URI uri = new URI(s);
            String scheme = uri.getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return false;
            if (!"localhost".equals(uri.getHost())) return false;
            if (uri.getRawUserInfo() != null) return false;
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 构造含 session nonce 的幂等注入脚本：先设置 nonce 再执行 HeadScript；已注入则直接返回。 */
    static String buildInjectionScript() {
        String nonce = ObsidianJsInterface.ensureSessionNonce();
        return "(function(){try{if(window." + ModuleConfig.JS_INJECTED_FLAG + "){return;}"
                + "window.__EG_OBSIDIAN_SESSION__='" + nonce + "';" + HeadScript.JS + "}catch(e){}})();";
    }

    /** 桥调用脚本前缀：先确保 HeadScript + session nonce，再在独立 IIFE 里执行本次 invoke。 */
    private static String callScriptPrefix() {
        String prefix = sCallScriptPrefix;
        if (prefix != null) return prefix;
        prefix = buildInjectionScript() + "\n(function(){try{var id=";
        sCallScriptPrefix = prefix;
        return prefix;
    }

    private static final Object LOCK = new Object();
    private static final AtomicInteger NEXT_ID = new AtomicInteger(1000);
    private static final Map<String, CompletableFuture<String>> PENDING = new ConcurrentHashMap<String, CompletableFuture<String>>();
    private static final Map<String, WeakReference<WebView>> PENDING_WV = new ConcurrentHashMap<String, WeakReference<WebView>>();

    private static final Object IN_FLIGHT_LOCK = new Object();
    private static final Map<String, InFlightCall> NON_IDEMPOTENT_IN_FLIGHT = new HashMap<String, InFlightCall>();
    private static final Map<String, InFlightCall> IN_FLIGHT_BY_ID = new HashMap<String, InFlightCall>();

    private static final class InFlightCall {
        final String id;
        final String method;
        final long startedAt;
        long expiresAt;
        final WeakReference<WebView> webViewRef;
        volatile boolean timedOut;

        InFlightCall(String id, String method, long startedAt, long expiresAt, WebView webView) {
            this.id = id;
            this.method = method;
            this.startedAt = startedAt;
            this.expiresAt = expiresAt;
            this.webViewRef = webView == null ? null : new WeakReference<WebView>(webView);
        }
    }

    private static final Set<WebView> ATTACHED = Collections.synchronizedSet(
            Collections.newSetFromMap(new WeakHashMap<WebView, Boolean>()));
    private static final Set<WebView> INTERFACE_ADDED = Collections.synchronizedSet(
            Collections.newSetFromMap(new WeakHashMap<WebView, Boolean>()));
    private static final Map<WebView, String> KNOWN_URLS =
            Collections.synchronizedMap(new WeakHashMap<WebView, String>());

    private static volatile WeakReference<WebView> sWebViewRef;
    private static volatile WeakReference<WebView> sLastGoodRef;
    private static volatile Activity sHostActivityRef;

    private WebViewBridge() {
    }

    static void setHostActivity(Activity activity) {
        sHostActivityRef = activity;
    }

    /** 重入保护：attach() 自己调用 addJavascriptInterface 时会被模块 hook 再次进入 attach()。 */
    private static final ThreadLocal<Boolean> ATTACH_IN_PROGRESS = new ThreadLocal<Boolean>();

    static void attach(final WebView webView) {
        if (webView == null) return;
        // addJavascriptInterface 被本模块 hook：若本线程已在 attach 中（正是我们自己的注入调用），立即返回，
        // 避免 attach -> addJavascriptInterface -> hook -> attach 递归导致 StackOverflowError。
        if (Boolean.TRUE.equals(ATTACH_IN_PROGRESS.get())) return;
        // URL 未知或不可信时绝不提前挂接口；等 onPageFinished 拿到可信 URL 再 attach。
        String url = urlOf(webView);
        if (url == null || !isTrustedObsidianUrl(url)) return;
        ATTACH_IN_PROGRESS.set(Boolean.TRUE);
        try {
            ATTACHED.add(webView);
            if (!INTERFACE_ADDED.contains(webView)) {
                // 先登记再调用：即使 hook 在 addJavascriptInterface 之前/内部再次触发，也不会重入。
                INTERFACE_ADDED.add(webView);
                try {
                    webView.addJavascriptInterface(ObsidianJsInterface.INSTANCE, ModuleConfig.JS_INTERFACE_NAME);
                } catch (Throwable t) {
                    INTERFACE_ADDED.remove(webView);
                    EgObsidianModule.log("addJavascriptInterface failed", t);
                }
            }
            KNOWN_URLS.put(webView, url);
            sWebViewRef = new WeakReference<WebView>(webView);
        } finally {
            ATTACH_IN_PROGRESS.remove();
        }
    }

    /** 是否为模块自身注入的 EGObsidianNative 接口（用于 hook 过滤自触发）。 */
    static boolean isOwnInterface(Object iface, String name) {
        return iface == ObsidianJsInterface.INSTANCE
                || ModuleConfig.JS_INTERFACE_NAME.equals(name);
    }

    static void detach(WebView webView) {
        if (webView == null) return;
        ATTACHED.remove(webView);
        INTERFACE_ADDED.remove(webView);
        KNOWN_URLS.remove(webView);
        WeakReference<WebView> ref = sWebViewRef;
        if (ref != null && ref.get() == webView) sWebViewRef = null;
        WeakReference<WebView> good = sLastGoodRef;
        if (good != null && good.get() == webView) sLastGoodRef = null;
    }

    /**
     * 入口前置检查：熄屏 / 休眠（Doze）或锁屏时 WebView 会被冻结，evaluateJavascript 不会立即执行，
     * 因此下发任何脚本前直接快速失败 DEVICE_LOCKED（recoverable=true）。
     */
    private static void checkDeviceInteractive() throws BridgeException {
        Context ctx = EgObsidianModule.getAppContext();
        if (ctx == null) return;
        boolean interactive = true;
        boolean keyguardLocked = false;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) interactive = pm.isInteractive();
        } catch (Throwable ignored) {
        }
        try {
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) keyguardLocked = km.isKeyguardLocked();
        } catch (Throwable ignored) {
        }
        if (!interactive || keyguardLocked) {
            String state = !interactive ? "已熄屏/休眠（Doze）" : "处于锁屏状态";
            throw new BridgeException("DEVICE_LOCKED: 手机当前" + state
                    + "，Obsidian 的 WebView 会被系统冻结而无法执行脚本，已直接拒绝下发本次桥调用");
        }
    }

    private static boolean isForegroundOnMain(WebView wv) {
        if (wv == null) return false;
        try {
            return wv.isShown() && wv.getWindowVisibility() == WebView.VISIBLE;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 非幂等写调用：只保留当前真实可见/在前台的候选；返回空列表表示 Obsidian 不在前台。 */
    private static List<WebView> filterForegroundCandidates(final List<WebView> candidates) {
        final List<WebView> out = new ArrayList<WebView>();
        if (candidates == null || candidates.isEmpty()) return out;
        Runnable collect = new Runnable() {
            @Override
            public void run() {
                for (WebView wv : candidates) {
                    if (wv != null && isForegroundOnMain(wv)) out.add(wv);
                }
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            collect.run();
        } else {
            final Object gate = new Object();
            final boolean[] done = {false};
            runOnMain(new Runnable() {
                @Override
                public void run() {
                    collect.run();
                    synchronized (gate) {
                        done[0] = true;
                        gate.notifyAll();
                    }
                }
            });
            synchronized (gate) {
                if (!done[0]) {
                    try {
                        gate.wait(2000L);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                }
            }
        }
        return out;
    }

    private static void purgeExpiredInFlightLocked(long now) {
        Iterator<Map.Entry<String, InFlightCall>> it = NON_IDEMPOTENT_IN_FLIGHT.entrySet().iterator();
        while (it.hasNext()) {
            InFlightCall c = it.next().getValue();
            if (c != null && now >= c.expiresAt) {
                it.remove();
                IN_FLIGHT_BY_ID.remove(c.id);
                PENDING.remove(c.id);
                PENDING_WV.remove(c.id);
                EgLogStore.recordBridge("未决非幂等调用 #" + c.id + " (" + c.method + ") 超过 TTL 自动清除未决标记", false, now - c.startedAt);
            }
        }
    }

    private static InFlightCall acquireInFlightOrThrow(String id, String method, long timeoutMs, long start, WebView webView) throws BridgeException {
        long now = System.currentTimeMillis();
        synchronized (IN_FLIGHT_LOCK) {
            purgeExpiredInFlightLocked(now);
            InFlightCall existing = NON_IDEMPOTENT_IN_FLIGHT.get(method);
            if (existing != null) {
                long leftSec = Math.max(1L, (existing.expiresAt - now + 999L) / 1000L);
                EgLogStore.recordBridge("拒绝重复非幂等调用 " + method + "：上一笔 #" + existing.id
                        + " 仍在未决窗口（TTL 剩余约 " + leftSec + "s）", false, System.currentTimeMillis() - start);
                throw new BridgeException("BRIDGE_IN_FLIGHT: 上一笔非幂等调用 (" + method + ") 仍在等待 Obsidian 响应（请求 #"
                        + existing.id + "，结果尚未确认），已拒绝本次重复下发以防产生重复写入");
            }
            long initialTtl = Math.max(3000L, timeoutMs) + IN_FLIGHT_PRE_TIMEOUT_GRACE_MS;
            InFlightCall call = new InFlightCall(id, method, now, now + initialTtl, webView);
            NON_IDEMPOTENT_IN_FLIGHT.put(method, call);
            IN_FLIGHT_BY_ID.put(id, call);
            return call;
        }
    }

    private static void markInFlightTimedOut(InFlightCall flight) {
        if (flight == null) return;
        long now = System.currentTimeMillis();
        synchronized (IN_FLIGHT_LOCK) {
            flight.timedOut = true;
            flight.expiresAt = now + ModuleConfig.IN_FLIGHT_TTL_AFTER_TIMEOUT_MS;
            InFlightCall cur = NON_IDEMPOTENT_IN_FLIGHT.get(flight.method);
            if (cur == flight) {
                long leftSec = Math.max(1L, (flight.expiresAt - now + 999L) / 1000L);
                EgLogStore.recordBridge("非幂等调用 #" + flight.id + " (" + flight.method + ") 未决保留 " + leftSec
                        + "s：期间同方法重试将快速返回 BRIDGE_IN_FLIGHT", false, now - flight.startedAt);
            }
        }
    }

    private static void clearInFlightLocked(InFlightCall flight) {
        if (flight == null) return;
        InFlightCall cur = NON_IDEMPOTENT_IN_FLIGHT.get(flight.method);
        if (cur == flight) NON_IDEMPOTENT_IN_FLIGHT.remove(flight.method);
        InFlightCall byId = IN_FLIGHT_BY_ID.get(flight.id);
        if (byId == flight) IN_FLIGHT_BY_ID.remove(flight.id);
        PENDING.remove(flight.id);
        PENDING_WV.remove(flight.id);
    }

    private static void clearInFlight(InFlightCall flight) {
        if (flight == null) return;
        synchronized (IN_FLIGHT_LOCK) {
            clearInFlightLocked(flight);
        }
    }

    static void rememberUrl(WebView webView, String url) {
        if (webView == null || url == null || url.isEmpty()) return;
        KNOWN_URLS.put(webView, url);
        // sWebViewRef 只在可信 WebView 上更新；不可信页面只记录 URL 供过滤/排查。
        if (isTrustedObsidianUrl(url) && isTrustedObsidianUrl(urlOf(webView))) {
            sWebViewRef = new WeakReference<WebView>(webView);
        }
    }

    private static String urlOf(WebView webView) {
        if (webView == null) return null;
        String cached = KNOWN_URLS.get(webView);
        if (cached != null) return cached;
        try {
            if (Looper.myLooper() == Looper.getMainLooper()) {
                String live = webView.getUrl();
                if (live != null) KNOWN_URLS.put(webView, live);
                return live;
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static void runOnMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            r.run();
        } else {
            new Handler(Looper.getMainLooper()).post(r);
        }
    }

    static boolean hasWebView() {
        return getWebView() != null;
    }

    static WebView getWebView() {
        List<WebView> candidates = getCandidates();
        if (!candidates.isEmpty()) {
            sWebViewRef = new WeakReference<WebView>(candidates.get(0));
            return candidates.get(0);
        }
        WeakReference<WebView> ref = sWebViewRef;
        WebView w = ref == null ? null : ref.get();
        if (w != null && isTrustedObsidianUrl(urlOf(w))) return w;
        return null;
    }

    static List<WebView> getCandidates() {
        final List<WebView> result = new ArrayList<WebView>();
        final Set<WebView> seen = Collections.newSetFromMap(new IdentityHashMap<WebView, Boolean>());

        if (Looper.myLooper() == Looper.getMainLooper()) {
            collectCandidatesOnMain(result, seen);
            return result;
        }
        final Object gate = new Object();
        final boolean[] done = {false};
        runOnMain(new Runnable() {
            @Override
            public void run() {
                collectCandidatesOnMain(result, seen);
                synchronized (gate) {
                    done[0] = true;
                    gate.notifyAll();
                }
            }
        });
        synchronized (gate) {
            if (!done[0]) {
                try {
                    gate.wait(3000L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
        }
        return result;
    }

    private static void collectCandidatesOnMain(List<WebView> out, Set<WebView> seen) {
        WeakReference<WebView> lastGood = sLastGoodRef;
        WebView lg = lastGood == null ? null : lastGood.get();
        if (lg != null && isTrustedObsidianUrl(urlOf(lg))) {
            out.add(lg);
            seen.add(lg);
        }
        WeakReference<WebView> cur = sWebViewRef;
        WebView cw = cur == null ? null : cur.get();
        if (cw != null && isTrustedObsidianUrl(urlOf(cw)) && !seen.contains(cw)) {
            out.add(cw);
            seen.add(cw);
        }
        try {
            synchronized (ATTACHED) {
                for (WebView candidate : ATTACHED) {
                    if (candidate != null && !seen.contains(candidate)
                            && isTrustedObsidianUrl(urlOf(candidate))) {
                        out.add(candidate);
                        seen.add(candidate);
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    static void onJsResult(String id, String payload) {
        if (id == null) return;
        String p = payload == null ? "" : payload;
        boolean settledOk = false;
        boolean lateFlag = false;
        try {
            if (p.startsWith("{")) {
                JSONObject o = new JSONObject(p);
                settledOk = o.optBoolean("ok", false);
                lateFlag = o.optBoolean("late", false);
            }
        } catch (Throwable ignored) {
        }
        boolean timeoutLikeReply = !settledOk && (p.startsWith("BRIDGE_EMPTY_RESULT")
                || p.contains("JS_BRIDGE_TIMEOUT") || p.contains("BRIDGE_TIMEOUT"));

        CompletableFuture<String> future = PENDING.get(id);
        synchronized (IN_FLIGHT_LOCK) {
            purgeExpiredInFlightLocked(System.currentTimeMillis());
            InFlightCall flight = IN_FLIGHT_BY_ID.get(id);
            boolean activeWaiter = future != null && !future.isDone();
            if (flight != null && (flight.timedOut || lateFlag || !activeWaiter)) {
                boolean finalSettled = lateFlag || settledOk || !timeoutLikeReply;
                String label = finalSettled ? "迟到结果" : "迟到超时回包";
                String outcome = settledOk ? "成功（超时后落地）"
                        : (timeoutLikeReply ? "JS/桥超时，底层调用可能仍会继续执行" : "业务错误终态");
                EgLogStore.recordBridge(label + " #" + id + " (" + flight.method + "): " + outcome,
                        settledOk, System.currentTimeMillis() - flight.startedAt);
                if (finalSettled) clearInFlightLocked(flight);
                if (activeWaiter) future.complete(p);
                if (settledOk) {
                    WeakReference<WebView> wref = flight.webViewRef;
                    WebView fromWv = wref == null ? null : wref.get();
                    if (fromWv != null && isTrustedObsidianUrl(urlOf(fromWv))) {
                        sLastGoodRef = new WeakReference<WebView>(fromWv);
                        sWebViewRef = new WeakReference<WebView>(fromWv);
                    }
                }
                return;
            }
        }
        if (future != null) {
            WeakReference<WebView> wref = PENDING_WV.get(id);
            WebView fromWv = wref == null ? null : wref.get();
            if (fromWv != null && settledOk && isTrustedObsidianUrl(urlOf(fromWv))) {
                sLastGoodRef = new WeakReference<WebView>(fromWv);
                sWebViewRef = new WeakReference<WebView>(fromWv);
            }
            future.complete(p);
        }
    }

    static Object invoke(String method, JSONObject params, long timeoutMs) throws Exception {
        return invoke(method, params, timeoutMs, true);
    }

    static Object invoke(String method, JSONObject params, long timeoutMs, boolean idempotent) throws Exception {
        long start = System.currentTimeMillis();
        checkDeviceInteractive();
        long deadline = start + Math.max(3000L, timeoutMs);
        List<WebView> candidates = getCandidates();
        if (candidates.isEmpty()) {
            throw new BridgeException("NO_WEBVIEW: 请先打开 Obsidian，让 WebView 创建后再调用 MCP");
        }
        if (!idempotent) {
            candidates = filterForegroundCandidates(candidates);
            if (candidates.isEmpty()) {
                EgLogStore.recordBridge("非幂等调用被拒绝 OBSIDIAN_NOT_FOREGROUND (" + method + ")", false, System.currentTimeMillis() - start);
                throw new BridgeException("OBSIDIAN_NOT_FOREGROUND: Obsidian 当前不在前台或页面不可见，已拒绝下发非幂等写请求 ("
                        + method + ")，避免后台 WebView 被冻结导致超时与解锁后迟到写入");
            }
        }

        int maxAttempts = Math.min(candidates.size(), 3);
        String lastError = null;
        int attemptsDone = 0;
        boolean hadTransportFailover = false;

        for (int idx = 0; idx < maxAttempts && idx < candidates.size(); idx++) {
            long rem = deadline - System.currentTimeMillis();
            if (rem < 1500L && attemptsDone > 0) break;
            if (rem < 1000L) rem = 1500L;

            long attemptBudget;
            long jsBudget;
            if (timeoutMs <= 15000L || idx == maxAttempts - 1 || !idempotent) {
                attemptBudget = rem;
                jsBudget = Math.max(1000L, attemptBudget - 1500L);
            } else {
                attemptBudget = Math.min(rem, 30000L);
                jsBudget = Math.max(1000L, attemptBudget - 1500L);
            }

            final WebView webView = candidates.get(idx);
            final String id = "c" + NEXT_ID.incrementAndGet();
            final CompletableFuture<String> future = new CompletableFuture<String>();

            JSONObject bridgeArgs = new JSONObject();
            if (params != null) {
                for (Iterator<String> it = params.keys(); it.hasNext(); ) {
                    String pk = it.next();
                    bridgeArgs.put(pk, params.opt(pk));
                }
            }
            try {
                bridgeArgs.put("callbackId", id);
            } catch (Throwable ignored) {
            }
            String paramsJson = bridgeArgs.toString();
            String jsSession = JSONObject.quote(ObsidianJsInterface.ensureSessionNonce());
            String jsId = JSONObject.quote(id);

            final String script = callScriptPrefix() + id
                    + ";if(typeof window.__EG_OBSIDIAN__==='object'&&window.__EG_OBSIDIAN__.invoke){"
                    + "Promise.resolve(window.__EG_OBSIDIAN__.invoke(" + JSONObject.quote(method) + ","
                    + JSONObject.quote(paramsJson) + ")).then(function(j){try{if(window."
                    + ModuleConfig.JS_INTERFACE_NAME + ")window." + ModuleConfig.JS_INTERFACE_NAME + ".postResult("
                    + jsSession + "," + jsId + ",String(j==null?'':j));}catch(_){}},"
                    + "function(e){try{if(window." + ModuleConfig.JS_INTERFACE_NAME + ")window."
                    + ModuleConfig.JS_INTERFACE_NAME + ".postResult(" + jsSession + "," + jsId + ","
                    + "JSON.stringify({ok:false,code:'INTERNAL',error:String(e&&e.message||e)}));}catch(_){}});"
                    + "}else if(window." + ModuleConfig.JS_INTERFACE_NAME + "){window."
                    + ModuleConfig.JS_INTERFACE_NAME + ".postResult(" + jsSession + "," + jsId + ","
                    + "JSON.stringify({ok:false,code:'JS_HOOK_NOT_INSTALLED',error:'注入脚本未执行'}));}"
                    + "}catch(e){try{if(window." + ModuleConfig.JS_INTERFACE_NAME + ")window."
                    + ModuleConfig.JS_INTERFACE_NAME + ".postResult(" + jsSession + "," + jsId + ","
                    + "JSON.stringify({ok:false,code:'INTERNAL',error:String(e&&e.message||e)}));}catch(_){}}})();";

            InFlightCall flight = null;
            boolean keepPendingForLate = false;
            boolean keepInFlightOnFail = false;
            try {
                if (!idempotent) {
                    flight = acquireInFlightOrThrow(id, method, attemptBudget, start, webView);
                }
                synchronized (LOCK) {
                    PENDING.put(id, future);
                    PENDING_WV.put(id, new WeakReference<WebView>(webView));
                }

                Runnable eval = new Runnable() {
                    @Override
                    public void run() {
                        try {
                            // 最后一道防线：绝不向非可信 URL（外部页面/iframe/导航后的 WebView）evaluate HeadScript。
                            if (!isTrustedObsidianUrl(urlOf(webView))) {
                                future.completeExceptionally(new IllegalStateException("UNTRUSTED_WEBVIEW_URL"));
                                return;
                            }
                            try { webView.resumeTimers(); } catch (Throwable ignored) {
                            }
                            try { webView.onResume(); } catch (Throwable ignored) {
                            }
                            webView.evaluateJavascript(script, null);
                        } catch (Throwable t) {
                            future.completeExceptionally(t);
                        }
                    }
                };
                if (Looper.myLooper() == Looper.getMainLooper()) {
                    eval.run();
                } else {
                    new Handler(Looper.getMainLooper()).post(eval);
                }

                String payload = future.get(Math.max(1500L, attemptBudget), TimeUnit.MILLISECONDS);
                attemptsDone++;
                if (payload == null || payload.isEmpty()) {
                    lastError = "BRIDGE_EMPTY_RESULT: WebView 返回为空 (" + method + ")";
                    EgLogStore.recordBridge("candidate#" + idx + " BRIDGE_EMPTY_RESULT (" + method + ")", false, System.currentTimeMillis() - start);
                    if (!idempotent) {
                        markInFlightTimedOut(flight);
                        keepInFlightOnFail = true;
                        throw new BridgeException("BRIDGE_EMPTY_RESULT: 非幂等请求已发送到 WebView 但返回为空，结果未知（可能已执行），已禁止跨候选重放");
                    }
                    hadTransportFailover = true;
                    continue;
                }
                JSONObject obj = new JSONObject(payload);
                if (!obj.optBoolean("ok", false)) {
                    String err = obj.optString("error", payload);
                    String code = obj.optString("code", "");
                    if (err == null) err = "BRIDGE_ERROR: unknown";
                    boolean preExecNotStarted = code.startsWith("BRIDGE_NOT_READY")
                            || code.startsWith("JS_HOOK_NOT_INSTALLED")
                            || code.startsWith("UNKNOWN_OP")
                            || code.startsWith("APP_NOT_READY")
                            || err.startsWith("BRIDGE_NOT_READY")
                            || err.startsWith("JS_HOOK_NOT_INSTALLED")
                            || err.startsWith("UNKNOWN_BRIDGE_METHOD")
                            || err.startsWith("METHOD_NOT_FOUND");
                    if (preExecNotStarted) {
                        lastError = err;
                        EgLogStore.recordBridge("candidate#" + idx + " 未执行: " + err, false, System.currentTimeMillis() - start);
                        hadTransportFailover = true;
                        continue;
                    }
                    boolean timeoutOrUncertain = code.startsWith("JS_BRIDGE_TIMEOUT")
                            || code.startsWith("BRIDGE_TIMEOUT")
                            || code.startsWith("BRIDGE_EMPTY_RESULT")
                            || err.startsWith("JS_BRIDGE_TIMEOUT")
                            || err.startsWith("BRIDGE_TIMEOUT")
                            || err.startsWith("BRIDGE_EMPTY_RESULT");
                    if (timeoutOrUncertain) {
                        EgLogStore.recordBridge("candidate#" + idx + " " + err, false, System.currentTimeMillis() - start);
                        if (!idempotent) {
                            markInFlightTimedOut(flight);
                            keepInFlightOnFail = true;
                            throw new BridgeException("BRIDGE_TIMEOUT: 非幂等请求执行/响应超时，结果未知（工具可能已执行完成），已禁止跨候选 WebView 重放，请先用只读工具核对");
                        }
                        lastError = err;
                        hadTransportFailover = true;
                        continue;
                    }
                    throw new BridgeException(err, code);
                }
                if (hadTransportFailover) {
                    EgLogStore.recordBridge("failover ok: candidate#" + idx + " (" + method + ") 成功", true, System.currentTimeMillis() - start);
                }
                if (!obj.has("result")) return null;
                Object result = obj.opt("result");
                return result == JSONObject.NULL ? null : result;
            } catch (TimeoutException e) {
                attemptsDone++;
                lastError = "BRIDGE_TIMEOUT: 候选 WebView#" + idx + " 等待 " + attemptBudget + "ms 未返回 (" + method + ")";
                if (!idempotent) {
                    markInFlightTimedOut(flight);
                    keepInFlightOnFail = true;
                    keepPendingForLate = true;
                    EgLogStore.recordBridge(lastError + "；保留未决关联等待迟到终态", false, System.currentTimeMillis() - start);
                    throw new BridgeException("BRIDGE_TIMEOUT: 非幂等请求等待响应超时（结果未知，工具可能已在后台完成写入），已禁止跨候选 WebView 重放；未决标记保留期间同方法重试将快速返回 BRIDGE_IN_FLIGHT");
                }
                EgLogStore.recordBridge(lastError, false, System.currentTimeMillis() - start);
                hadTransportFailover = true;
            } catch (BridgeException e) {
                throw e;
            } catch (Exception e) {
                attemptsDone++;
                Throwable cause = e.getCause() != null ? e.getCause() : e;
                lastError = "BRIDGE_ERROR: " + cause;
                EgLogStore.recordBridge("candidate#" + idx + " " + lastError, false, System.currentTimeMillis() - start);
                if (!idempotent) {
                    markInFlightTimedOut(flight);
                    keepInFlightOnFail = true;
                    throw new BridgeException("BRIDGE_ERROR: 非幂等请求桥调用异常（结果未知，未自动重放）: " + cause);
                }
                hadTransportFailover = true;
            } finally {
                if (!keepPendingForLate) {
                    PENDING.remove(id);
                    PENDING_WV.remove(id);
                }
                if (flight != null && !keepInFlightOnFail) {
                    clearInFlight(flight);
                }
            }
        }

        long elapsed = System.currentTimeMillis() - start;
        if (lastError != null && lastError.startsWith("BRIDGE_TIMEOUT:")) {
            throw new BridgeException(lastError + "（耗时 " + elapsed + "ms）");
        }
        throw new BridgeException(lastError == null
                ? ("BRIDGE_ERROR: 所有候选 WebView 均不可用 (" + method + ")")
                : lastError);
    }

    static final class BridgeException extends Exception {
        final String code;

        BridgeException(String msg) {
            this(msg, null);
        }

        BridgeException(String msg, String code) {
            super(msg);
            this.code = code == null || code.isEmpty() ? null : code;
        }

        String getCode() {
            return code;
        }
    }
}
