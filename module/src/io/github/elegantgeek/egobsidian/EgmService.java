package io.github.elegantgeek.egobsidian;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;

import com.elegantgeek.egm.EgmClientPrompt;
import com.elegantgeek.egm.EgmNetworkAddress;
import com.elegantgeek.egm.EgmNetworkInterface;
import com.elegantgeek.egm.EgmNetworks;
import com.elegantgeek.egm.EgmServer;
import com.elegantgeek.egm.EgmStatus;

import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 模块自管 EGM 0.7.0（Streamable HTTP，纯 IPv4，具体 IPv4 地址列表绑定）服务端封装。
 *
 * <ul>
 *   <li>所有 start/stop/destroy 均在独立后台单线程池执行，绝不在主线程跑阻塞调用。</li>
 *   <li>监听地址来自配置的 {@code bindAddresses}（默认 ["127.0.0.1"]）；只绑定列出的具体 IPv4，
 *       不自动叠加回环；配置中的离线地址保留，但启动时只绑定当前在线地址（全部离线时安全回退回环）。</li>
 *   <li>配置地址变化会重启服务；状态一律从 {@link EgmServer#status()} 的 {@link EgmStatus} 快照读取。</li>
 *   <li>token 只在装配时显式传入 Builder；状态 / 日志不回显明文 token，脱敏走 {@code EgmToken.mask}；
 *       AI 接入提示词使用 SDK 的 {@link EgmClientPrompt}。</li>
 * </ul>
 */
public final class EgmService {
    private static final String TAG = "EgObsidian";

    private static final Object LOCK = new Object();
    private static final AtomicInteger THREAD_SEQ = new AtomicInteger(1);
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "egobs-egm-" + THREAD_SEQ.getAndIncrement());
        t.setDaemon(true);
        return t;
    });

    private static volatile EgmServer sServer;
    private static volatile boolean sStarting = false;
    private static volatile String sLastError = "";
    private static volatile long sLastStartAt = 0L;

    // ---- 期望配置（applyConfig 写入，后台线程读取）----
    private static volatile boolean sDesiredEnabled = false;
    private static volatile int sDesiredPort = ModuleConfig.DEFAULT_PORT;
    private static volatile String sDesiredToken = "";
    private static volatile List<String> sDesiredAddresses = new ArrayList<String>();

    // ---- 已生效快照（用于配置变更比对，避免重复重启）----
    private static List<String> sAppliedAddresses = null;
    private static volatile int sAppliedPreferredPort = ModuleConfig.DEFAULT_PORT;
    private static volatile long sLastFallbackStartAt = 0L;

    private static final long NET_DEBOUNCE_MS = 1500L;
    private static boolean sNetCallbackRegistered = false;
    private static HandlerThread sNetThread = null;
    private static Handler sNetHandler = null;
    private static ConnectivityManager.NetworkCallback sNetCallback = null;
    private static Context sAppContext;

    private static final Runnable sNetSyncRunnable = new Runnable() {
        @Override
        public void run() {
            EXECUTOR.execute(new Runnable() {
                @Override
                public void run() {
                    synchronized (LOCK) {
                        reconcileNetworkDriftLocked();
                    }
                }
            });
        }
    };

    private static final String FALLBACK_INSTRUCTIONS =
            "Obsidian 本地 vault 经 WebView 桥暴露。常用只读：vault_info、vault_list、vault_read、vault_search、vault_tags；"
                    + "写入：vault_write、vault_append、vault_patch、vault_delete；"
                    + "自建日志工具：query_mcp_logs / export_mcp_logs / mcp_status（EGLC 0.17.0 本地日志，不经 WebView）。"
                    + "\n\n" + ToolInvoker.ERROR_ENVELOPE_NOTE;

    private EgmService() {
    }

    // ======================================================================================
    // 配置下发（后台异步；调用方不阻塞）
    // ======================================================================================

    /**
     * 按最新配置异步同步服务。
     *
     * @param enabled        是否启用 MCP 服务
     * @param preferredPort  期望端口（1024..65535，非法回退默认端口）
     * @param authToken      显式 Bearer token；空串 / 空白则留空由 SDK 启动时自动生成
     * @param bindAddresses  要监听的具体 IPv4 地址列表（默认 ["127.0.0.1"]；非法项过滤，空则回退回环）
     */
    public static void applyConfig(boolean enabled, int preferredPort, String authToken,
                                   List<String> bindAddresses) {
        final List<String> addresses = normalizeAddressesOrDefault(bindAddresses);
        final int pref = clampPort(preferredPort);
        final String tok = authToken == null
                ? ""
                : authToken;
        EXECUTOR.execute(() -> {
            synchronized (LOCK) {
                ensureNetworkCallbackLocked();
                sDesiredEnabled = enabled;
                sDesiredPort = pref;
                sDesiredToken = tok;
                sDesiredAddresses = addresses;
                EgmServer server = sServer;
                if (!enabled) {
                    if (server != null || sStarting) {
                        stopAndDestroy();
                    } else {
                        sLastError = "";
                    }
                    return;
                }
                if (server != null && matchesConfig(server, pref, tok, effectiveBindAddresses(addresses))) {
                    return;
                }
                restartLocked();
            }
        });
    }

    /** 后台强制按当前期望配置重启一次。 */
    public static void restart() {
        EXECUTOR.execute(() -> {
            synchronized (LOCK) {
                if (sDesiredEnabled) restartLocked();
            }
        });
    }

    // ======================================================================================
    // 状态查询（主线程可读；均为轻量快照读取，不触碰阻塞启停）
    // ======================================================================================

    public static boolean isRunning() {
        EgmServer server = sServer;
        return server != null && server.isRunning();
    }

    public static boolean isStarting() {
        return sStarting;
    }

    public static int getBoundPort() {
        EgmServer server = sServer;
        if (server != null) {
            try {
                if (server.isRunning()) {
                    Integer p = server.getPort();
                    if (p != null) return p.intValue();
                }
            } catch (Throwable ignored) {
            }
        }
        return 0;
    }

    public static long getRequestCount() {
        return ToolInvoker.requestCount();
    }

    public static int getDesiredPort() {
        return sDesiredPort;
    }

    /** 当前有效端口：已绑定端口优先，否则期望端口。 */
    public static int getEffectivePort() {
        int bound = getBoundPort();
        return bound > 0 ? bound : clampPort(sDesiredPort);
    }

    /** 已注册工具数量（运行中取自 status().tools；未运行返回 0）。 */
    public static int getToolsCount() {
        EgmStatus st = status();
        if (st == null || st.getTools() == null) return 0;
        return st.getTools().size();
    }

    /** 原始状态 JSON 串（SDK status().raw；未运行为空串）。 */
    public static String getStatusRaw() {
        EgmStatus st = status();
        return st == null ? "" : st.getRaw();
    }

    public static String getLastError() {
        return sLastError;
    }

    public static long getLastStartAt() {
        return sLastStartAt;
    }

    // --------------------------------------------------------------------------------------
    // Token 同步
    // --------------------------------------------------------------------------------------

    public static void syncAuthToken(String token) {
        applyConfig(sDesiredEnabled, sDesiredPort, token == null ? "" : token, sDesiredAddresses);
    }

    /**
     * 重置 token 后尽快生效：下发后台重启，有界轮询等待运行中服务 token 一致。
     * 注意：本方法只轮询状态快照（每 60ms sleep），不在调用线程执行阻塞 start/stop；重启动作在后台线程池。
     * <b>禁止在主线程调用</b>（会阻塞至多 timeoutMs），调用方需在后台线程使用。
     *
     * @return 超时前目标 token 已在运行中服务生效返回 true，否则 false
     */
    public static boolean syncAuthTokenAndWait(String token, long timeoutMs) {
        String want = token == null ? "" : token;
        syncAuthToken(want);
        long deadline = System.currentTimeMillis() + Math.max(500L, timeoutMs);
        while (System.currentTimeMillis() < deadline) {
            EgmServer s = sServer;
            if (s != null) {
                try {
                    if (s.isRunning() && want.equals(s.getBearerToken())) return true;
                } catch (Throwable ignored) {
                }
            }
            try {
                Thread.sleep(60L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        return false;
    }

    // --------------------------------------------------------------------------------------
    // 监听地址 / 端点
    // --------------------------------------------------------------------------------------

    /** 当前实际绑定的具体 IP 列表（运行中优先取 status().addrs 的 host 部分）。 */
    public static List<String> getEffectiveBindAddresses() {
        List<String> out = new ArrayList<String>();
        Set<String> seen = new LinkedHashSet<String>();
        EgmStatus st = status();
        if (st != null && st.getAddrs() != null) {
            for (String a : st.getAddrs()) {
                String host = hostOf(a);
                if (host != null && !host.isEmpty() && seen.add(host)) out.add(host);
            }
        }
        if (!out.isEmpty()) return out;
        EgmServer server = sServer;
        if (server != null) {
            try {
                List<String> bound = server.getBindAddresses();
                if (bound != null) {
                    for (String ip : normalizeAddresses(bound)) {
                        if (seen.add(ip)) out.add(ip);
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        if (!out.isEmpty()) return out;
        return effectiveBindAddresses(sDesiredAddresses);
    }

    /**
     * 当前可达的监听地址（{@code host:port}）列表。运行中取 status().addrs；
     * 未运行时按有效绑定地址 + 有效端口给出预期地址。
     */
    public static List<String> getEffectiveAddrs() {
        List<String> out = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        EgmStatus st = status();
        if (st != null && st.getAddrs() != null) {
            for (String a : st.getAddrs()) {
                if (a != null && !a.isEmpty() && seen.add(a)) out.add(a);
            }
        }
        if (!out.isEmpty()) return out;
        int port = getEffectivePort();
        for (String ip : effectiveBindAddresses(sDesiredAddresses)) {
            String a = ip + ":" + port;
            if (seen.add(a)) out.add(a);
        }
        return out;
    }

    /** 生成当前服务可达的 MCP 端点 URL 列表。 */
    public static List<String> buildEndpointUrls() {
        int port = getEffectivePort();
        List<String> urls = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (String a : getEffectiveAddrs()) {
            String url = toUrl(a, port);
            if (url != null && seen.add(url)) urls.add(url);
        }
        if (urls.isEmpty()) urls.add("http://127.0.0.1:" + port + ModuleConfig.MCP_PATH);
        return urls;
    }

    private static String hostOf(String hostPort) {
        if (hostPort == null || hostPort.isEmpty()) return null;
        int colon = hostPort.lastIndexOf(':');
        return colon > 0 ? hostPort.substring(0, colon) : hostPort;
    }

    private static String toUrl(String hostPort, int port) {
        String host = hostOf(hostPort);
        if (host == null || host.isEmpty()) return null;
        return "http://" + host + ":" + port + ModuleConfig.MCP_PATH;
    }

    /** 使用 EGM 0.7.0 官方 {@link EgmClientPrompt} 生成 AI 客户端接入提示词（运行中取实时状态与 token）。 */
    public static String buildClientPrompt() {
        EgmServer server = sServer;
        if (server != null) {
            try {
                if (server.isRunning()) return EgmClientPrompt.build(server);
            } catch (Throwable ignored) {
            }
        }
        return EgmClientPrompt.build(getEffectiveAddrs(), getEffectivePort(), ModuleConfig.MCP_PATH, "");
    }

    /** 兼容旧调用：用给定 token 经官方 {@link EgmClientPrompt} 纯函数生成提示词。 */
    public static String buildAiConfigText(String token) {
        int port = getEffectivePort();
        return EgmClientPrompt.build(getEffectiveAddrs(), port, ModuleConfig.MCP_PATH, token == null ? "" : token);
    }

    /** 组装 Authorization 请求头值；token 仅由用户主动操作（复制）路径带出。 */
    public static String buildAuthorizationHeader(String token) {
        return "Bearer " + (token == null ? "" : token);
    }

    /** 必须在主进程且 Application 已创建后调用；容忍早期 context 为 null。 */
    public static void initAppContext(Context context) {
        Context app = null;
        if (context != null) {
            try {
                app = context.getApplicationContext();
            } catch (Throwable ignored) {
                app = null;
            }
        }
        sAppContext = app;
        if (app == null) return;
        EXECUTOR.execute(() -> {
            synchronized (LOCK) {
                ensureNetworkCallbackLocked();
            }
        });
    }

    /** 进程退出 / 模块卸载前调用：后台停止并释放 native 句柄。 */
    public static void shutdown() {
        EXECUTOR.execute(() -> {
            synchronized (LOCK) {
                stopAndDestroy();
            }
        });
    }

    // ======================================================================================
    // 内部：启停状态机（全部运行在后台单线程池）
    // ======================================================================================

    private static void restartLocked() {
        int oldBoundPort = getBoundPort();
        stopAndDestroy();
        sStarting = true;
        sLastError = "";
        long t0 = System.currentTimeMillis();

        final int preferredPort = clampPort(sDesiredPort);
        final String token = sDesiredToken;
        List<String> targetAddresses = effectiveBindAddresses(sDesiredAddresses);
        String lastFailure = null;

        if (oldBoundPort > 0) {
            long releaseDeadline = System.currentTimeMillis() + 1000L;
            while (System.currentTimeMillis() < releaseDeadline) {
                if (isPortBindable(oldBoundPort, targetAddresses)) break;
                try {
                    Thread.sleep(50L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        try {
            Thread.sleep(40L);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }

        Set<Integer> excluded = new HashSet<Integer>();
        for (int attempt = 0; attempt < 12; attempt++) {
            targetAddresses = effectiveBindAddresses(sDesiredAddresses);
            Integer candidate = pickCandidatePort(preferredPort, targetAddresses, excluded);
            if (candidate == null) {
                lastFailure = "未找到可用候选端口";
                break;
            }
            int port = candidate.intValue();
            if (port != preferredPort) {
                Log.i(TAG, "EGM port fallback: preferred=" + preferredPort + " temporarily busy -> candidate=" + port);
            }

            EgmServer server = null;
            try {
                String instructions = ToolInvoker.instructions();
                if (instructions == null || instructions.trim().isEmpty()) instructions = FALLBACK_INSTRUCTIONS;
                EgmServer.Builder builder = new EgmServer.Builder();
                builder.setName(ModuleConfig.SERVICE_NAME);
                builder.setVersion(BuildInfo.VERSION_NAME);
                builder.setBindAddresses(new ArrayList<String>(targetAddresses));
                builder.setPort(port);
                builder.setToken(token.isEmpty() ? null : token);
                builder.setPath(ModuleConfig.MCP_PATH);
                builder.setInstructions(instructions);
                builder.setMaxConcurrent(8);
                builder.setTaskEnabled(false);
                builder.setShutdownTimeoutMs(10000);
                builder.addTools(ObsidianTools.holders());
                server = builder.build();
                server.start();

                sServer = server;
                sStarting = false;
                sLastStartAt = System.currentTimeMillis();
                sLastError = "";

                sAppliedAddresses = new ArrayList<String>(targetAddresses);
                sAppliedPreferredPort = preferredPort;
                if (port != preferredPort) sLastFallbackStartAt = System.currentTimeMillis();
                else sLastFallbackStartAt = 0L;

                EgmStatus st = null;
                try {
                    st = server.status();
                } catch (Throwable ignored) {
                }
                Integer actual = null;
                try {
                    actual = server.getPort();
                } catch (Throwable ignored) {
                }
                int boundPort = actual != null ? actual.intValue() : port;
                List<String> addrs = st != null ? st.getAddrs() : server.getAddrs();

                Log.i(TAG, "EGM started addrs=" + addrs + " boundPort=" + boundPort
                        + " bindAddresses=" + targetAddresses
                        + " preferred=" + preferredPort + " attempt=" + attempt
                        + " cost=" + (System.currentTimeMillis() - t0) + "ms");
                EgLogStore.recordDiag("egm.start", true, "boundPort=" + boundPort + " bindAddresses=" + targetAddresses);
                return;
            } catch (Throwable t) {
                String msg = String.valueOf(t.getMessage() == null ? t.toString() : t.getMessage());
                lastFailure = msg;
                if (server != null) {
                    try {
                        server.destroy();
                    } catch (Throwable ignored) {
                    }
                }
                String lower = msg.toLowerCase(Locale.ROOT);
                if (isAddrNotAvailError(lower)) {
                    Log.w(TAG, "EGM bind address unavailable (offline IP?), refresh effective addresses: " + msg);
                    try {
                        Thread.sleep(120L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    }
                    continue;
                }
                if (isAddrInUseError(lower)) {
                    excluded.add(port);
                    Log.w(TAG, "EGM port " + port + " busy during start, exclude for this run and try next: " + msg);
                    continue;
                }
                break;
            }
        }

        sStarting = false;
        sServer = null;
        if (lastFailure == null) lastFailure = "unknown";
        String lower = lastFailure.toLowerCase(Locale.ROOT);
        if (isAddrInUseError(lower) || lastFailure.contains("未找到可用候选端口")) {
            sLastError = "端口 " + preferredPort + " 及其邻近候选端口均被占用，请更换端口";
        } else {
            sLastError = lastFailure;
        }
        EgLogStore.recordDiag("egm.start", false, sLastError);
        Log.e(TAG, "EGM start failed: " + sLastError);
    }

    private static void stopAndDestroy() {
        EgmServer old = sServer;
        sServer = null;
        sStarting = false;
        sAppliedAddresses = null;
        if (old != null) {
            try {
                if (old.isRunning()) old.stop();
            } catch (Throwable t) {
                Log.w(TAG, "EGM stop error: " + t.getMessage());
            }
            try {
                old.destroy();
            } catch (Throwable t) {
                Log.w(TAG, "EGM destroy error: " + t.getMessage());
            }
            Log.i(TAG, "EGM stopped & destroyed");
        }
    }

    private static boolean matchesConfig(EgmServer server, int port, String token, List<String> addresses) {
        if (server == null || !server.isRunning()) return false;
        try {
            if (sAppliedAddresses == null) return false;
            if (!new HashSet<String>(addresses).equals(new HashSet<String>(sAppliedAddresses))) return false;
            if (port != sAppliedPreferredPort) {
                long now = System.currentTimeMillis();
                if (sLastFallbackStartAt > 0L && now - sLastFallbackStartAt > 20_000L) {
                    if (isPortBindable(port, addresses)) {
                        Log.i(TAG, "preferred port " + port + " is free now, reclaim from fallback port " + server.getPort());
                        return false;
                    }
                    sLastFallbackStartAt = now;
                }
            }

            String curToken = server.getBearerToken();
            if (token == null || token.isEmpty()) return curToken == null || curToken.isEmpty();
            return token.equals(curToken);
        } catch (Throwable t) {
            return false;
        }
    }

    // ======================================================================================
    // 内部：地址规范化 / 在线过滤
    // ======================================================================================

    static List<String> normalizeAddresses(List<String> raw) {
        LinkedHashSet<String> seen = new LinkedHashSet<String>();
        if (raw != null) {
            for (String s : raw) {
                String norm = normalizeIpOrNull(s);
                if (norm != null) seen.add(norm);
            }
        }
        return new ArrayList<String>(seen);
    }

    static List<String> normalizeAddressesOrDefault(List<String> raw) {
        List<String> out = normalizeAddresses(raw);
        if (out.isEmpty()) out.add("127.0.0.1");
        return out;
    }

    /** 当前在线可用 IPv4 集合；枚举异常返回 null（此时不裁剪，交给 SDK 校验）。 */
    private static Set<String> onlineIpsOrNull() {
        try {
            Set<String> online = new HashSet<String>();
            List<EgmNetworkInterface> ifaces = EgmNetworks.INSTANCE.list();
            if (ifaces == null) return null;
            for (EgmNetworkInterface ni : ifaces) {
                if (ni == null || ni.getAddresses() == null) continue;
                for (EgmNetworkAddress a : ni.getAddresses()) {
                    if (a == null || a.getAddress() == null || a.getAddress().isEmpty()) continue;
                    String norm = normalizeIpOrNull(a.getAddress());
                    if (norm != null) online.add(norm);
                }
            }
            return online.isEmpty() ? null : online;
        } catch (Throwable t) {
            return null;
        }
    }

    /**
     * 实际生效绑定地址：配置地址中当前在线的具体 IPv4（配置保留离线项）；全部离线时安全回退 127.0.0.1，
     * 避免任一地址不可用导致整个服务绑定回滚失败。
     */
    static List<String> effectiveBindAddresses(List<String> desired) {
        List<String> normalized = normalizeAddressesOrDefault(desired);
        Set<String> online = onlineIpsOrNull();
        if (online == null) return normalized;
        List<String> out = new ArrayList<String>();
        for (String ip : normalized) {
            if (online.contains(ip)) out.add(ip);
        }
        if (out.isEmpty()) out.add("127.0.0.1");
        return out;
    }

    public static String normalizeIpOrNull(String raw) {
        try {
            return EgmNetworks.INSTANCE.validateIpLiteral(raw);
        } catch (Throwable t) {
            return null;
        }
    }

    private static EgmStatus status() {
        EgmServer server = sServer;
        if (server == null) return null;
        try {
            return server.status();
        } catch (Throwable ignored) {
            return null;
        }
    }

    // ======================================================================================
    // 内部：端口预探测（纯 IPv4 具体地址）
    // ======================================================================================

    private static int clampPort(int port) {
        if (port < 1024 || port > 65535) return ModuleConfig.DEFAULT_PORT;
        return port;
    }

    private static Integer pickCandidatePort(int searchStart, List<String> addresses, Set<Integer> excluded) {
        if (!excluded.contains(searchStart) && searchStart >= 1024 && searchStart <= 65535 && isPortBindable(searchStart, addresses)) {
            return searchStart;
        }
        for (int step = 1; step <= 64; step++) {
            int p = searchStart + step;
            if (p > 65535) p = 1024 + (p - 65536);
            if (p < 1024) p = 1024;
            if (excluded.contains(p)) continue;
            if (isPortBindable(p, addresses)) return p;
        }
        for (int p = searchStart + 65; p <= Math.min(65535, searchStart + 512); p++) {
            if (excluded.contains(p)) continue;
            if (isPortBindable(p, addresses)) return p;
        }
        return null;
    }

    private static boolean isPortBindable(int port, List<String> addresses) {
        if (addresses == null || addresses.isEmpty()) return false;
        for (String h : addresses) {
            ServerSocket ss = null;
            try {
                ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress(h, port), 1);
            } catch (Throwable t) {
                return false;
            } finally {
                if (ss != null) {
                    try {
                        ss.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
        return true;
    }

    private static boolean isAddrInUseError(String lowerMsg) {
        return lowerMsg != null
                && (lowerMsg.contains("already in use") || lowerMsg.contains("eaddrinuse") || lowerMsg.contains("addrinuse"));
    }

    private static boolean isAddrNotAvailError(String lowerMsg) {
        return lowerMsg != null
                && (lowerMsg.contains("cannot assign requested address")
                || lowerMsg.contains("eaddrnotavail") || lowerMsg.contains("addrnotavail"));
    }

    // ======================================================================================
    // 网络漂移防抖回调（监听地址上线/离线后按有效绑定列表重绑）
    // ======================================================================================

    private static void reconcileNetworkDriftLocked() {
        try {
            if (!sDesiredEnabled || sStarting) return;
            EgmServer server = sServer;
            if (server == null || !server.isRunning()) return;
            List<String> want = effectiveBindAddresses(sDesiredAddresses);
            List<String> cur = new ArrayList<String>();
            try {
                List<String> bound = server.getBindAddresses();
                if (bound != null) cur = normalizeAddresses(bound);
            } catch (Throwable ignored) {
            }
            if (!new HashSet<String>(want).equals(new HashSet<String>(cur))) {
                Log.i(TAG, "network drift reconciled via NetworkCallback: cur=" + cur + " -> want=" + want);
                restartLocked();
            }
        } catch (Throwable t) {
            Log.w(TAG, "reconcileNetworkDrift failed: " + t.getMessage());
        }
    }

    private static void scheduleNetworkSync() {
        try {
            Handler h = sNetHandler;
            if (h != null) {
                h.removeCallbacks(sNetSyncRunnable);
                h.postDelayed(sNetSyncRunnable, NET_DEBOUNCE_MS);
            }
        } catch (Throwable ignored) {
        }
    }

    private static void ensureNetworkCallbackLocked() {
        if (sNetCallbackRegistered) return;
        Context ctx = sAppContext;
        if (ctx == null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            if (sNetThread == null) {
                sNetThread = new HandlerThread("egobs-egm-net");
                sNetThread.start();
                sNetHandler = new Handler(sNetThread.getLooper());
            }
            if (sNetCallback == null) {
                sNetCallback = new ConnectivityManager.NetworkCallback() {
                    @Override
                    public void onAvailable(Network network) {
                        scheduleNetworkSync();
                    }

                    @Override
                    public void onLost(Network network) {
                        scheduleNetworkSync();
                    }

                    @Override
                    public void onCapabilitiesChanged(Network network, NetworkCapabilities networkCapabilities) {
                        scheduleNetworkSync();
                    }

                    @Override
                    public void onLinkPropertiesChanged(Network network, LinkProperties linkProperties) {
                        scheduleNetworkSync();
                    }
                };
            }
            cm.registerNetworkCallback(new NetworkRequest.Builder().build(), sNetCallback, sNetHandler);
            sNetCallbackRegistered = true;
            Log.i(TAG, "NetworkCallback registered for bind address drift reconciliation (debounce " + NET_DEBOUNCE_MS + "ms)");
        } catch (Throwable t) {
            Log.w(TAG, "register NetworkCallback failed: " + t.getMessage());
        }
    }
}
