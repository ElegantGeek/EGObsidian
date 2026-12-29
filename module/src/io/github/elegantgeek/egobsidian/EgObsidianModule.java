package io.github.elegantgeek.egobsidian;

import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.lang.reflect.Method;
import java.util.List;

import io.github.libxposed.api.XposedInterface;
import io.github.libxposed.api.XposedModule;
import io.github.libxposed.api.XposedModuleInterface.PackageReadyParam;

/**
 * EGObsidian LSPosed 模块入口（libxposed API 102 / 现代 API）。
 *
 * <p>纯注入、无 launcher、无独立原生 UI：在 {@code md.obsidian} 主进程内装配 EGM 0.7.0 本地 MCP 服务、
 * WebView 桥与 EGLC 0.17.0 本地日志；所有配置只写入 Obsidian 主进程私有 SharedPreferences。</p>
 */
public class EgObsidianModule extends XposedModule {

    static final String TAG = "EgObsidian";
    static final String TARGET_PKG = ModuleConfig.TARGET_PACKAGE;

    private static final Object CONFIG_LOCK = new Object();

    static volatile ClassLoader sAppClassLoader;
    private static volatile Context sAppContext;

    private static final String MAIN_ACTIVITY_CLASS = "md.obsidian.MainActivity";

    private String mProcessName;
    private boolean mMainProcess;
    private boolean mHooksInstalled;
    private Context mAppContext;
    private boolean mConfigLoaded;

    public EgObsidianModule() {
    }

    @Override
    public void onModuleLoaded(ModuleLoadedParam param) {
        try {
            mProcessName = param.getProcessName();
            mMainProcess = mProcessName == null || TARGET_PKG.equals(mProcessName);
            pLog(Log.INFO, TAG, "onModuleLoaded process=" + mProcessName
                    + " api=" + getApiVersion()
                    + " framework=" + getFrameworkName() + "(" + getFrameworkVersionCode() + ")");
        } catch (Throwable t) {
            pLog(Log.ERROR, TAG, "onModuleLoaded failed", t);
        }
    }

    @Override
    public void onPackageReady(PackageReadyParam param) {
        try {
            if (!TARGET_PKG.equals(param.getPackageName())) return;
            if (mHooksInstalled) return;
            mHooksInstalled = true;
            if (!mMainProcess) {
                pLog(Log.INFO, TAG, "onPackageReady skip child process=" + mProcessName);
                return;
            }
            ClassLoader cl = param.getClassLoader();
            sAppClassLoader = cl;
            pLog(Log.INFO, TAG, "onPackageReady pkg=" + param.getPackageName()
                    + " first=" + param.isFirstPackage()
                    + " process=" + mProcessName
                    + " classLoader=" + cl);

            installHooks(cl);
            installLifecycleHooks(cl);
        } catch (Throwable t) {
            pLog(Log.ERROR, TAG, "onPackageReady failed", t);
        }
    }

