package android.content.pm;

public class ApplicationInfo {
    public String dataDir;
    public String nativeLibraryDir;
    public String sourceDir;
    public String packageName = "com.fongmi.android.tv";
    public int targetSdkVersion = 33;

    public ApplicationInfo() { this(System.getProperty("java.io.tmpdir")); }
    public ApplicationInfo(String baseDir) {
        this.dataDir = baseDir;
        this.nativeLibraryDir = baseDir + "/lib";
        this.sourceDir = baseDir + "/base.apk";
    }
}
