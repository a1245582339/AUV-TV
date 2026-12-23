package android.os;

public class SystemClock {
    private static final long START_MS = System.currentTimeMillis();
    public static long uptimeMillis() { return System.currentTimeMillis() - START_MS; }
    public static long elapsedRealtime() { return System.currentTimeMillis() - START_MS; }
    public static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }
}
