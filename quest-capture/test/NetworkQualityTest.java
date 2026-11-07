package fr.beatsaber.questlive.capture;

public final class NetworkQualityTest {
    public static void main(String[] args) {
        NetworkQuality quality = new NetworkQuality(7_000_000);
        quality.sample(400, 250, true);
        if (quality.bitrate() != 7_000_000) throw new AssertionError("One slow upload must not change quality");
        quality.sample(400, 250, true);
        if (quality.bitrate() >= 7_000_000) throw new AssertionError("Persistent congestion must reduce bitrate");
        for (int i = 0; i < 100; i++) quality.sample(1000, 250, false);
        if (quality.bitrate() != 2_000_000) throw new AssertionError("The encoder must keep its minimum bitrate");
        for (int i = 0; i < 47; i++) quality.sample(40, 250, true);
        if (quality.bitrate() != 2_000_000) throw new AssertionError("Recovery must wait for sustained health");
        for (int i = 0; i < 1000; i++) quality.sample(40, 250, true);
        if (quality.bitrate() != 7_000_000) throw new AssertionError("Recovery must return to the selected ceiling");
        NetworkQuality economy = new NetworkQuality(3_000_000);
        for (int i = 0; i < 1000; i++) economy.sample(40, 250, true);
        if (economy.bitrate() > 3_000_000) throw new AssertionError("Economy must keep its selected ceiling");
        System.out.println("Network adaptation: congestion, minimum, recovery delay and quality ceiling passed");
    }
}
