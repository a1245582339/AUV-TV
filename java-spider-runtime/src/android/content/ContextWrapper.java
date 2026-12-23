package android.content;

public class ContextWrapper extends Context {
    private final Context mBase;

    public ContextWrapper() {
        super();
        this.mBase = this;
    }

    public ContextWrapper(Context base) {
        super();
        this.mBase = base != null ? base : this;
    }

    public Context getBaseContext() { return mBase; }
}
