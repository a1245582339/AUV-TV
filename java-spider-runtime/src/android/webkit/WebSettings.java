package android.webkit;

public class WebSettings {
    public static final int MIXED_CONTENT_ALWAYS_ALLOW = 0;
    public static final int LOAD_NO_CACHE = 2;
    private String ua = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";

    public void setJavaScriptEnabled(boolean flag) {}
    public void setDomStorageEnabled(boolean flag) {}
    public void setUseWideViewPort(boolean use) {}
    public void setLoadWithOverviewMode(boolean overview) {}
    public void setBlockNetworkImage(boolean flag) {}
    public void setMixedContentMode(int mode) {}
    public void setCacheMode(int mode) {}
    public void setUserAgentString(String ua) { if (ua != null) this.ua = ua; }
    public String getUserAgentString() { return ua; }
}
