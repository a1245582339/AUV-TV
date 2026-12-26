package com.github.catvod.utils;

import android.util.Log;

/**
 * Silent host-side override for third-party TVBox spider JAR `Notify` calls.
 * Because Android's `DexClassLoader` uses parent-first delegation, this class
 * intercepts noisy third-party spider toasts (e.g. Bilibili guest mode notices)
 * and redirects them to debug logs instead of showing system Toast popups.
 */
public final class Notify {
    private static final String TAG = "AuvSpiderNotify";
    private static final Notify INSTANCE = new Notify();

    private Notify() {}

    public static Notify get() {
        return INSTANCE;
    }

    public static void show(String text) {
        if (text != null && !text.isEmpty()) {
            Log.d(TAG, "[suppressed spider toast] " + text);
        }
    }

    public static void show(int resId) {
        Log.d(TAG, "[suppressed spider toast resId] " + resId);
    }

    public static void dismiss() {
        // No-op
    }
}
