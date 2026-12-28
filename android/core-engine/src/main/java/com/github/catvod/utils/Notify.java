package com.github.catvod.utils;

import android.content.Context;
import android.util.Log;

/**
 * Silent host-side override for third-party TVBox spider JAR `Notify` calls.
 * Because Android's `DexClassLoader` uses parent-first delegation, this class
 * intercepts noisy third-party spider toasts (e.g. Bilibili guest mode notices
 * or embedded danmu daemon failures) and redirects them to debug logs instead
 * of showing system Toast popups.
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

    public static void show(CharSequence text) {
        if (text != null && text.length() > 0) {
            Log.d(TAG, "[suppressed spider toast] " + text);
        }
    }

    public static void show(String text, int duration) {
        show(text);
    }

    public static void show(CharSequence text, int duration) {
        show(text);
    }

    public static void show(Context context, String text) {
        show(text);
    }

    public static void show(Context context, CharSequence text) {
        show(text);
    }

    public static void show(Context context, String text, int duration) {
        show(text);
    }

    public static void show(Context context, int resId) {
        Log.d(TAG, "[suppressed spider toast resId] " + resId);
    }

    public static void show(int resId) {
        Log.d(TAG, "[suppressed spider toast resId] " + resId);
    }

    public static void show(Object obj) {
        if (obj != null) {
            Log.d(TAG, "[suppressed spider toast] " + obj);
        }
    }

    public static void dismiss() {
        // No-op
    }
}
