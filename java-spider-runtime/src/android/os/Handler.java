package android.os;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class Handler {
    private static final ScheduledExecutorService EXEC = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "android-handler");
        t.setDaemon(true);
        return t;
    });

    public Handler() {}
    public Handler(Looper looper) {}

    public boolean post(Runnable r) {
        if (r == null) return false;
        EXEC.execute(() -> { try { r.run(); } catch (Throwable ignored) {} });
        return true;
    }

    public boolean postDelayed(Runnable r, long delayMillis) {
        if (r == null) return false;
        EXEC.schedule(() -> { try { r.run(); } catch (Throwable ignored) {} }, Math.max(0L, delayMillis), TimeUnit.MILLISECONDS);
        return true;
    }

    public void removeCallbacks(Runnable r) {}
    public void removeCallbacksAndMessages(Object token) {}
}
