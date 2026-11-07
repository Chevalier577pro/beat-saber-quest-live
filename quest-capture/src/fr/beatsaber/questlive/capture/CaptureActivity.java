package fr.beatsaber.questlive.capture;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.regex.Pattern;

public final class CaptureActivity extends Activity {
    private static final int REQUEST_CAPTURE = 10;
    private static final int REQUEST_GAME_AUDIO = 11;
    private static final Pattern ORIGIN = Pattern.compile("https://[A-Za-z0-9.-]+\\.[A-Za-z]{2,}");
    private static final Pattern KEY = Pattern.compile("[A-Za-z0-9_+/-]{32,128}={0,2}");
    private EditText url;
    private EditText key;
    private TextView status;

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("stream", MODE_PRIVATE);
    }

    static boolean isValid(String origin, String secret) {
        return ORIGIN.matcher(origin).matches() && KEY.matcher(secret).matches();
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (20 * getResources().getDisplayMetrics().density);
        layout.setPadding(padding, padding, padding, padding);
        TextView intro = new TextView(this);
        intro.setText("Partage d’écran du Quest\nL’image est visible sur le site pendant la diffusion.");
        layout.addView(intro);
        url = new EditText(this);
        url.setHint("Adresse HTTPS du site");
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        layout.addView(url);
        key = new EditText(this);
        key.setHint("Clé de diffusion");
        key.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        layout.addView(key);
        status = new TextView(this);
        layout.addView(status);
        Button start = new Button(this);
        start.setText("Partager l’écran et ouvrir Beat Saber");
        start.setOnClickListener(view -> startCapture());
        layout.addView(start);
        Button stop = new Button(this);
        stop.setText("Arrêter le partage");
        stop.setOnClickListener(view -> {
            stopService(new Intent(this, CaptureService.class));
            status.setText("Partage arrêté");
        });
        layout.addView(stop);
        setContentView(layout);
    }

    @Override protected void onResume() {
        super.onResume();
        File directory = getExternalFilesDir(null);
        if (directory != null) importSettings(new File(directory, "live.json"));
        importSettings(new File(getFilesDir(), "live.json"));
        url.setText(settings(this).getString("url", "https://beat-saber-quest-live.onrender.com"));
        key.setText(settings(this).getString("key", ""));
        status.setText(CaptureService.status);
    }

    private void importSettings(File file) {
        if (!file.isFile() || file.length() > 2048) return;
        try {
            JSONObject value = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            String origin = value.getString("url").replaceFirst("/$", "");
            String secret = value.getString("publishKey");
            if (isValid(origin, secret)
                    && settings(this).edit().putString("url", origin).putString("key", secret).commit()) {
                Files.delete(file.toPath());
            }
        } catch (Exception ignored) {
            Toast.makeText(this, "Impossible de lire la configuration du partage.", Toast.LENGTH_LONG).show();
        }
    }

    private void startCapture() {
        String origin = url.getText().toString().trim().replaceFirst("/$", "");
        String secret = key.getText().toString().trim();
        if (!isValid(origin, secret)) {
            status.setText("Renseigne l’adresse HTTPS et la clé de diffusion.");
            return;
        }
        if (CaptureService.running) {
            openBeatSaber();
            return;
        }
        settings(this).edit().putString("url", origin).putString("key", secret).apply();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_GAME_AUDIO);
        } else {
            requestCapture();
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == REQUEST_GAME_AUDIO) requestCapture();
    }

    private void requestCapture() {
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        Intent request = Build.VERSION.SDK_INT >= 34
                ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                : manager.createScreenCaptureIntent();
        startActivityForResult(request, REQUEST_CAPTURE);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != REQUEST_CAPTURE) return;
        if (result != RESULT_OK || data == null) {
            status.setText("Le partage d’écran n’a pas été autorisé.");
            return;
        }
        Intent service = new Intent(this, CaptureService.class);
        service.putExtra("result", result).putExtra("projection", data);
        startForegroundService(service);
        openBeatSaber();
    }

    private void openBeatSaber() {
        Intent game = getPackageManager().getLaunchIntentForPackage("com.beatgames.beatsaber");
        if (game != null) startActivity(game);
        else status.setText("Partage actif. Ouvre Beat Saber depuis ta bibliothèque.");
    }
}
