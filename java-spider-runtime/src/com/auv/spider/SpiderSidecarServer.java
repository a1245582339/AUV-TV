package com.auv.spider;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.json.JSONObject;

import java.io.*;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.Executors;

public class SpiderSidecarServer {
    public static void main(String[] args) throws Exception {
        String cacheDirArg = System.getProperty("java.io.tmpdir") + File.separator + "auv-java-spider-cache";
        String token = "";
        int preferredPort = 0;

        for (int i = 0; i < args.length; i++) {
            if ("--cache-dir".equals(args[i]) && i + 1 < args.length) {
                cacheDirArg = args[++i];
            } else if ("--token".equals(args[i]) && i + 1 < args.length) {
                token = args[++i];
            } else if ("--port".equals(args[i]) && i + 1 < args.length) {
                preferredPort = Integer.parseInt(args[++i]);
            }
        }

        final String expectedToken = token;
        SpiderJarManager manager = new SpiderJarManager(new File(cacheDirArg));

        // Bind to preferred port, or first available TVBox proxy port (9978..9999), or ephemeral 0
        HttpServer server = bindServer(preferredPort);
        int actualPort = server.getAddress().getPort();

        server.createContext("/health", ex -> {
            if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, new JSONObject().put("error", "Method Not Allowed"));
                return;
            }
            JSONObject status = new JSONObject();
            status.put("ok", true);
            status.put("port", actualPort);
            status.put("javaVersion", System.getProperty("java.version", "unknown"));
            status.put("cachedJars", manager.getCachedJarCount());
            status.put("loadedSpiders", manager.getLoadedSpiderCount());
            sendJson(ex, 200, status);
        });

        server.createContext("/proxy", ex -> {
            Map<String, String> params = parseQuery(ex.getRequestURI().getRawQuery());
            String doParam = params.getOrDefault("do", "");
            if ("ck".equalsIgnoreCase(doParam)) {
                byte[] okBytes = "ok".getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
                ex.sendResponseHeaders(200, okBytes.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(okBytes);
                }
                return;
            }

            Object[] proxyRes = manager.handleProxy(params);
            if (proxyRes == null || proxyRes.length < 3) {
                byte[] notFound = "proxy handler not found".getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(404, notFound.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(notFound);
                }
                return;
            }

            int statusCode = proxyRes[0] instanceof Number ? ((Number) proxyRes[0]).intValue() : 200;
            String mimeType = proxyRes[1] != null ? proxyRes[1].toString() : "application/octet-stream";
            Headers respHeaders = ex.getResponseHeaders();
            respHeaders.set("Content-Type", mimeType);
            if (proxyRes.length >= 4 && proxyRes[3] instanceof Map<?, ?> hdrMap) {
                for (Map.Entry<?, ?> e : hdrMap.entrySet()) {
                    if (e.getKey() != null && e.getValue() != null) {
                        respHeaders.set(e.getKey().toString(), e.getValue().toString());
                    }
                }
            }

            Object bodyObj = proxyRes[2];
            if (bodyObj instanceof InputStream is) {
                ex.sendResponseHeaders(statusCode, 0);
                try (is; OutputStream os = ex.getResponseBody()) {
                    is.transferTo(os);
                }
            } else if (bodyObj instanceof byte[] raw) {
                ex.sendResponseHeaders(statusCode, raw.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(raw);
                }
            } else {
                byte[] txt = (bodyObj == null ? "" : bodyObj.toString()).getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(statusCode, txt.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(txt);
                }
            }
        });

        server.createContext("/api/invoke", ex -> {
            if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, new JSONObject().put("ok", false).put("error", "POST required"));
                return;
            }
            if (!expectedToken.isEmpty()) {
                String hdr = ex.getRequestHeaders().getFirst("X-AUV-Spider-Token");
                if (!expectedToken.equals(hdr)) {
                    sendJson(ex, 401, new JSONObject().put("ok", false).put("error", "Unauthorized"));
                    return;
                }
            }
            try {
                byte[] bodyBytes = ex.getRequestBody().readAllBytes();
                String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
                JSONObject req = new JSONObject(bodyStr);
                SpiderJarManager.InvokeResult res = manager.invoke(req);
                sendJson(ex, 200, res.toJson());
            } catch (Throwable t) {
                sendJson(ex, 400, new JSONObject()
                    .put("ok", false)
                    .put("fallback", true)
                    .put("reason", "bad_request")
                    .put("error", t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
            }
        });

        server.setExecutor(Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "auv-spider-http");
            t.setDaemon(true);
            return t;
        }));
        server.start();

        // Watch stdin EOF so parent process death cleanly shuts down the JVM sidecar
        Thread watchdog = new Thread(() -> {
            try {
                while (System.in.read() != -1) {
                    // ignore keepalive bytes
                }
            } catch (IOException ignored) {
            } finally {
                try { server.stop(0); } catch (Throwable ignored) {}
                System.exit(0);
            }
        }, "auv-stdin-watchdog");
        watchdog.setDaemon(false);
        watchdog.start();

        System.out.println("AUV_JAVA_SPIDER_READY port=" + actualPort);
        System.out.flush();
    }

    private static HttpServer bindServer(int preferredPort) throws IOException {
        if (preferredPort > 0) {
            return HttpServer.create(new InetSocketAddress("127.0.0.1", preferredPort), 0);
        }
        for (int p = 9978; p <= 9999; p++) {
            try {
                return HttpServer.create(new InetSocketAddress("127.0.0.1", p), 0);
            } catch (IOException ignored) {}
        }
        return HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    }

    private static Map<String, String> parseQuery(String rawQuery) {
        Map<String, String> map = new LinkedHashMap<>();
        if (rawQuery == null || rawQuery.isEmpty()) return map;
        for (String pair : rawQuery.split("&")) {
            int idx = pair.indexOf('=');
            String k = decode(idx >= 0 ? pair.substring(0, idx) : pair);
            String v = idx >= 0 ? decode(pair.substring(idx + 1)) : "";
            if (!k.isEmpty()) map.put(k, v);
        }
        return map;
    }

    private static String decode(String s) {
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return s;
        }
    }

    private static void sendJson(HttpExchange ex, int status, JSONObject payload) throws IOException {
        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }
}
