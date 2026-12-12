package com.yanfield.mobile;

import android.os.Bundle;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        lockWebViewTextZoom();
        publishSafeAreaInsets();
    }

    /** One UI 等系统的字体放大不应撑破布局：固定 WebView 文本缩放基准。 */
    private void lockWebViewTextZoom() {
        if (bridge == null || bridge.getWebView() == null) return;
        WebSettings settings = bridge.getWebView().getSettings();
        settings.setTextZoom(100);
    }

    /**
     * Android WebView 不实现 env(safe-area-inset-*)，恒为 0，安全区只能由原生注入。
     * 只读取不消费 insets：原样返回，内容仍铺满全屏，留白交给 CSS 变量。
     */
    private void publishSafeAreaInsets() {
        final View content = findViewById(android.R.id.content);
        if (content == null) return;
        final float density = getResources().getDisplayMetrics().density > 0
                ? getResources().getDisplayMetrics().density
                : 1f;
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            int topDp = Math.round(bars.top / density);
            int bottomDp = Math.round(bars.bottom / density);
            String js = "window.__YF_NATIVE_INSETS__={top:" + topDp + ",bottom:" + bottomDp + "};"
                    + "window.dispatchEvent(new CustomEvent('yf-native-insets'));";
            if (bridge != null && bridge.getWebView() != null) {
                final WebView webView = bridge.getWebView();
                webView.post(() -> webView.evaluateJavascript(js, null));
            }
            return windowInsets;
        });
    }
}
