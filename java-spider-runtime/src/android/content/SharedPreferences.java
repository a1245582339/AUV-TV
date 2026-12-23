package android.content;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public interface SharedPreferences {
    String getString(String key, String defValue);
    int getInt(String key, int defValue);
    long getLong(String key, long defValue);
    float getFloat(String key, float defValue);
    boolean getBoolean(String key, boolean defValue);
    Set<String> getStringSet(String key, Set<String> defValues);
    boolean contains(String key);
    Map<String, ?> getAll();
    Editor edit();

    interface Editor {
        Editor putString(String key, String value);
        Editor putInt(String key, int value);
        Editor putLong(String key, long value);
        Editor putFloat(String key, float value);
        Editor putBoolean(String key, boolean value);
        Editor putStringSet(String key, Set<String> values);
        Editor remove(String key);
        Editor clear();
        boolean commit();
        void apply();
    }

    class InMemory implements SharedPreferences {
        private final Map<String, Object> data = new ConcurrentHashMap<>();

        @Override public String getString(String key, String defValue) {
            Object v = key == null ? null : data.get(key);
            return v instanceof String ? (String) v : defValue;
        }
        @Override public int getInt(String key, int defValue) {
            Object v = key == null ? null : data.get(key);
            return v instanceof Integer ? (Integer) v : defValue;
        }
        @Override public long getLong(String key, long defValue) {
            Object v = key == null ? null : data.get(key);
            return v instanceof Long ? (Long) v : defValue;
        }
        @Override public float getFloat(String key, float defValue) {
            Object v = key == null ? null : data.get(key);
            return v instanceof Float ? (Float) v : defValue;
        }
        @Override public boolean getBoolean(String key, boolean defValue) {
            Object v = key == null ? null : data.get(key);
            return v instanceof Boolean ? (Boolean) v : defValue;
        }
        @Override @SuppressWarnings("unchecked")
        public Set<String> getStringSet(String key, Set<String> defValues) {
            Object v = key == null ? null : data.get(key);
            return v instanceof Set ? (Set<String>) v : defValues;
        }
        @Override public boolean contains(String key) { return key != null && data.containsKey(key); }
        @Override public Map<String, ?> getAll() { return new HashMap<>(data); }
        @Override public Editor edit() { return new EditorImpl(data); }

        private static class EditorImpl implements Editor {
            private final Map<String, Object> target;
            EditorImpl(Map<String, Object> t) { this.target = t; }
            @Override public Editor putString(String k, String v) { if (k != null) { if (v == null) target.remove(k); else target.put(k, v); } return this; }
            @Override public Editor putInt(String k, int v) { if (k != null) target.put(k, v); return this; }
            @Override public Editor putLong(String k, long v) { if (k != null) target.put(k, v); return this; }
            @Override public Editor putFloat(String k, float v) { if (k != null) target.put(k, v); return this; }
            @Override public Editor putBoolean(String k, boolean v) { if (k != null) target.put(k, v); return this; }
            @Override public Editor putStringSet(String k, Set<String> v) { if (k != null) { if (v == null) target.remove(k); else target.put(k, v); } return this; }
            @Override public Editor remove(String k) { if (k != null) target.remove(k); return this; }
            @Override public Editor clear() { target.clear(); return this; }
            @Override public boolean commit() { return true; }
            @Override public void apply() {}
        }
    }
}
