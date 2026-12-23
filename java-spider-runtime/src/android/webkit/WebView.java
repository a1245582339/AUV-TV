package android.webkit;

import android.content.Context;
import android.view.ViewGroup;
import java.util.Map;

public class WebView extends ViewGroup {
    private final WebSettings settings = new WebSettings();

    public WebView(Context context) { super(context); }
    public WebSettings getSettings() { return settings; }
    public void setWebViewClient(WebViewClient client) {}
    public void loadUrl(String url) {}
    public void loadUrl(String url, Map<String, String> additionalHttpHeaders) {}
    public void loadDataWithBaseURL(String baseUrl, String data, String mimeType, String encoding, String historyUrl) {}
    public void evaluateJavascript(String script, ValueCallback<String> resultCallback) {
        if (resultCallback != null) resultCallback.onReceiveValue("null");
    }
    public void stopLoading() {}
    public void destroy() {}
}
