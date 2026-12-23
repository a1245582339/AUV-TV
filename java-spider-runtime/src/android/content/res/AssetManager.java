package android.content.res;

import java.io.IOException;
import java.io.InputStream;

public class AssetManager {
    public InputStream open(String fileName) throws IOException {
        ClassLoader cl = Thread.currentThread().getContextClassLoader();
        if (cl != null) {
            InputStream is = cl.getResourceAsStream("assets/" + fileName);
            if (is != null) return is;
            is = cl.getResourceAsStream(fileName);
            if (is != null) return is;
        }
        throw new IOException("Asset not found: " + fileName);
    }

    public String[] list(String path) throws IOException {
        return new String[0];
    }
}
