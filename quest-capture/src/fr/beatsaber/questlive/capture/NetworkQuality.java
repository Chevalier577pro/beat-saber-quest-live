package fr.beatsaber.questlive.capture;

/** Bounded, slow recovery; a slow uplink must not become an ever-growing video queue. */
final class NetworkQuality {
    private final int ceiling;
    private int bitrate;
    private int healthy;
    private int slow;
    NetworkQuality(int ceiling) { this.ceiling = ceiling; bitrate = ceiling; }
    synchronized int bitrate() { return bitrate; }
    synchronized void sample(long uploadMs, long segmentMs, boolean accepted) {
        if (!accepted || uploadMs > segmentMs * 0.85) {
            healthy = 0;
            if (++slow >= 2) {
                bitrate = Math.max(2_000_000, bitrate * 3 / 4);
                slow = 0;
            }
        } else if (uploadMs < segmentMs * 0.55) {
            slow = 0;
            if (++healthy >= 48) {
                bitrate = Math.min(ceiling, bitrate + 500_000);
                healthy = 0;
            }
        } else { healthy = 0; slow = 0; }
    }
}
