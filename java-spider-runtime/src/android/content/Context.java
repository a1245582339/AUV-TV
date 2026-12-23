package android.content;

import android.content.pm.ApplicationInfo;
import java.io.File;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class Context {
    private static volatile File baseDir = new File(System.getProperty("java.io.tmpdir"), "auv-java-spider");
    private final Map<String, SharedPreferences> prefsMap = new ConcurrentHashMap<>();

    public static void setBaseDir(File dir) {
        if (dir != null) {
            dir.mkdirs();
            new File(dir, "files").mkdirs();
            new File(dir, "cache").mkdirs();
            baseDir = dir;
        }
    }

    public Context() {
        baseDir.mkdirs();
        new File(baseDir, "files").mkdirs();
        new File(baseDir, "cache").mkdirs();
    }

    public Context getApplicationContext() { return this; }
    public String getPackageName() { return "com.fongmi.android.tv"; }
    public File getFilesDir() { return new File(baseDir, "files"); }
    public File getCacheDir() { return new File(baseDir, "cache"); }
    public File getExternalFilesDir(String type) { return getFilesDir(); }
    public File getExternalCacheDir() { return getCacheDir(); }
    public ApplicationInfo getApplicationInfo() { return new ApplicationInfo(baseDir.getAbsolutePath()); }
    public ClassLoader getClassLoader() {
        ClassLoader cl = Thread.currentThread().getContextClassLoader();
        return cl != null ? cl : Context.class.getClassLoader();
    }
    public SharedPreferences getSharedPreferences(String name, int mode) {
        return prefsMap.computeIfAbsent(name == null ? "default" : name, k -> new SharedPreferences.InMemory());
    }
    public Object getSystemService(String name) { return null; }
    public android.content.res.AssetManager getAssets() { return new android.content.res.AssetManager(); }
    public android.content.res.Resources getResources() { return new android.content.res.Resources(); }
    public android.os.Looper getMainLooper() { return android.os.Looper.getMainLooper(); }
}
