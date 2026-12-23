package android.app;

import android.content.ComponentName;
import android.content.ContextWrapper;

public class Activity extends ContextWrapper {
    public ComponentName getComponentName() {
        return new ComponentName("com.fongmi.android.tv", "com.fongmi.android.tv.ui.activity.HomeActivity");
    }
    public void runOnUiThread(Runnable action) { if (action != null) action.run(); }
    public boolean isFinishing() { return false; }
    public boolean isDestroyed() { return false; }
    public void finish() {}
}
