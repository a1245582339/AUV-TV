package com.github.catvod.crawler;

public class SpiderDebug {
    public static void log(Throwable th) {
        if (th != null) {
            System.err.println("[SpiderDebug] " + th.getClass().getSimpleName() + ": " + th.getMessage());
        }
    }

    public static void log(String msg) {
        if (msg != null && !msg.isEmpty()) {
            System.err.println("[SpiderDebug] " + msg);
        }
    }
}
