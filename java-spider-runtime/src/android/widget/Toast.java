package android.widget;

import android.content.Context;

public class Toast {
    public static final int LENGTH_SHORT = 0;
    public static final int LENGTH_LONG = 1;

    private Toast() {}

    public static Toast makeText(Context ctx, CharSequence text, int duration) { return new Toast(); }
    public static Toast makeText(Context ctx, int resId, int duration) { return new Toast(); }
    public void show() {}
    public void cancel() {}
}
