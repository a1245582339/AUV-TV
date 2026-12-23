package android.content.res;

import android.util.DisplayMetrics;
import java.io.IOException;
import java.io.InputStream;

public class Resources {
    private static final Resources SYSTEM = new Resources();
    private final DisplayMetrics metrics = new DisplayMetrics();

    public static Resources getSystem() { return SYSTEM; }
    public DisplayMetrics getDisplayMetrics() { return metrics; }
    public String getString(int id) { return ""; }
    public InputStream openRawResource(int id) throws IOException {
        throw new IOException("Raw resource not found: " + id);
    }
}
