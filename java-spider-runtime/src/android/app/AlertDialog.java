package android.app;

import android.content.Context;
import android.content.DialogInterface;
import android.view.View;

public class AlertDialog implements DialogInterface {
    public void show() {}
    @Override public void dismiss() {}
    @Override public void cancel() {}
    public boolean isShowing() { return false; }

    public static class Builder {
        public Builder(Context ctx) {}
        public Builder setTitle(CharSequence title) { return this; }
        public Builder setMessage(CharSequence message) { return this; }
        public Builder setView(View view) { return this; }
        public Builder setCancelable(boolean cancelable) { return this; }
        public Builder setPositiveButton(CharSequence text, DialogInterface.OnClickListener l) { return this; }
        public Builder setNegativeButton(CharSequence text, DialogInterface.OnClickListener l) { return this; }
        public Builder setNeutralButton(CharSequence text, DialogInterface.OnClickListener l) { return this; }
        public Builder setOnCancelListener(DialogInterface.OnCancelListener l) { return this; }
        public Builder setOnDismissListener(DialogInterface.OnDismissListener l) { return this; }
        public AlertDialog create() { return new AlertDialog(); }
        public AlertDialog show() { return new AlertDialog(); }
    }
}
