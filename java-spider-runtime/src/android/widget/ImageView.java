package android.widget;

import android.content.Context;
import android.view.View;

public class ImageView extends View {
    public ImageView(Context context) { super(context); }
    public void setScaleType(ScaleType scaleType) {}
    public enum ScaleType { MATRIX, FIT_XY, FIT_START, FIT_CENTER, FIT_END, CENTER, CENTER_CROP, CENTER_INSIDE }
}
