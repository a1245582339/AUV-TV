package android.webkit;

public class URLUtil {
    public static boolean isHttpUrl(String url) { return url != null && url.startsWith("http://"); }
    public static boolean isHttpsUrl(String url) { return url != null && url.startsWith("https://"); }
    public static boolean isNetworkUrl(String url) { return isHttpUrl(url) || isHttpsUrl(url); }
    public static boolean isValidUrl(String url) { return url != null && (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("file://")); }
    public static String guessFileName(String url, String contentDisposition, String mimeType) {
        if (url == null) return "download";
        int q = url.indexOf('?');
        String clean = q >= 0 ? url.substring(0, q) : url;
        int slash = clean.lastIndexOf('/');
        return slash >= 0 && slash + 1 < clean.length() ? clean.substring(slash + 1) : "download";
    }
}
