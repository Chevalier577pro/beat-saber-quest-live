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
import android.os.Handler;
import android.os.Looper;
import android.net.Uri;
import android.text.InputType;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.Switch;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.regex.Pattern;

public final class CaptureActivity extends Activity {
    private static final int REQUEST_CAPTURE = 10;
    private static final int REQUEST_GAME_AUDIO = 11;
    private static final String DEFAULT_ORIGIN = "https://chevalier577pro.github.io/beat-saber-quest-live";
    private static final Pattern ORIGIN = Pattern.compile(
            "https://[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(/[A-Za-z0-9._~-]+)*");
    private static final Pattern KEY = Pattern.compile("[A-Za-z0-9_+/-]{32,128}={0,2}");
    private EditText url;
    private EditText key;
    private TextView status;
    private TextView details;
    private Button start;
    private Button stop;
    private LinearLayout configuration;
    private Switch audio;
    private Spinner quality;
    private boolean resolving;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            status.setText(CaptureService.status);
            details.setText(CaptureService.running ? CaptureService.details : "Deux vues en paysage · 720p · synchronisées");
            start.setText(CaptureService.running ? "Revenir à Beat Saber" : "Partager l’écran et ouvrir Beat Saber");
            stop.setEnabled(CaptureService.running);
            audio.setEnabled(!CaptureService.running);
            quality.setEnabled(!CaptureService.running);
            main.postDelayed(this, 1000);
        }
    };

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("stream", MODE_PRIVATE);
    }

    static boolean isValidOrigin(String origin) {
        return ORIGIN.matcher(origin).matches();
    }

    /** GitHub Pages publishes latest.json; a direct tunnel URL does not. */
    static boolean isDiscoveryOrigin(String origin) {
        String host = Uri.parse(origin).getHost();
        return host != null && host.endsWith(".github.io");
    }

    static boolean isValid(String origin, String secret) {
        return isValidOrigin(origin) && KEY.matcher(secret).matches();
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (20 * getResources().getDisplayMetrics().density);
        layout.setPadding(padding, padding, padding, padding);
        TextView intro = new TextView(this);
        intro.setText("Beat Saber Live\nTa vue et la caméra spectateur, ensemble sur le site.");
        intro.setTextSize(22);
        layout.addView(intro);
        status = new TextView(this);
        status.setTextSize(19);
        status.setPadding(0, padding, 0, padding / 2);
        layout.addView(status);
        details = new TextView(this);
        layout.addView(details);
        audio = new Switch(this);
        audio.setText("Diffuser le son du jeu");
        layout.addView(audio);
        TextView qualityLabel = new TextView(this);
        qualityLabel.setText("Qualité de la diffusion");
        layout.addView(qualityLabel);
        quality = new Spinner(this);
        ArrayAdapter<String> choices = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item,
                new String[]{"Économie · 3 Mb/s", "Équilibrée · 7 Mb/s", "Nette · 10 Mb/s"});
        choices.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        quality.setAdapter(choices);
        layout.addView(quality);
        TextView networkHint = new TextView(this);
        networkHint.setText("Le débit s’adapte au Wi-Fi pour limiter le retard. Le mode Nette demande une bonne connexion montante.");
        layout.addView(networkHint);
        start = new Button(this);
        start.setText("Partager l’écran et ouvrir Beat Saber");
        start.setOnClickListener(view -> startCapture());
        layout.addView(start);
        stop = new Button(this);
        stop.setText("Arrêter le partage");
        stop.setOnClickListener(view -> stopService(new Intent(this, CaptureService.class)));
        layout.addView(stop);
        Button watch = new Button(this);
        watch.setText("Ouvrir le site du live");
        watch.setOnClickListener(view -> {
            SharedPreferences stored = settings(this);
            String configured = stored.getString("url", "");
            // The Pages page always redirects to the current tunnel; a direct
            // address has no redirect, so use the last resolved origin.
            String origin = isDiscoveryOrigin(configured) ? configured : stored.getString("resolved", "");
            if (!isValidOrigin(origin)) origin = configured;
            if (isValidOrigin(origin)) startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(origin)));
        });
        layout.addView(watch);
        Button settingsButton = new Button(this);
        settingsButton.setText("Paramètres de diffusion");
        settingsButton.setOnClickListener(view -> configuration.setVisibility(
                configuration.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));
        layout.addView(settingsButton);
        configuration = new LinearLayout(this);
        configuration.setOrientation(LinearLayout.VERTICAL);
        layout.addView(configuration);
        url = new EditText(this);
        url.setHint("Adresse HTTPS du site ou page de découverte");
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        configuration.addView(url);
        TextView urlHint = new TextView(this);
        urlHint.setText("Astuce : mets l’adresse GitHub Pages du projet. L’application y lit l’adresse du direct à chaque lancement, sans rien changer dans le casque.");
        configuration.addView(urlHint);
        key = new EditText(this);
        key.setHint("Clé de diffusion");
        key.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        configuration.addView(key);
        Button usePages = new Button(this);
        usePages.setText("Utiliser l’adresse GitHub Pages");
        usePages.setOnClickListener(view -> url.setText(DEFAULT_ORIGIN));
        configuration.addView(usePages);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(layout);
        setContentView(scroll);
    }

    @Override protected void onResume() {
        super.onResume();
        File directory = getExternalFilesDir(null);
        if (directory != null) importSettings(new File(directory, "live.json"));
        importSettings(new File(getFilesDir(), "live.json"));
        url.setText(settings(this).getString("url", DEFAULT_ORIGIN));
        key.setText(settings(this).getString("key", ""));
        audio.setChecked(settings(this).getBoolean("audio", true));
        quality.setSelection(Math.max(0, Math.min(2, settings(this).getInt("quality", 1))));
        configuration.setVisibility(isValid(url.getText().toString(), key.getText().toString()) ? View.GONE : View.VISIBLE);
        main.removeCallbacks(refresh);
        refresh.run();
    }

    @Override protected void onPause() {
        main.removeCallbacks(refresh);
        super.onPause();
    }

    private void importSettings(File file) {
        if (!file.isFile() || file.length() > 2048) return;
        try {
            JSONObject value = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            String origin = value.getString("url").replaceFirst("/+$", "");
            String secret = value.getString("publishKey");
            if (isValid(origin, secret)
                    && settings(this).edit().putString("url", origin).putString("key", secret)
                    .remove("resolved").commit()) {
                Files.delete(file.toPath());
            }
        } catch (Exception ignored) {
            Toast.makeText(this, "Impossible de lire la configuration du partage.", Toast.LENGTH_LONG).show();
        }
    }

    private void startCapture() {
        if (CaptureService.running) {
            openBeatSaber();
            return;
        }
        if (resolving) return;
        String origin = url.getText().toString().trim().replaceFirst("/+$", "");
        String secret = key.getText().toString().trim();
        if (!isValid(origin, secret)) {
            CaptureService.status = "Renseigne l’adresse HTTPS et la clé de diffusion.";
            status.setText(CaptureService.status);
            configuration.setVisibility(View.VISIBLE);
            return;
        }
        settings(this).edit().putString("url", origin).putString("key", secret)
                .putBoolean("audio", audio.isChecked()).putInt("quality", quality.getSelectedItemPosition()).apply();
        resolving = true;
        start.setEnabled(false);
        CaptureService.status = "Recherche du serveur live…";
        new Thread(() -> {
            String resolved = LiveDiscovery.resolve(origin);
            main.post(() -> {
                resolving = false;
                start.setEnabled(true);
                if (isFinishing() || isDestroyed()) return;
                if (resolved == null && isDiscoveryOrigin(origin)) {
                    CaptureService.status = "Le direct n’est pas en ligne. Relance l’hébergement puis réessaie.";
                    status.setText(CaptureService.status);
                    return;
                }
                String target = resolved != null ? resolved : origin;
                settings(this).edit().putString("resolved", target).apply();
                beginCapture();
            });
        }, "Live discovery").start();
    }

    private void beginCapture() {
        if (audio.isChecked() && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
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
            CaptureService.status = "Le partage d’écran n’a pas été autorisé.";
            status.setText(CaptureService.status);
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
