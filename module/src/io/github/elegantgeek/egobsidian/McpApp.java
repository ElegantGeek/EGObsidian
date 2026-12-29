package io.github.elegantgeek.egobsidian;

import android.app.Application;

/**
 * 纯注入模块的占位 Application：本 APK 不提供 launcher Activity / 独立 UI，
 * 所有装配都在被注入的 Obsidian 主进程内由 {@link EgObsidianModule} 完成。
 */
public class McpApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
    }
}
