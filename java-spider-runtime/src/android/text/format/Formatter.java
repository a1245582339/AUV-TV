package android.text.format;

import android.content.Context;

public class Formatter {
    public static String formatFileSize(Context context, long number) {
        if (number < 1024) return number + " B";
        double kb = number / 1024.0;
        if (kb < 1024) return String.format("%.1f KB", kb);
        double mb = kb / 1024.0;
        if (mb < 1024) return String.format("%.1f MB", mb);
        return String.format("%.2f GB", mb / 1024.0);
    }
}