    /** WebView 捕获与脚本注入 hook。 */
    private void installHooks(ClassLoader cl) {
        // 1) 任意 addJavascriptInterface 调用时捕获 WebView（Capacitor 桥挂载时触发兜底）。
        try {
            Method m = WebView.class.getDeclaredMethod("addJavascriptInterface", Object.class, String.class);
            hook(m).setId("egobs.addJavascriptInterface")
                    .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                    .intercept(chain -> {
                        Object iface = chain.getArg(0);
                        Object ifaceName = chain.getArg(1);
                        Object result = chain.proceed();
                        try {
                            Object self = chain.getThisObject();
                            // 过滤模块自身注入的 EGObsidianNative：否则 attach() 里的
                            // addJavascriptInterface 会再次触发本 hook -> 无限递归 StackOverflow。
                            if (self instanceof WebView
                                    && !WebViewBridge.isOwnInterface(iface,
                                            ifaceName instanceof String ? (String) ifaceName : null)) {
                                WebViewBridge.attach((WebView) self);
                            }
                        } catch (Throwable t) {
                            pLog(Log.ERROR, TAG, "addJavascriptInterface hook error", t);
                        }
                        return result;
                    });
            pLog(Log.INFO, TAG, "hooked WebView.addJavascriptInterface");
        } catch (Throwable t) {
            pLog(Log.ERROR, TAG, "hook WebView.addJavascriptInterface failed", t);
        }

        // 2) onPageFinished：记忆 URL，并兜底确保注入脚本已挂载。
        try {
            Method onPageFinished = findMethod(WebViewClient.class, "onPageFinished", WebView.class, String.class);
            if (onPageFinished != null) {
                hook(onPageFinished).setId("egobs.webViewPageFinished")
                        .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                        .intercept(chain -> {
                            Object res = chain.proceed();
                            try {
                                Object wv = chain.getArg(0);
                                Object url = chain.getArg(1);
                                if (wv instanceof WebView) {
                                    WebView w = (WebView) wv;
                                    String u = url instanceof String ? (String) url : null;
                                    if (u != null) WebViewBridge.rememberUrl(w, u);
                                    if (WebViewBridge.isTrustedObsidianUrl(u)) {
                                        WebViewBridge.attach(w);
                                        ensureScriptInjected(w, u);
                                    } else {
                                        // 非可信页面：不挂接口、不注入脚本，并移除候选。
                                        WebViewBridge.detach(w);
                                    }
                                }
                            } catch (Throwable t) {
                                pLog(Log.ERROR, TAG, "WebViewClient.onPageFinished hook error", t);
                            }
                            return res;
                        });
                pLog(Log.INFO, TAG, "hooked WebViewClient.onPageFinished");
            }
        } catch (Throwable t) {
            pLog(Log.WARN, TAG, "hook WebViewClient.onPageFinished failed: " + t);
        }

        // 3) loadUrl 记忆 URL。
        try {
            Method loadUrl = WebView.class.getDeclaredMethod("loadUrl", String.class);
            hook(loadUrl).setId("egobs.webViewLoadUrl")
                    .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                    .intercept(chain -> {
                        Object self = chain.getThisObject();
                        Object urlArg = chain.getArg(0);
                        Object res = chain.proceed();
                        try {
                            if (self instanceof WebView && urlArg instanceof String) {
                                String u = (String) urlArg;
                                // loadUrl 仅记录 URL；是否 attach/注入由 URL 白名单在 onPageFinished / getCandidates 决定。
                                if (!u.isEmpty()) WebViewBridge.rememberUrl((WebView) self, u);
                            }
                        } catch (Throwable t) {
                            pLog(Log.ERROR, TAG, "WebView.loadUrl hook error", t);
                        }
                        return res;
                    });
            pLog(Log.INFO, TAG, "hooked WebView.loadUrl(String)");
        } catch (Throwable t) {
            pLog(Log.WARN, TAG, "hook WebView.loadUrl(String) failed: " + t);
        }
    }

    /** 页面完成后兜底：仅对可信 http(s)://localhost 页面 evaluate 含 session nonce 的 HeadScript（幂等）。 */
    private void ensureScriptInjected(final WebView webView, String url) {
        if (webView == null) return;
        if (!WebViewBridge.isTrustedObsidianUrl(url)) return;
        try {
            webView.evaluateJavascript(WebViewBridge.buildInjectionScript(), null);
        } catch (Throwable t) {
            pLog(Log.WARN, TAG, "ensureScriptInjected failed: " + t);
        }
    }

    /** 生命周期 hook：尽早拿到 Application Context 并加载配置。 */
    private void installLifecycleHooks(ClassLoader cl) {
        // 0) Application.attach(Context)：最早拿 Context。
        try {
            Method attach = findMethod(android.app.Application.class, "attach", Context.class);
            if (attach != null) {
                hook(attach).setId("egobs.appAttach")
                        .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                        .intercept(chain -> {
                            Object res = chain.proceed();
                            try {
                                Object ctx = chain.getArg(0);
                                if (ctx instanceof Context) {
                                    initConfig((Context) ctx);
                                    applyConfig();
                                }
                            } catch (Throwable t) {
                                pLog(Log.ERROR, TAG, "Application.attach hook error", t);
                            }
                            return res;
                        });
                pLog(Log.INFO, TAG, "hooked Application.attach(Context)");
            }
        } catch (Throwable t) {
            pLog(Log.WARN, TAG, "hook Application.attach failed: " + t);
        }

        // 1) MainActivity onCreate/onResume：刷新配置、记录宿主 Activity。
        try {
            Class<?> activityCls = Class.forName(MAIN_ACTIVITY_CLASS, false, cl);
            Method onCreate = findMethod(activityCls, "onCreate", android.os.Bundle.class);
            if (onCreate != null) {
                hook(onCreate).setId("egobs.activityOnCreate")
                        .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                        .intercept(chain -> {
                            Object res = chain.proceed();
                            try {
                                Object self = chain.getThisObject();
                                if (self instanceof Activity) {
                                    WebViewBridge.setHostActivity((Activity) self);
                                    refreshFromActivity((Activity) self);
                                }
                            } catch (Throwable t) {
                                pLog(Log.ERROR, TAG, "MainActivity.onCreate hook error", t);
                            }
                            return res;
                        });
                pLog(Log.INFO, TAG, "hooked MainActivity.onCreate");
            }
            Method onResume = findMethod(activityCls, "onResume");
            if (onResume != null) {
                hook(onResume).setId("egobs.activityOnResume")
                        .setExceptionMode(XposedInterface.ExceptionMode.PROTECTIVE)
                        .intercept(chain -> {
                            Object res = chain.proceed();
                            try {
                                Object self = chain.getThisObject();
                                if (self instanceof Activity) {
                                    WebViewBridge.setHostActivity((Activity) self);
                                    refreshFromActivity((Activity) self);
                                }
                            } catch (Throwable t) {
                                pLog(Log.ERROR, TAG, "MainActivity.onResume hook error", t);
                            }
                            return res;
                        });
                pLog(Log.INFO, TAG, "hooked MainActivity.onResume");
            }
        } catch (Throwable t) {
            pLog(Log.WARN, TAG, "hook MainActivity lifecycle failed: " + t);
        }
    }

