package fr.beatsaber.questlive.capture;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.pm.PackageManager;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;

public final class CaptureService extends Service {
    private static final String CHANNEL = "quest-live";
    private static final String STOP = "fr.beatsaber.questlive.capture.STOP";
    static volatile boolean running;
    static volatile String status = "Partage arrêté";
    static volatile String details = "";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor uploads = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(1), new ThreadPoolExecutor.DiscardOldestPolicy());
    private volatile boolean stopping;
    private volatile boolean attemptedUpload;
    private MediaProjection projection;
    private String configured;
    private volatile String origin;
    private String key;
    private String session;
    private volatile long nextDiscovery;
    private int uploadedSegments;
    private long nextSequence;
    private volatile long lastUploadMs;
    private volatile int droppedSegments;
    private NetworkQuality networkQuality;
    private boolean audioEnabled;

    private final MediaProjection.Callback callback = new MediaProjection.Callback() {
        @Override public void onStop() {
            status = "Partage terminé par le casque";
            stopSelf();
        }
    };

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL, "Partage Quest", NotificationManager.IMPORTANCE_LOW));
        status = "Démarrage du partage d’écran";
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        SharedPreferences settings = CaptureActivity.settings(this);
        configured = settings.getString("url", "");
        origin = settings.getString("resolved", "");
        if (!CaptureActivity.isValidOrigin(origin)) origin = configured;
        key = settings.getString("key", "");
        audioEnabled = settings.getBoolean("audio", true);
        int quality = settings.getInt("quality", 1);
        networkQuality = new NetworkQuality(quality == 0 ? 3_000_000 : quality == 2 ? 10_000_000 : 7_000_000);
        session = UUID.randomUUID().toString().replace("-", "");
        Intent data = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra("projection", Intent.class)
                : intent.getParcelableExtra("projection");
        if (data == null || !CaptureActivity.isValid(origin, key)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
            projection = manager.getMediaProjection(intent.getIntExtra("result", Activity.RESULT_CANCELED), data);
            if (projection == null) throw new IllegalStateException("Token de projection absent");
            projection.registerCallback(callback, main);
            running = true;
            new Thread(this::encode, "Quest screen encoder").start();
        } catch (RuntimeException failure) {
            Log.w("QuestLiveCapture", "Projection refused", failure);
            status = "Le casque a refusé le partage d’écran";
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        PendingIntent app = PendingIntent.getActivity(this, 0, new Intent(this, CaptureActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, CaptureService.class).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CHANNEL)
                .setContentTitle("Beat Saber Live")
                .setContentText(status)
                .setSmallIcon(android.R.drawable.presence_video_online)
                .setContentIntent(app).setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Arrêter", stop).build())
                .build();
    }

    private void encode() {
        MediaCodec encoder = null;
        Surface surface = null;
        VirtualDisplay display = null;
        FrameComposer composer = null;
        GameAudio audio = null;
        boolean started = false;
        try {
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC,
                    FrameComposer.WIDTH * 2, FrameComposer.HEIGHT);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
            format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0);
            int activeBitrate = networkQuality.bitrate();
            format.setInteger(MediaFormat.KEY_BIT_RATE, activeBitrate);
            format.setInteger(MediaFormat.KEY_FRAME_RATE, FrameComposer.FPS);
            format.setFloat(MediaFormat.KEY_I_FRAME_INTERVAL, .25f);
            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            surface = encoder.createInputSurface();
            encoder.start();
            started = true;
            composer = new FrameComposer(surface);
            display = projection.createVirtualDisplay("Quest screen share", FrameComposer.WIDTH, FrameComposer.WIDTH,
                    getResources().getDisplayMetrics().densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    composer.headsetSurface(), null, null);
            if (display == null) throw new IllegalStateException("Surface de partage indisponible");
            SpectatorSurfaceProvider.attach(session, composer.spectatorSurface());
            audio = startAudio();
            Log.i("QuestLiveCapture", "720p stereo views compositor active; game audio " + (audio != null));
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            AvcSegments segments = new AvcSegments();
            long nextFrame = System.nanoTime();
            long nextKeyframe = nextFrame + 250_000_000L;
            while (!stopping) {
                long now = System.nanoTime();
                int desiredBitrate = networkQuality.bitrate();
                if (desiredBitrate != activeBitrate) {
                    Bundle bitrate = new Bundle();
                    bitrate.putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, desiredBitrate);
                    encoder.setParameters(bitrate);
                    activeBitrate = desiredBitrate;
                    Log.i("QuestLiveCapture", "Uplink bitrate " + activeBitrate);
                }
                if (now >= nextKeyframe) {
                    Bundle parameters = new Bundle();
                    parameters.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
                    encoder.setParameters(parameters);
                    nextKeyframe = now + 250_000_000L;
                }
                if (now >= nextFrame) {
                    composer.render();
                    nextFrame = Math.max(nextFrame + FrameComposer.FRAME_NS, now);
                }
                int index = encoder.dequeueOutputBuffer(info, 2_000);
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat output = encoder.getOutputFormat();
                    for (String field : new String[]{"csd-0", "csd-1"}) {
                        ByteBuffer parameter = output.getByteBuffer(field);
                        if (parameter != null) segments.add(annexB(parameter.duplicate()), 0);
                    }
                }
                if (index < 0) continue;
                try {
                    ByteBuffer encoded = encoder.getOutputBuffer(index);
                    if (encoded == null || info.size == 0 || info.size > AvcSegments.MAX_BYTES) continue;
                    encoded.position(info.offset);
                    encoded.limit(info.offset + info.size);
                    AvcSegments.Segment segment = segments.add(annexB(encoded), info.presentationTimeUs);
                    if (segment != null && !stopping) {
                        boolean hasAudio = audio != null && audio.active();
                        ByteArrayOutputStream packet = new ByteArrayOutputStream(segment.bytes.length + 24_000);
                        AvcSegments.writeInt(packet, segment.bytes.length);
                        packet.write(segment.bytes, 0, segment.bytes.length);
                        if (hasAudio) audio.append(packet, segment.startUs, segment.durationUs);
                        byte[] bytes = packet.toByteArray();
                        long sequence = nextSequence++;
                        if (uploads.getQueue().remainingCapacity() == 0) droppedSegments++;
                        uploads.execute(() -> publish(bytes, segment.durationUs, hasAudio, sequence));
                    }
                } finally {
                    encoder.releaseOutputBuffer(index, false);
                }
            }
        } catch (IOException | RuntimeException failure) {
            if (!stopping) {
                Log.w("QuestLiveCapture", "Screen encoder failed", failure);
                status = "Impossible de capturer l’écran";
                main.post(this::stopSelf);
            }
        } finally {
            SpectatorSurfaceProvider.detach(session);
            if (display != null) display.release();
            if (audio != null) audio.close();
            if (composer != null) composer.close();
            if (surface != null) surface.release();
            if (encoder != null) {
                try {
                    if (started) encoder.stop();
                } finally {
                    encoder.release();
                }
            }
        }
    }

    private GameAudio startAudio() {
        if (!audioEnabled || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return null;
        try {
            int uid = getPackageManager().getApplicationInfo("com.beatgames.beatsaber", 0).uid;
            return new GameAudio(projection, uid);
        } catch (IOException | PackageManager.NameNotFoundException | RuntimeException error) {
            Log.w("QuestLiveCapture", "Game audio capture unavailable", error);
            return null;
        }
    }

    private static byte[] annexB(ByteBuffer input) {
        if (input.remaining() < 4) return new byte[0];
        int start = input.position();
        if (input.get(start) == 0 && input.get(start + 1) == 0
                && (input.get(start + 2) == 1 || (input.get(start + 2) == 0 && input.get(start + 3) == 1))) {
            byte[] bytes = new byte[input.remaining()];
            input.get(bytes);
            return bytes;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(input.remaining());
        while (input.remaining() >= 4) {
            int length = input.getInt();
            if (length < 1 || length > input.remaining()) return new byte[0];
            out.write(0);
            out.write(0);
            out.write(0);
            out.write(1);
            byte[] nal = new byte[length];
            input.get(nal);
            out.write(nal, 0, length);
        }
        return input.hasRemaining() ? new byte[0] : out.toByteArray();
    }

    private void publish(byte[] bytes, long durationUs, boolean hasAudio, long sequence) {
        if (stopping) return;
        attemptedUpload = true;
        long startedAt = System.nanoTime();
        int code = request("POST", bytes, durationUs, hasAudio, sequence);
        lastUploadMs = (System.nanoTime() - startedAt) / 1_000_000;
        networkQuality.sample(lastUploadMs, Math.max(1, durationUs / 1000), code == 202 || code == 204);
        // The tunnel of a quick-tunnel run can be replaced while Beat Saber is
        // still open. Retry the published address after a failed upload instead
        // of keeping a dead host until the next screen-share start.
        if (code == -1 && CaptureActivity.isDiscoveryOrigin(configured)
                && SystemClock.elapsedRealtime() >= nextDiscovery) {
            nextDiscovery = SystemClock.elapsedRealtime() + 30_000;
            String resolved = LiveDiscovery.resolve(configured);
            if (resolved != null) origin = resolved;
        }
        details = String.format(java.util.Locale.FRANCE, "720p · %.1f Mb/s · envoi %d ms · son %s%s",
                networkQuality.bitrate() / 1_000_000.0, lastUploadMs, hasAudio ? "activé" : "désactivé",
                droppedSegments > 0 ? " · Wi-Fi instable" : "");
        if (++uploadedSegments % 40 == 0) {
            Log.i("QuestLiveCapture", "Segment " + durationUs / 1000 + " ms; upload "
                    + (System.nanoTime() - startedAt) / 1_000_000 + " ms; HTTP " + code);
        }
        if (stopping) return;
        String next = code == 204 ? "Vues synchronisées en direct"
                : code == 202 ? "Préparation du direct"
                : code == 401 ? "Clé de diffusion refusée"
                : code == 410 ? "Diffusion remplacée. Relance le partage."
                : "Connexion au serveur live en cours";
        if (!next.equals(status)) {
            status = next;
            Log.i("QuestLiveCapture", "Synchronized upload HTTP " + code);
            main.post(() -> {
                if (!stopping) getSystemService(NotificationManager.class).notify(1, notification());
            });
        }
        if (code == 401 || code == 410) main.post(this::stopSelf);
    }

    private int request(String method, byte[] bytes, long durationUs, boolean hasAudio, long sequence) {
        HttpsURLConnection connection = null;
        try {
            connection = (HttpsURLConnection) new URL(origin + "/api/ingest/sync").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(4_000);
            connection.setReadTimeout(5_000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Authorization", "Bearer " + key);
            connection.setRequestProperty("X-Live-Session", session);
            if (bytes != null) {
                connection.setRequestProperty("Content-Type", "application/octet-stream");
                connection.setRequestProperty("X-Live-Duration-Us", Long.toString(durationUs));
                connection.setRequestProperty("X-Live-Audio", hasAudio ? "1" : "0");
                connection.setRequestProperty("X-Live-Sequence", Long.toString(sequence));
                connection.setFixedLengthStreamingMode(bytes.length);
                connection.setDoOutput(true);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
            }
            return connection.getResponseCode();
        } catch (IOException ignored) {
            return -1;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    @Override public void onDestroy() {
        stopping = true;
        running = false;
        uploads.getQueue().clear();
        // A slow/in-flight POST must not hold the stop request behind it.
        // The server retires this session before accepting any late body.
        if (attemptedUpload) new Thread(() -> request("DELETE", null, 0, false, 0), "Quest live stop").start();
        uploads.shutdown();
        if (projection != null) {
            projection.unregisterCallback(callback);
            projection.stop();
        }
        if (status.startsWith("Vue") || status.startsWith("Préparation") || status.startsWith("Connexion")) {
            status = "Partage arrêté";
        }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
