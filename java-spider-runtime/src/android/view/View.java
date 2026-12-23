package android.view;

import android.content.Context;

public class View {
    public static final int VISIBLE = 0;
    public static final int INVISIBLE = 4;
    public static final int GONE = 8;

    private final Context context;

    public View(Context context) { this.context = context; }
    public Context getContext() { return context; }
    public void setVisibility(int visibility) {}
    public int getVisibility() { return VISIBLE; }
    public void setOnClickListener(OnClickListener l) {}
    public void setLayoutParams(ViewGroup.LayoutParams params) {}
    public void setPadding(int left, int top, int right, int bottom) {}
    public void setBackgroundColor(int color) {}

    public interface OnClickListener {
        void onClick(View v);
    }
}
