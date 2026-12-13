package com.yanfield.mobile;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

/**
 * Android 15 / One UI 7 Edge-to-Edge 适配：
 * - 监听 systemBars | displayCutout | ime，为根容器应用原生安全内边距
 *   （底部取 max(手势条, 软键盘)），内容不再与状态栏 / 挖孔 / 手势条重叠；
 * - 返回 CONSUMED 避免子视图二次消费；前端 nativePadding 模式只取基础留白，杜绝双倍安全区；
 * - YFNativeInsets  JavascriptInterface 在 document start 即可用，
 *   根治 evaluateJavascript 在页面加载前被丢弃的时序问题；
 * - setSystemBarsAppearance 同步状态栏 / 导航栏图标对比度与内边距区域背景色（跟随 web 主题）。
 */
public class MainActivity extends BridgeActivity {

    private int insetTop;
    private int insetBottom;
    private int insetLeft;
    private int insetRight;
    private int insetIme;
    private boolean lastLightAppearance = true;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        lockWebViewTextZoom();
        registerInsetsBridge();
        applyWindowInsets();
    }

    /** One UI 等系统的字体放大不应撑破布局：固定 WebView 文本缩放基准。 */
    private void lockWebViewTextZoom() {
        if (bridge == null || bridge.getWebView() == null) return;
        WebSettings settings = bridge.getWebView().getSettings();
        settings.setTextZoom(100);
    }

    private void registerInsetsBridge() {
        if (bridge == null || bridge.getWebView() == null) return;
        bridge.getWebView().addJavascriptInterface(new Object() {
            @JavascriptInterface
            public String getInsetsJson() {
                return "{\"top\":" + insetTop + ",\"bottom\":" + insetBottom
                        + ",\"left\":" + insetLeft + ",\"right\":" + insetRight
                        + ",\"ime\":" + insetIme + ",\"nativePadding\":true}";
            }

            @JavascriptInterface
            public String getSystemBarsAppearance() {
                return String.valueOf(lastLightAppearance);
            }

            @JavascriptInterface
            public void setSystemBarsAppearance(final boolean light, final String background) {
                runOnUiThread(() -> {
                    WindowInsetsControllerCompat controller =
                            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                    controller.setAppearanceLightStatusBars(light);
                    controller.setAppearanceLightNavigationBars(light);
                    lastLightAppearance = light;
                    View content = findViewById(android.R.id.content);
                    if (content != null && background != null) {
                        try {
                            content.setBackgroundColor(Color.parseColor(background));
                        } catch (IllegalArgumentException ignored) {
                            // 颜色格式非法时保持上一次背景
                        }
                    }
                });
            }
        }, "YFNativeInsets");
    }

    private void applyWindowInsets() {
        final View content = findViewById(android.R.id.content);
        if (content == null) return;
        final float density = getResources().getDisplayMetrics().density > 0
                ? getResources().getDisplayMetrics().density
                : 1f;
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            int bottom = Math.max(bars.bottom, ime.bottom);
            insetTop = Math.round(bars.top / density);
            insetBottom = Math.round(bars.bottom / density);
            insetLeft = Math.round(bars.left / density);
            insetRight = Math.round(bars.right / density);
            insetIme = Math.round(ime.bottom / density);
            view.setPadding(bars.left, bars.top, bars.right, bottom);
            pushNativePaddingFlag();
            return WindowInsetsCompat.CONSUMED;
        });
    }

    /** 通知前端进入 nativePadding 模式（前端只取基础留白）；转屏 / 挖孔 / 键盘变化时重推。 */
    private void pushNativePaddingFlag() {
        if (bridge == null || bridge.getWebView() == null) return;
        final WebView webView = bridge.getWebView();
        webView.post(() -> webView.evaluateJavascript(
                "window.__YF_NATIVE_PADDING__=true;window.dispatchEvent(new CustomEvent('yf-native-insets'));",
                null));
    }
}
