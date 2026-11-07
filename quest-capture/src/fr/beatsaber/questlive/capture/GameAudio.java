package fr.beatsaber.questlive.capture;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.AudioTimestamp;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.ArrayBlockingQueue;

final class GameAudio implements AutoCloseable {
    private static final int RATE = 48_000;
    private static final int CHANNELS = 2;
    private static final int BLOCK_BYTES = 1024 * CHANNELS * Short.BYTES;
    private final ArrayBlockingQueue<Packet> packets = new ArrayBlockingQueue<>(160);
    private final AudioRecord record;
    private final MediaCodec encoder;
    private volatile boolean active = true;

    GameAudio(MediaProjection projection, int gameUid) throws IOException {
        AudioPlaybackCaptureConfiguration configuration = new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUid(gameUid)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build();
        AudioFormat pcm = new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build();
        int minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_STEREO,
                AudioFormat.ENCODING_PCM_16BIT);
        record = new AudioRecord.Builder().setAudioFormat(pcm).setAudioPlaybackCaptureConfig(configuration)
                .setBufferSizeInBytes(Math.max(BLOCK_BYTES * 6, minimum * 2)).build();
        MediaCodec codec = null;
        try {
            MediaFormat format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, CHANNELS);
            format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 160_000);
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, BLOCK_BYTES);
            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            record.startRecording();
            if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                throw new IllegalStateException("Game audio did not start");
            }
        } catch (IOException | RuntimeException error) {
            if (codec != null) codec.release();
            record.release();
            throw error;
        }
        encoder = codec;
        new Thread(this::encode, "Quest game audio").start();
    }

    boolean active() { return active; }

    private void encode() {
        long frames = 0;
        long firstSampleUs = 0;
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        AudioTimestamp stamp = new AudioTimestamp();
        try {
            while (active) {
                int inputIndex = encoder.dequeueInputBuffer(20_000);
                if (inputIndex >= 0) {
                    ByteBuffer input = encoder.getInputBuffer(inputIndex);
                    if (input == null) throw new IllegalStateException("AAC encoder has no input buffer");
                    input.clear();
                    int bytes = record.read(input, BLOCK_BYTES, AudioRecord.READ_BLOCKING);
                    if (bytes <= 0) break;
                    if (firstSampleUs == 0) {
                        if (record.getTimestamp(stamp, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) {
                            firstSampleUs = stamp.nanoTime / 1000 - stamp.framePosition * 1_000_000 / RATE;
                        } else {
                            firstSampleUs = System.nanoTime() / 1000 - bytes / (CHANNELS * Short.BYTES) * 1_000_000L / RATE;
                        }
                    }
                    encoder.queueInputBuffer(inputIndex, 0, bytes, firstSampleUs + frames * 1_000_000L / RATE, 0);
                    frames += bytes / (CHANNELS * Short.BYTES);
                }
                for (int index; (index = encoder.dequeueOutputBuffer(info, 0)) >= 0;) {
                    try {
                        ByteBuffer output = encoder.getOutputBuffer(index);
                        if (output == null || info.size <= 0 || info.size > 8184
                                || (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) continue;
                        byte[] aac = new byte[info.size];
                        output.position(info.offset);
                        output.get(aac);
                        Packet packet = new Packet(info.presentationTimeUs, aac);
                        if (!packets.offer(packet)) {
                            packets.poll();
                            packets.offer(packet);
                        }
                    } finally {
                        encoder.releaseOutputBuffer(index, false);
                    }
                }
            }
        } catch (RuntimeException error) {
            if (active) Log.w("QuestLiveCapture", "Game audio ended", error);
        } finally {
            active = false;
            encoder.release();
            record.release();
        }
    }

    void append(ByteArrayOutputStream output, long start, long duration) {
        long previous = -1;
        for (Packet packet; (packet = packets.peek()) != null && packet.time < start + duration;) {
            packet = packets.poll();
            if (packet == null || packet.time < start || packet.time <= previous) continue;
            AvcSegments.writeInt(output, (int) (packet.time - start));
            AvcSegments.writeInt(output, packet.data.length);
            output.write(packet.data, 0, packet.data.length);
            previous = packet.time;
        }
    }

    @Override public void close() {
        if (!active) return;
        active = false;
        try {
            record.stop();
        } catch (IllegalStateException ignored) {
            // The encoder thread already released the recorder.
        }
    }

    private static final class Packet {
        final long time;
        final byte[] data;
        Packet(long time, byte[] data) {
            this.time = time;
            this.data = data;
        }
    }
}
