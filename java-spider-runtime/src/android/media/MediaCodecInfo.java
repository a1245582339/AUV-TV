package android.media;

public class MediaCodecInfo {
    public String getName() { return "OMX.google.h264.decoder"; }
    public boolean isEncoder() { return false; }
    public String[] getSupportedTypes() { return new String[]{"video/avc", "video/hevc"}; }
}
