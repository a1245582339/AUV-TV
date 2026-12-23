package com.github.catvod.en;

import com.github.catvod.crawler.Spider;
import org.json.JSONObject;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Pure-Java shim for Dex2C-packed com.github.catvod.en.NetPan base class.
 * Allows pure-Java VOD spiders that only inherit NetPan (e.g. GuaZi, Ikanbot,
 * JuheShortDrama, Huya, Douyu, Youtube, Emby) to load cleanly on desktop JVM.
 */
public class NetPan extends Spider {
    public static final Pattern a = Pattern.compile("(https?://[^\\s\"'<>]+)");
    public static JSONObject k = new JSONObject();

    public NetPan() {
        super();
    }

    public static boolean isNetPan(String url) { return false; }
    public static boolean isQuark(String url) { return url != null && url.contains("pan.quark.cn"); }
    public static boolean isUc(String url) { return url != null && url.contains("drive.uc.cn"); }
    public static boolean isAliPan(String url) { return url != null && (url.contains("alipan.com") || url.contains("aliyundrive.com")); }
    public static boolean isBaidu(String url) { return url != null && url.contains("pan.baidu.com"); }
    public static boolean isYun115(String url) { return url != null && url.contains("115"); }
    public static boolean isYun123(String url) { return url != null && url.contains("123pan"); }
    public static boolean isYunPan139(String url) { return url != null && url.contains("caiyun.139.com"); }
    public static boolean isYunPan189(String url) { return url != null && url.contains("cloud.189.cn"); }
    public static boolean isXunlei(String url) { return url != null && url.contains("pan.xunlei.com"); }
    public static boolean isGuangYa(String url) { return false; }
    public static boolean containPuHua() { return false; }
    public static String extractNetName(String url) { return ""; }
    public static String getNetPanType(String url) { return ""; }
    public static String getYunPanPic(String url) { return ""; }
    public static List<String> filterNetPanLinks(List<String> list, Integer limit) {
        return list == null ? Collections.emptyList() : list;
    }
    public static List<String> findMatches(String text, String regex) { return Collections.emptyList(); }
    public static void initOrder(List<String> list) {}
    public static void initOrderByVodId(List<String> list) {}
    public static void initProxy(JSONObject obj) {}
    public static void initTg(boolean flag, JSONObject obj) {}
    public static void writeTvTg() {}
    public static Object[] proxy(Map<String, String> params) { return null; }

    public String detailContent(String id, String name, List<String> urls) { return ""; }
    public String detailContentVodPlayFrom(List<String> urls) { return ""; }
    public String detailContentVodPlayUrl(String id, List<String> urls) { return ""; }
}
