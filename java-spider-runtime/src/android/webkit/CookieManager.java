package android.webkit;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class CookieManager {
    private static final CookieManager INSTANCE = new CookieManager();
    private final Map<String, String> cookies = new ConcurrentHashMap<>();

    public static CookieManager getInstance() { return INSTANCE; }
    public String getCookie(String url) { return url == null ? null : cookies.get(url); }
    public void setCookie(String url, String value) { if (url != null && value != null) cookies.put(url, value); }
    public void setAcceptCookie(boolean accept) {}
    public void setAcceptThirdPartyCookies(WebView webview, boolean accept) {}
    public void flush() {}
    public void removeAllCookies(ValueCallback<Boolean> callback) {
        cookies.clear();
        if (callback != null) callback.onReceiveValue(Boolean.TRUE);
    }
}
