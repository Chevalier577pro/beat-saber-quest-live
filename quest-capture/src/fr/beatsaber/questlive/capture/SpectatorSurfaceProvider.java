package fr.beatsaber.questlive.capture;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.view.Surface;

public final class SpectatorSurfaceProvider extends ContentProvider {
    private static Surface surface;
    private static String session;

    static synchronized void attach(String id, Surface target) {
        session = id;
        surface = target;
    }

    static synchronized void detach(String id) {
        if (id.equals(session)) {
            surface = null;
            session = null;
        }
    }

    @Override public Bundle call(String method, String requested, Bundle extras) {
        if (!"com.beatgames.beatsaber".equals(getCallingPackage())) {
            throw new SecurityException("Spectator input is reserved for Beat Saber");
        }
        synchronized (SpectatorSurfaceProvider.class) {
            Bundle result = new Bundle();
            if (surface != null && surface.isValid()) {
                result.putString("session", session);
                if ("surface".equals(method) && session.equals(requested)) result.putParcelable("surface", surface);
            }
            return result;
        }
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return null; }
    @Override public Cursor query(Uri uri, String[] fields, String selection, String[] args, String order) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
