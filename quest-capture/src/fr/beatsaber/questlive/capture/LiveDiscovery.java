package fr.beatsaber.questlive.capture;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

/**
 * Reads the tunnel address that the Live Host workflow publishes on GitHub
 * Pages. The configured URL can therefore stay the same between two lives.
 */
final class LiveDiscovery {
    private static final int MAX_BYTES = 4096;

    private LiveDiscovery() {}

    /** Returns the direct server URL, or null when no valid address is published. */
    static String resolve(String configured) {
        String base = configured.replaceFirst("/+$", "");
        if (!CaptureActivity.isValidOrigin(base)) return null;
        HttpsURLConnection connection = null;
        try {
            // GitHub Pages caches files for about ten minutes. A changing query
            // string makes the CDN fetch the latest copy of the small JSON file.
            URL target = new URL(base + "/latest.json?t=" + System.currentTimeMillis());
            connection = (HttpsURLConnection) target.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(4_000);
            connection.setReadTimeout(4_000);
            connection.setRequestProperty("Cache-Control", "no-cache");
            if (connection.getResponseCode() != 200) return null;
            byte[] body = new byte[MAX_BYTES];
            int used = 0;
            try (InputStream input = connection.getInputStream()) {
                while (used < body.length) {
                    int read = input.read(body, used, body.length - used);
                    if (read < 0) break;
                    used += read;
                }
            }
            // A body that fills the buffer may have been cut before the closing
            // brace; do not trust a JSON object parsed from a truncated file.
            if (used == 0 || used == body.length) return null;
            JSONObject latest = new JSONObject(new String(body, 0, used, StandardCharsets.UTF_8));
            String url = latest.optString("url", "").trim().replaceFirst("/+$", "");
            return CaptureActivity.isValidOrigin(url) ? url : null;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
