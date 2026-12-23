package android.util;

import java.nio.charset.StandardCharsets;

public class Base64 {
    public static final int DEFAULT = 0;
    public static final int NO_PADDING = 1;
    public static final int NO_WRAP = 2;
    public static final int CRLF = 4;
    public static final int URL_SAFE = 8;
    public static final int NO_CLOSE = 16;

    public static byte[] decode(String str, int flags) {
        if (str == null) return new byte[0];
        String cleaned = str.replaceAll("\\s+", "");
        if ((flags & URL_SAFE) != 0 || cleaned.contains("-") || cleaned.contains("_")) {
            return java.util.Base64.getUrlDecoder().decode(pad(cleaned));
        }
        return java.util.Base64.getDecoder().decode(pad(cleaned));
    }

    public static byte[] decode(byte[] input, int flags) {
        if (input == null) return new byte[0];
        return decode(new String(input, StandardCharsets.ISO_8859_1), flags);
    }

    public static byte[] decode(byte[] input, int offset, int len, int flags) {
        if (input == null) return new byte[0];
        return decode(new String(input, offset, len, StandardCharsets.ISO_8859_1), flags);
    }

    public static String encodeToString(byte[] input, int flags) {
        if (input == null) return "";
        java.util.Base64.Encoder enc = (flags & URL_SAFE) != 0
            ? java.util.Base64.getUrlEncoder()
            : java.util.Base64.getEncoder();
        if ((flags & NO_PADDING) != 0) {
            enc = enc.withoutPadding();
        }
        return enc.encodeToString(input);
    }

    public static String encodeToString(byte[] input, int offset, int len, int flags) {
        if (input == null) return "";
        byte[] slice = new byte[len];
        System.arraycopy(input, offset, slice, 0, len);
        return encodeToString(slice, flags);
    }

    public static byte[] encode(byte[] input, int flags) {
        return encodeToString(input, flags).getBytes(StandardCharsets.ISO_8859_1);
    }

    public static byte[] encode(byte[] input, int offset, int len, int flags) {
        return encodeToString(input, offset, len, flags).getBytes(StandardCharsets.ISO_8859_1);
    }

    private static String pad(String s) {
        int rem = s.length() % 4;
        if (rem == 0) return s;
        StringBuilder sb = new StringBuilder(s);
        for (int i = rem; i < 4; i++) sb.append('=');
        return sb.toString();
    }
}