    // ------------------------------------------------------------------------------------------
    // 配置持久化（私有 SharedPreferences；token 不进 vault / 不被 MCP 读到 / 不写日志）
    // ------------------------------------------------------------------------------------------

    private void initConfig(Context ctx) {
        if (!mMainProcess) return;
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        mAppContext = app != null ? app : ctx;
        sAppContext = mAppContext;
        SettingsStore.init(mAppContext);
        EgLogStore.init(mAppContext);
        EgLogStore.setMinLevel(SettingsStore.getLoggingLevel());
        EgmService.initAppContext(mAppContext);
        // 首次加载自动生成并持久化 token。
        SettingsStore.ensureAuthToken();
        mConfigLoaded = true;
    }

    /** 按 SettingsStore 最新配置刷新 EGM 0.7.0 服务与 EGLC 最低级别。 */
    static void applyConfig() {
        synchronized (CONFIG_LOCK) {
            boolean enabled = SettingsStore.getMcpEnabled();
            int port = SettingsStore.getPort();
            List<String> bindAddresses = SettingsStore.getBindAddresses();
            String token = SettingsStore.ensureAuthToken();
            EgLogStore.setMinLevel(SettingsStore.getLoggingLevel());
            EgmService.applyConfig(enabled, port, token, bindAddresses);
            Log.i(TAG, "config applied mcp=" + enabled + " port=" + port
                    + " bindAddresses=" + bindAddresses);
        }
    }

    private void refreshFromActivity(Activity activity) {
        if (!mMainProcess) return;
        if (!mConfigLoaded) {
            initConfig(activity);
            applyConfig();
        }
    }

    // ------------------------------------------------------------------------------------------
    // 对外只读状态（供 EgmService / JS 接口 / 面板读取）
    // ------------------------------------------------------------------------------------------

    static boolean isMcpEnabled() {
        return SettingsStore.getMcpEnabled();
    }

    static Context getAppContext() {
        return sAppContext;
    }

    static String getAuthToken() {
        return SettingsStore.getAuthToken();
    }

    static boolean hasAuthToken() {
        return SettingsStore.hasAuthToken();
    }

    static String getMaskedToken() {
        return SettingsStore.getMaskedToken();
    }

    static String resetAuthToken() {
        synchronized (CONFIG_LOCK) {
            String token = SettingsStore.resetToken();
            EgmService.syncAuthToken(token);
            log("MCP auth token reset");
            return token;
        }
    }

    /** 面板保存 patch 后调用：深合并落盘并同步服务配置。 */
    static JSONObject saveSettingsPatch(String patchJson) {
        synchronized (CONFIG_LOCK) {
            JSONObject out = SettingsStore.savePatch(patchJson);
            if (out == null) return null;
            applyConfig();
            return out;
        }
    }

    // ------------------------------------------------------------------------------------------

    private static Method findMethod(Class<?> cls, String name, Class<?>... params) {
        Class<?> c = cls;
        while (c != null) {
            try {
                return c.getDeclaredMethod(name, params);
            } catch (NoSuchMethodException ignored) {
                c = c.getSuperclass();
            }
        }
        return null;
    }

    static void log(String msg) {
        try {
            Log.i(TAG, msg);
        } catch (Throwable ignored) {
        }
    }

    static void log(String msg, Throwable t) {
        try {
            Log.e(TAG, msg, t);
        } catch (Throwable ignored) {
        }
    }

    private static void pLog(int level, String tag, String msg) {
        try {
            Log.println(level, tag, msg);
        } catch (Throwable ignored) {
        }
    }

    private static void pLog(int level, String tag, String msg, Throwable t) {
        try {
            Log.println(level, tag, msg);
            if (t != null) Log.e(tag, msg, t);
        } catch (Throwable ignored) {
        }
    }
}
