package fr.beatsaber.questlive.capture;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;

final class AvcSegments {
    static final int MAX_BYTES = 2_500_000;
    private final ByteArrayOutputStream group = new ByteArrayOutputStream();
    private byte[] sps;
    private byte[] pps;
    private long startUs;
    private int frames;
    private boolean collecting;

    static final class Segment {
        final byte[] bytes;
        final long startUs;
        final long durationUs;
        Segment(byte[] bytes, long startUs, long durationUs) {
            this.bytes = bytes;
            this.startUs = startUs;
            this.durationUs = durationUs;
        }
    }

    Segment add(byte[] data, long timestampUs) {
        if (data.length < 4 || data.length > MAX_BYTES) return null;
        boolean idr = false;
        boolean picture = false;
        boolean hasSps = false;
        boolean hasPps = false;
        for (int offset = nalStart(data, 0); offset >= 0;) {
            int header = offset + (data[offset + 2] == 1 ? 3 : 4);
            if (header >= data.length) break;
            int next = nalStart(data, header + 1);
            int end = next < 0 ? data.length : next;
            int type = data[header] & 31;
            if (type == 7) {
                hasSps = true;
                sps = Arrays.copyOfRange(data, offset, end);
            }
            if (type == 8) {
                hasPps = true;
                pps = Arrays.copyOfRange(data, offset, end);
            }
            idr |= type == 5;
            picture |= type == 1 || type == 5;
            offset = next;
        }
        if (!picture) return null;
        Segment previous = null;
        if (idr) {
            long duration = timestampUs - startUs;
            if (collecting && frames > 0 && duration > 0 && duration <= 2_000_000) {
                previous = new Segment(group.toByteArray(), startUs, duration);
            }
            group.reset();
            frames = 0;
            startUs = timestampUs;
            collecting = sps != null && pps != null;
        }
        if (collecting) {
            int size = data.length + (idr && !hasSps ? sps.length : 0) + (idr && !hasPps ? pps.length : 0);
            if (group.size() + 8 + size > MAX_BYTES || ++frames > 70 || timestampUs < startUs) {
                collecting = false;
                group.reset();
            } else {
                writeInt(group, (int) (timestampUs - startUs));
                writeInt(group, size);
                if (idr && !hasSps) group.write(sps, 0, sps.length);
                if (idr && !hasPps) group.write(pps, 0, pps.length);
                group.write(data, 0, data.length);
            }
        }
        return previous;
    }

    static void writeInt(ByteArrayOutputStream output, int value) {
        for (int shift = 24; shift >= 0; shift -= 8) output.write(value >> shift);
    }

    private static int nalStart(byte[] data, int from) {
        for (int i = from; i + 3 < data.length; i++) {
            if (data[i] == 0 && data[i + 1] == 0
                    && (data[i + 2] == 1 || (data[i + 2] == 0 && data[i + 3] == 1))) return i;
        }
        return -1;
    }
}
