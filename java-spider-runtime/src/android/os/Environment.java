package android.os;

import java.io.File;

public class Environment {
    public static final String MEDIA_MOUNTED = "mounted";
    public static final String DIRECTORY_DOWNLOADS = "Download";
    public static final String DIRECTORY_MOVIES = "Movies";
    public static final String DIRECTORY_DOCUMENTS = "Documents";

    private static volatile File rootDir = new File(System.getProperty("java.io.tmpdir"), "auv-java-spider/sdcard");

    public static void setRootDir(File dir) {
        if (dir != null) {
            dir.mkdirs();
            rootDir = dir;
        }
    }

    public static File getExternalStorageDirectory() {
        rootDir.mkdirs();
        return rootDir;
    }

    public static File getExternalStoragePublicDirectory(String type) {
        File dir = new File(getExternalStorageDirectory(), type == null ? "Download" : type);
        dir.mkdirs();
        return dir;
    }

    public static String getExternalStorageState() { return MEDIA_MOUNTED; }
    public static boolean isExternalStorageManager() { return true; }
}
