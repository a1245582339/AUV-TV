package com.auv.spider;

import android.app.Application;
import android.content.Context;
import com.github.catvod.crawler.Spider;
import com.googlecode.d2j.dex.Dex2jar;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

public class SpiderJarManager {
    private static final String[] PARENT_FIRST_PREFIXES = new String[]{
        "java.", "javax.", "jdk.", "sun.", "com.sun.", "org.w3c.", "org.xml.", "org.ietf.",
        "android.",
        "com.github.catvod.crawler.",
        "com.github.catvod.en.NetPan",
        "com.auv.spider.",
        "okhttp3.", "okio.",
        "com.google.gson.",
        "org.json.",
        "org.jsoup.",
        "kotlin."
    };

    private static final int MAX_LOADED_SPIDERS = 48;
    private static final long CALL_TIMEOUT_SEC = 14L;

    private final File cacheDir;
    private final Application appContext;
    private final OkHttpClient httpClient;
    private final ExecutorService executor;

    private final ConcurrentHashMap<String, LoadedJar> loadedJars = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> unsupportedJars = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> unsupportedSpiders = new ConcurrentHashMap<>();
    private final Map<String, SpiderEntry> spiderCache = Collections.synchronizedMap(
        new LinkedHashMap<>(32, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, SpiderEntry> eldest) {
                if (size() > MAX_LOADED_SPIDERS) {
                    try { eldest.getValue().spider.destroy(); } catch (Throwable ignored) {}
                    return true;
                }
                return false;
            }
        }
    );

    private volatile LoadedJar latestActiveJar = null;

    static class LoadedJar {
        final String jarKey;
        final String jarUrl;
        final File jvmJarFile;
        final URLClassLoader classLoader;
        final Object initLock = new Object();
        volatile boolean initAttempted = false;

        LoadedJar(String jarKey, String jarUrl, File jvmJarFile, URLClassLoader classLoader) {
            this.jarKey = jarKey;
            this.jarUrl = jarUrl;
            this.jvmJarFile = jvmJarFile;
            this.classLoader = classLoader;
        }
    }

    static class SpiderEntry {
        final LoadedJar jar;
        final Spider spider;
        final String api;

        SpiderEntry(LoadedJar jar, Spider spider, String api) {
            this.jar = jar;
            this.spider = spider;
            this.api = api;
        }
    }

    public static class InvokeResult {
        public final boolean ok;
        public final boolean fallback;
        public final String reason;
        public final String error;
        public final String rawJson;
        public final long elapsedMs;

        private InvokeResult(boolean ok, boolean fallback, String reason, String error, String rawJson, long elapsedMs) {
            this.ok = ok;
            this.fallback = fallback;
            this.reason = reason;
            this.error = error;
            this.rawJson = rawJson;
            this.elapsedMs = elapsedMs;
        }

        public static InvokeResult success(String rawJson, long elapsedMs) {
            return new InvokeResult(true, false, "ok", null, rawJson, elapsedMs);
        }

        public static InvokeResult fallback(String reason, String error, long elapsedMs) {
            return new InvokeResult(false, true, reason, error, null, elapsedMs);
        }

        public JSONObject toJson() {
            JSONObject obj = new JSONObject();
            obj.put("ok", ok);
            obj.put("fallback", fallback);
            obj.put("reason", reason == null ? "" : reason);
            if (error != null) obj.put("error", error);
            if (rawJson != null) obj.put("raw", rawJson);
            obj.put("elapsedMs", elapsedMs);
            return obj;
        }
    }

    static class SpiderJarClassLoader extends URLClassLoader {
        SpiderJarClassLoader(URL[] urls, ClassLoader parent) {
            super(urls, parent);
        }

        @Override
        protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            synchronized (getClassLoadingLock(name)) {
                Class<?> c = findLoadedClass(name);
                if (c != null) {
                    if (resolve) resolveClass(c);
                    return c;
                }
                for (String prefix : PARENT_FIRST_PREFIXES) {
                    if (name.startsWith(prefix)) {
                        return super.loadClass(name, resolve);
                    }
                }
                try {
                    c = findClass(name);
                    if (resolve) resolveClass(c);
                    return c;
                } catch (ClassNotFoundException ignored) {
                    return super.loadClass(name, resolve);
                }
            }
        }
    }

    public SpiderJarManager(File cacheDir) {
        this.cacheDir = cacheDir;
        this.cacheDir.mkdirs();
        File runtimeDir = new File(cacheDir, "runtime-env");
        Context.setBaseDir(runtimeDir);
        android.os.Environment.setRootDir(new File(runtimeDir, "sdcard"));
        this.appContext = new Application();
        this.httpClient = new OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build();
        this.executor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "auv-spider-exec");
            t.setDaemon(true);
            return t;
        });
    }

    public int getCachedJarCount() { return loadedJars.size(); }
    public int getLoadedSpiderCount() { return spiderCache.size(); }

    public InvokeResult invoke(JSONObject req) {
        long t0 = System.currentTimeMillis();
        String rawJarUrl = req.optString("jarUrl", "").trim();
        String api = req.optString("api", "").trim();
        String action = req.optString("action", "").trim().toLowerCase(Locale.ROOT);
        String ext = extractExtString(req.opt("ext"));

        if (rawJarUrl.isEmpty() || !api.startsWith("csp_") || action.isEmpty()) {
            return InvokeResult.fallback("invalid_request", "Missing jarUrl, csp_* api, or action", elapsed(t0));
        }

        String normalizedJarSpec = rawJarUrl;
        String downloadUrl = stripMd5Suffix(rawJarUrl);
        if (!downloadUrl.startsWith("http://") && !downloadUrl.startsWith("https://")) {
            return InvokeResult.fallback("unsupported_jar_scheme", "Only http(s) spider jars are supported", elapsed(t0));
        }

        String jarKey = sha256Hex(normalizedJarSpec);
        String knownJarReason = unsupportedJars.get(jarKey);
        if (knownJarReason != null) {
            return InvokeResult.fallback(knownJarReason, "Cached unsupported spider jar (" + knownJarReason + ")", elapsed(t0));
        }

        String spiderNegKey = jarKey + "::" + api;
        String knownSpiderReason = unsupportedSpiders.get(spiderNegKey);
        if (knownSpiderReason != null) {
            return InvokeResult.fallback(knownSpiderReason, "Cached unsupported spider class (" + knownSpiderReason + ")", elapsed(t0));
        }

        LoadedJar loadedJar;
        try {
            loadedJar = getOrLoadJar(jarKey, downloadUrl);
        } catch (UnsupportedJarException uje) {
            unsupportedJars.put(jarKey, uje.reason);
            return InvokeResult.fallback(uje.reason, uje.getMessage(), elapsed(t0));
        } catch (Throwable t) {
            return InvokeResult.fallback("jar_load_error", shortErr(t), elapsed(t0));
        }

        latestActiveJar = loadedJar;
        String instanceKey = jarKey + "::" + api + "::" + sha256Hex(ext);
        Future<InvokeResult> fut = executor.submit(() -> executeAction(loadedJar, spiderNegKey, instanceKey, api, ext, action, req, t0));
        try {
            return fut.get(CALL_TIMEOUT_SEC, TimeUnit.SECONDS);
        } catch (TimeoutException te) {
            fut.cancel(true);
            return InvokeResult.fallback("timeout", "Java spider call exceeded " + CALL_TIMEOUT_SEC + "s", elapsed(t0));
        } catch (Throwable t) {
            Throwable cause = t.getCause() != null ? t.getCause() : t;
            return InvokeResult.fallback("execution_error", shortErr(cause), elapsed(t0));
        }
    }

    private InvokeResult executeAction(
        LoadedJar loadedJar,
        String spiderNegKey,
        String instanceKey,
        String api,
        String ext,
        String action,
        JSONObject req,
        long t0
    ) {
        ClassLoader prevCl = Thread.currentThread().getContextClassLoader();
        Thread.currentThread().setContextClassLoader(loadedJar.classLoader);
        try {
            SpiderEntry entry = spiderCache.get(instanceKey);
            if (entry == null) {
                entry = createAndInitSpider(loadedJar, spiderNegKey, api, ext);
                if (entry == null) {
                    String reason = unsupportedSpiders.getOrDefault(spiderNegKey, "class_not_found");
                    return InvokeResult.fallback(reason, "Spider class unavailable in jar: " + api, elapsed(t0));
                }
                spiderCache.put(instanceKey, entry);
            }

            Spider spider = entry.spider;
            String out;
            switch (action) {
                case "home": {
                    boolean filter = req.optBoolean("filter", true);
                    out = spider.homeContent(filter);
                    break;
                }
                case "home_video": {
                    out = spider.homeVideoContent();
                    break;
                }
                case "category": {
                    String tid = req.optString("tid", "");
                    String pg = req.optString("page", "1");
                    boolean filter = req.optBoolean("filter", false);
                    HashMap<String, String> extendMap = new HashMap<>();
                    JSONObject extObj = req.optJSONObject("extend");
                    if (extObj != null) {
                        for (String k : extObj.keySet()) {
                            extendMap.put(k, extObj.optString(k, ""));
                        }
                    }
                    out = spider.categoryContent(tid, pg, filter, extendMap);
                    break;
                }
                case "search": {
                    String keyword = req.optString("keyword", "");
                    boolean quick = req.optBoolean("quick", false);
                    String pg = req.optString("page", "");
                    out = pg.isEmpty() ? spider.searchContent(keyword, quick) : spider.searchContent(keyword, quick, pg);
                    break;
                }
                case "detail": {
                    JSONArray idsArr = req.optJSONArray("ids");
                    List<String> ids = new ArrayList<>();
                    if (idsArr != null) {
                        for (int i = 0; i < idsArr.length(); i++) {
                            String v = idsArr.optString(i, "");
                            if (!v.isEmpty()) ids.add(v);
                        }
                    } else {
                        String singleId = req.optString("id", "");
                        if (!singleId.isEmpty()) ids.add(singleId);
                    }
                    out = spider.detailContent(ids);
                    break;
                }
                case "play": {
                    String flag = req.optString("flag", "");
                    String playId = req.optString("playId", "");
                    List<String> vipFlags = new ArrayList<>();
                    JSONArray vf = req.optJSONArray("vipFlags");
                    if (vf != null) {
                        for (int i = 0; i < vf.length(); i++) vipFlags.add(vf.optString(i, ""));
                    }
                    out = spider.playerContent(flag, playId, vipFlags);
                    break;
                }
                default:
                    return InvokeResult.fallback("unknown_action", "Unsupported action: " + action, elapsed(t0));
            }

            if (out == null || out.trim().isEmpty()) {
                return InvokeResult.fallback("empty_response", "Spider returned empty output for " + action, elapsed(t0));
            }
            return InvokeResult.success(out, elapsed(t0));
        } catch (ClassFormatError | UnsatisfiedLinkError e) {
            unsupportedSpiders.put(spiderNegKey, "native_dex2c");
            return InvokeResult.fallback("native_dex2c", shortErr(e), elapsed(t0));
        } catch (NoClassDefFoundError | ClassNotFoundException e) {
            unsupportedSpiders.put(spiderNegKey, "missing_class");
            return InvokeResult.fallback("missing_class", shortErr(e), elapsed(t0));
        } catch (Throwable t) {
            return InvokeResult.fallback("spider_runtime_error", shortErr(t), elapsed(t0));
        } finally {
            Thread.currentThread().setContextClassLoader(prevCl);
        }
    }

    private SpiderEntry createAndInitSpider(LoadedJar loadedJar, String spiderNegKey, String api, String ext) throws Exception {
        String simpleName = api.substring(4);
        String className = "com.github.catvod.spider." + simpleName;
        Class<?> cls;
        try {
            cls = loadedJar.classLoader.loadClass(className);
        } catch (ClassFormatError | UnsatisfiedLinkError e) {
            unsupportedSpiders.put(spiderNegKey, "native_dex2c");
            return null;
        } catch (ClassNotFoundException | NoClassDefFoundError e) {
            unsupportedSpiders.put(spiderNegKey, "class_not_found");
            return null;
        }

        // Check for Dex2C / native methods
        try {
            for (Method m : cls.getDeclaredMethods()) {
                if (Modifier.isNative(m.getModifiers())) {
                    unsupportedSpiders.put(spiderNegKey, "native_dex2c");
                    return null;
                }
            }
        } catch (Throwable t) {
            unsupportedSpiders.put(spiderNegKey, "link_error");
            return null;
        }

        Object inst = cls.getDeclaredConstructor().newInstance();
        if (!(inst instanceof Spider)) {
            unsupportedSpiders.put(spiderNegKey, "not_a_spider");
            return null;
        }

        Spider spider = (Spider) inst;
        if (ext != null && !ext.isEmpty()) {
            spider.init(appContext, ext);
        } else {
            spider.init(appContext);
        }
        return new SpiderEntry(loadedJar, spider, api);
    }

    public Object[] handleProxy(Map<String, String> params) {
        LoadedJar jar = latestActiveJar;
        if (jar == null) return null;
        ClassLoader prevCl = Thread.currentThread().getContextClassLoader();
        Thread.currentThread().setContextClassLoader(jar.classLoader);
        try {
            Class<?> proxyCls = jar.classLoader.loadClass("com.github.catvod.spider.Proxy");
            Method m = proxyCls.getMethod("proxy", Map.class);
            Object res = m.invoke(null, params);
            if (res instanceof Object[]) {
                return (Object[]) res;
            }
        } catch (Throwable ignored) {
            // Try matching loaded spider's proxyLocal
            String target = params.getOrDefault("do", "");
            synchronized (spiderCache) {
                for (SpiderEntry e : spiderCache.values()) {
                    if (e.api.equalsIgnoreCase("csp_" + target) || e.api.equalsIgnoreCase(target)) {
                        try {
                            Object[] res = e.spider.proxyLocal(params);
                            if (res != null) return res;
                        } catch (Throwable ignored2) {}
                    }
                }
            }
        } finally {
            Thread.currentThread().setContextClassLoader(prevCl);
        }
        return null;
    }

    private LoadedJar getOrLoadJar(String jarKey, String downloadUrl) throws Exception {
        LoadedJar existing = loadedJars.get(jarKey);
        if (existing != null) return existing;

        synchronized (this) {
            existing = loadedJars.get(jarKey);
            if (existing != null) return existing;

            File guardMarker = new File(cacheDir, jarKey + ".guard");
            if (guardMarker.exists()) {
                throw new UnsupportedJarException("native_so_guard", "Jar uses Android native ELF *Guard protection");
            }

            File jvmJarFile = new File(cacheDir, jarKey + ".jvm.jar");
            if (!jvmJarFile.exists() || jvmJarFile.length() < 128) {
                downloadAndConvertJar(jarKey, downloadUrl, jvmJarFile, guardMarker);
            }

            SpiderJarClassLoader cl = new SpiderJarClassLoader(
                new URL[]{jvmJarFile.toURI().toURL()},
                SpiderJarManager.class.getClassLoader()
            );
            LoadedJar lj = new LoadedJar(jarKey, downloadUrl, jvmJarFile, cl);
            ensureJarInit(lj);
            loadedJars.put(jarKey, lj);
            return lj;
        }
    }

    private void ensureJarInit(LoadedJar lj) {
        synchronized (lj.initLock) {
            if (lj.initAttempted) return;
            lj.initAttempted = true;
            ClassLoader prevCl = Thread.currentThread().getContextClassLoader();
            Thread.currentThread().setContextClassLoader(lj.classLoader);
            try {
                Class<?> initCls = lj.classLoader.loadClass("com.github.catvod.spider.Init");
                try {
                    Method initMethod = initCls.getMethod("init", Context.class);
                    initMethod.invoke(null, appContext);
                } catch (Throwable ignored) {
                    // Even if Init.init fails on optional native helper, ensure Init.get().f is populated
                    try {
                        Object initInst = initCls.getMethod("get").invoke(null);
                        for (Field f : initCls.getDeclaredFields()) {
                            if (Application.class.isAssignableFrom(f.getType()) || Context.class.isAssignableFrom(f.getType())) {
                                f.setAccessible(true);
                                if (f.get(initInst) == null) {
                                    f.set(initInst, appContext);
                                }
                            }
                        }
                    } catch (Throwable ignored2) {}
                }
            } catch (Throwable ignored) {
                // Jar has no Init class
            } finally {
                Thread.currentThread().setContextClassLoader(prevCl);
            }
        }
    }

    private void downloadAndConvertJar(String jarKey, String downloadUrl, File targetJvmJar, File guardMarker) throws Exception {
        Request request = new Request.Builder()
            .url(downloadUrl)
            .header("User-Agent", "okhttp/3.15")
            .build();
        byte[] rawBytes;
        try (Response resp = httpClient.newCall(request).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                throw new IOException("Failed to download spider jar HTTP " + resp.code());
            }
            rawBytes = resp.body().bytes();
        }

        int pkIdx = findZipMagic(rawBytes);
        if (pkIdx < 0) {
            throw new IOException("Downloaded spider payload is not a valid ZIP/JAR archive");
        }

        File rawZipFile = new File(cacheDir, jarKey + ".raw.jar");
        try (FileOutputStream fos = new FileOutputStream(rawZipFile)) {
            fos.write(rawBytes, pkIdx, rawBytes.length - pkIdx);
        }

        try {
            boolean hasDex = false;
            boolean hasClasses = false;
            boolean hasGuardSo = false;
            boolean hasGuardPayload = false;
            List<String> nonDexResources = new ArrayList<>();

            try (ZipFile zf = new ZipFile(rawZipFile)) {
                Enumeration<? extends ZipEntry> entries = zf.entries();
                while (entries.hasMoreElements()) {
                    ZipEntry ze = entries.nextElement();
                    String name = ze.getName();
                    String lower = name.toLowerCase(Locale.ROOT);
                    if (lower.equals("classes.dex") || lower.matches("classes\\d+\\.dex")) {
                        hasDex = true;
                    } else if (lower.endsWith(".class")) {
                        hasClasses = true;
                    } else {
                        if (lower.startsWith("assets/") && lower.endsWith(".so") && lower.contains("guard")) {
                            hasGuardSo = true;
                        }
                        if (lower.startsWith("assets/") && lower.endsWith(".guard")) {
                            hasGuardPayload = true;
                        }
                        if (!ze.isDirectory() && !lower.startsWith("meta-inf/")) {
                            nonDexResources.add(name);
                        }
                    }
                }
            }

            if (hasGuardSo && hasGuardPayload) {
                Files.writeString(guardMarker.toPath(), "native_so_guard", StandardCharsets.UTF_8);
                throw new UnsupportedJarException("native_so_guard", "Jar is encrypted with Android ARM native *Guard (.so)");
            }

            if (hasDex) {
                File convertedTmp = new File(cacheDir, jarKey + ".d2j.tmp.jar");
                Files.deleteIfExists(convertedTmp.toPath());
                Dex2jar.from(rawZipFile)
                    .skipDebug(true)
                    .to(convertedTmp.toPath());

                // Also inspect converted jar: if ALL spider classes end in Guard / DexNative -> mark native_so_guard
                if (isGuardOnlyConvertedJar(convertedTmp)) {
                    Files.deleteIfExists(convertedTmp.toPath());
                    Files.writeString(guardMarker.toPath(), "native_so_guard", StandardCharsets.UTF_8);
                    throw new UnsupportedJarException("native_so_guard", "Converted jar contains only *Guard native stubs");
                }

                // Merge assets/ resources from rawZipFile into converted jar if any exist
                File finalTmp = new File(cacheDir, jarKey + ".jvm.tmp.jar");
                if (nonDexResources.isEmpty()) {
                    Files.move(convertedTmp.toPath(), finalTmp.toPath(), StandardCopyOption.REPLACE_EXISTING);
                } else {
                    mergeJarWithResources(convertedTmp, rawZipFile, nonDexResources, finalTmp);
                    Files.deleteIfExists(convertedTmp.toPath());
                }
                Files.move(finalTmp.toPath(), targetJvmJar.toPath(), StandardCopyOption.REPLACE_EXISTING);
            } else if (hasClasses) {
                Files.copy(rawZipFile.toPath(), targetJvmJar.toPath(), StandardCopyOption.REPLACE_EXISTING);
            } else {
                throw new IOException("Spider jar contains neither classes.dex nor JVM .class files");
            }
        } finally {
            rawZipFile.delete();
        }
    }

    private boolean isGuardOnlyConvertedJar(File jvmJar) {
        int spiderTotal = 0;
        int guardStubs = 0;
        try (ZipFile zf = new ZipFile(jvmJar)) {
            Enumeration<? extends ZipEntry> en = zf.entries();
            while (en.hasMoreElements()) {
                String name = en.nextElement().getName();
                if (name.startsWith("com/github/catvod/spider/") && name.endsWith(".class") && !name.contains("$")) {
                    String simple = name.substring("com/github/catvod/spider/".length(), name.length() - 6);
                    if (simple.equals("Init") || simple.equals("Proxy")) continue;
                    spiderTotal++;
                    if (simple.endsWith("Guard")) guardStubs++;
                }
            }
        } catch (Exception ignored) {
            return false;
        }
        return spiderTotal > 0 && guardStubs == spiderTotal;
    }

    private void mergeJarWithResources(File d2jJar, File rawJar, List<String> resourceNames, File outJar) throws IOException {
        Set<String> written = new HashSet<>();
        try (ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(outJar)))) {
            try (ZipFile zf = new ZipFile(d2jJar)) {
                Enumeration<? extends ZipEntry> en = zf.entries();
                while (en.hasMoreElements()) {
                    ZipEntry ze = en.nextElement();
                    if (ze.isDirectory() || !written.add(ze.getName())) continue;
                    zos.putNextEntry(new ZipEntry(ze.getName()));
                    try (InputStream is = zf.getInputStream(ze)) {
                        is.transferTo(zos);
                    }
                    zos.closeEntry();
                }
            }
            try (ZipFile zf = new ZipFile(rawJar)) {
                for (String resName : resourceNames) {
                    if (!written.add(resName)) continue;
                    ZipEntry ze = zf.getEntry(resName);
                    if (ze == null || ze.isDirectory()) continue;
                    zos.putNextEntry(new ZipEntry(resName));
                    try (InputStream is = zf.getInputStream(ze)) {
                        is.transferTo(zos);
                    }
                    zos.closeEntry();
                }
            }
        }
    }

    private static int findZipMagic(byte[] bytes) {
        for (int i = 0; i + 3 < bytes.length; i++) {
            if (bytes[i] == 0x50 && bytes[i + 1] == 0x4B && bytes[i + 2] == 0x03 && bytes[i + 3] == 0x04) {
                return i;
            }
        }
        return -1;
    }

    private static String stripMd5Suffix(String raw) {
        int idx = raw.indexOf(';');
        return idx >= 0 ? raw.substring(0, idx).trim() : raw.trim();
    }

    private static String extractExtString(Object ext) {
        if (ext == null || ext == JSONObject.NULL) return "";
        if (ext instanceof String) return (String) ext;
        return ext.toString();
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] dig = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(dig.length * 2);
            for (byte b : dig) sb.append(String.format("%02x", b));
            return sb.toString().substring(0, 24);
        } catch (Exception e) {
            return Integer.toHexString(input.hashCode());
        }
    }

    private static long elapsed(long t0) {
        return Math.max(0L, System.currentTimeMillis() - t0);
    }

    private static String shortErr(Throwable t) {
        if (t == null) return "unknown error";
        Throwable root = t;
        while (root.getCause() != null && root.getCause() != root) root = root.getCause();
        String msg = root.getMessage();
        String s = root.getClass().getSimpleName() + (msg != null && !msg.isEmpty() ? ": " + msg : "");
        return s.length() > 220 ? s.substring(0, 220) + "..." : s;
    }

    static class UnsupportedJarException extends Exception {
        final String reason;
        UnsupportedJarException(String reason, String message) {
            super(message);
            this.reason = reason;
        }
    }
}
