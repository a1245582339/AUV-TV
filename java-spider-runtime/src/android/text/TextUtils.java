package android.text;

import java.util.Iterator;

public class TextUtils {
    public static boolean isEmpty(CharSequence str) {
        return str == null || str.length() == 0;
    }

    public static boolean equals(CharSequence a, CharSequence b) {
        if (a == b) return true;
        if (a != null && b != null) {
            int len = a.length();
            if (len == b.length()) {
                if (a instanceof String && b instanceof String) {
                    return a.equals(b);
                }
                for (int i = 0; i < len; i++) {
                    if (a.charAt(i) != b.charAt(i)) return false;
                }
                return true;
            }
        }
        return false;
    }

    public static String join(CharSequence delimiter, Object[] tokens) {
        if (tokens == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < tokens.length; i++) {
            if (i > 0) sb.append(delimiter);
            sb.append(tokens[i]);
        }
        return sb.toString();
    }

    public static String join(CharSequence delimiter, Iterable<?> tokens) {
        if (tokens == null) return "";
        StringBuilder sb = new StringBuilder();
        Iterator<?> it = tokens.iterator();
        boolean first = true;
        while (it.hasNext()) {
            if (!first) sb.append(delimiter);
            first = false;
            sb.append(it.next());
        }
        return sb.toString();
    }

    public static boolean isDigitsOnly(CharSequence str) {
        if (isEmpty(str)) return false;
        for (int i = 0; i < str.length(); i++) {
            if (!Character.isDigit(str.charAt(i))) return false;
        }
        return true;
    }

    public static String htmlEncode(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '<': sb.append("&lt;"); break;
                case '>': sb.append("&gt;"); break;
                case '&': sb.append("&amp;"); break;
                case '\'': sb.append("&#39;"); break;
                case '"': sb.append("&quot;"); break;
                default: sb.append(c);
            }
        }
        return sb.toString();
    }

    public enum TruncateAt { START, MIDDLE, END, MARQUEE }
}
