package android.net;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class Uri {
    private final String raw;
    private final URI uri;

    private Uri(String raw) {
        this.raw = raw == null ? "" : raw;
        URI parsed = null;
        try {
            parsed = URI.create(this.raw);
        } catch (Exception ignored) {
            try {
                parsed = URI.create(this.raw.replace(" ", "%20"));
            } catch (Exception ignored2) {}
        }
        this.uri = parsed;
    }

    public static Uri parse(String uriString) { return new Uri(uriString); }

    public static String encode(String s) {
        if (s == null) return null;
        return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20");
    }

    public static String encode(String s, String allow) { return encode(s); }

    public static String decode(String s) {
        if (s == null) return null;
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return s;
        }
    }

    public String getScheme() { return uri != null ? uri.getScheme() : null; }
    public String getHost() { return uri != null ? uri.getHost() : null; }
    public int getPort() { return uri != null ? uri.getPort() : -1; }
    public String getAuthority() { return uri != null ? uri.getRawAuthority() : null; }
    public String getPath() { return uri != null ? uri.getPath() : null; }
    public String getEncodedPath() { return uri != null ? uri.getRawPath() : null; }
    public String getQuery() { return uri != null ? uri.getQuery() : null; }
    public String getEncodedQuery() { return uri != null ? uri.getRawQuery() : null; }
    public String getFragment() { return uri != null ? uri.getFragment() : null; }

    public List<String> getPathSegments() {
        List<String> segs = new ArrayList<>();
        String p = getPath();
        if (p == null) return segs;
        for (String s : p.split("/")) {
            if (!s.isEmpty()) segs.add(s);
        }
        return segs;
    }

    public String getLastPathSegment() {
        List<String> segs = getPathSegments();
        return segs.isEmpty() ? null : segs.get(segs.size() - 1);
    }

    public Set<String> getQueryParameterNames() {
        Set<String> names = new LinkedHashSet<>();
        String q = getEncodedQuery();
        if (q == null || q.isEmpty()) return names;
        for (String pair : q.split("&")) {
            int idx = pair.indexOf('=');
            String key = idx >= 0 ? pair.substring(0, idx) : pair;
            if (!key.isEmpty()) names.add(decode(key));
        }
        return names;
    }

    public String getQueryParameter(String key) {
        if (key == null) return null;
        String q = getEncodedQuery();
        if (q == null || q.isEmpty()) return null;
        for (String pair : q.split("&")) {
            int idx = pair.indexOf('=');
            String k = decode(idx >= 0 ? pair.substring(0, idx) : pair);
            if (key.equals(k)) {
                return idx >= 0 ? decode(pair.substring(idx + 1)) : "";
            }
        }
        return null;
    }

    public Builder buildUpon() { return new Builder(this); }

    @Override
    public String toString() { return raw; }

    public static class Builder {
        private String scheme;
        private String authority;
        private String path;
        private final Map<String, String> query = new LinkedHashMap<>();
        private String fragment;

        public Builder() {}

        Builder(Uri base) {
            this.scheme = base.getScheme();
            this.authority = base.getAuthority();
            this.path = base.getPath();
            this.fragment = base.getFragment();
            for (String k : base.getQueryParameterNames()) {
                this.query.put(k, base.getQueryParameter(k));
            }
        }

        public Builder scheme(String s) { this.scheme = s; return this; }
        public Builder authority(String a) { this.authority = a; return this; }
        public Builder encodedAuthority(String a) { this.authority = a; return this; }
        public Builder path(String p) { this.path = p; return this; }
        public Builder appendPath(String seg) {
            if (this.path == null || this.path.isEmpty()) this.path = "/" + seg;
            else this.path = this.path.endsWith("/") ? this.path + seg : this.path + "/" + seg;
            return this;
        }
        public Builder appendQueryParameter(String k, String v) {
            this.query.put(k, v);
            return this;
        }
        public Builder clearQuery() { this.query.clear(); return this; }
        public Builder fragment(String f) { this.fragment = f; return this; }

        public Uri build() {
            StringBuilder sb = new StringBuilder();
            if (scheme != null) sb.append(scheme).append("://");
            if (authority != null) sb.append(authority);
            if (path != null) sb.append(path);
            if (!query.isEmpty()) {
                sb.append('?');
                boolean first = true;
                for (Map.Entry<String, String> e : query.entrySet()) {
                    if (!first) sb.append('&');
                    first = false;
                    sb.append(encode(e.getKey())).append('=').append(encode(e.getValue() == null ? "" : e.getValue()));
                }
            }
            if (fragment != null) sb.append('#').append(fragment);
            return new Uri(sb.toString());
        }
    }
}
