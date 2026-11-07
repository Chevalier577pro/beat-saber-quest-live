package fr.beatsaber.questlive.capture;

import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLExt;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.view.Surface;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;

final class FrameComposer implements AutoCloseable {
    static final int WIDTH = 1280;
    static final int HEIGHT = 720;
    static final int FPS = 30;
    static final long FRAME_NS = 1_000_000_000L / FPS;
    private static final long BUFFER_NS = 90_000_000L;
    private static final int HISTORY = 6;
    private static final int EGL_RECORDABLE_ANDROID = 0x3142;

    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext context = EGL14.EGL_NO_CONTEXT;
    private EGLSurface output = EGL14.EGL_NO_SURFACE;
    private Input pov;
    private Input spectator;
    private Program external;
    private Program blit;
    private int framebuffer;
    private long lastVideoTime;
    private long largestPairGap;
    private int pairedFrames;
    private final FloatBuffer quad = ByteBuffer.allocateDirect(8 * Float.BYTES)
            .order(ByteOrder.nativeOrder()).asFloatBuffer();

    FrameComposer(Surface encoder) {
        quad.put(new float[]{-1,-1, 1,-1, -1,1, 1,1}).rewind();
        try {
            display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
            int[] version = new int[2];
            require(EGL14.eglInitialize(display, version, 0, version, 1));
            int[] attributes = {EGL14.EGL_RED_SIZE,8, EGL14.EGL_GREEN_SIZE,8, EGL14.EGL_BLUE_SIZE,8,
                    EGL14.EGL_SURFACE_TYPE,EGL14.EGL_WINDOW_BIT, EGL14.EGL_RENDERABLE_TYPE,EGL14.EGL_OPENGL_ES2_BIT,
                    EGL_RECORDABLE_ANDROID,1, EGL14.EGL_NONE};
            EGLConfig[] config = new EGLConfig[1];
            int[] count = new int[1];
            require(EGL14.eglChooseConfig(display, attributes, 0, config, 0, 1, count, 0) && count[0] > 0);
            context = EGL14.eglCreateContext(display, config[0], EGL14.EGL_NO_CONTEXT,
                    new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION,2,EGL14.EGL_NONE}, 0);
            output = EGL14.eglCreateWindowSurface(display, config[0], encoder, new int[]{EGL14.EGL_NONE}, 0);
            require(EGL14.eglMakeCurrent(display, output, output, context));
            EGL14.eglSwapInterval(display, 0);
            int[] buffers = new int[1];
            GLES20.glGenFramebuffers(1, buffers, 0);
            framebuffer = buffers[0];
            external = new Program(true);
            blit = new Program(false);
            pov = new Input(WIDTH, WIDTH);
            spectator = new Input(WIDTH, HEIGHT);
        } catch (RuntimeException error) {
            close();
            throw error;
        }
    }

    Surface headsetSurface() { return pov.surface; }
    Surface spectatorSurface() { return spectator.surface; }

    boolean render() {
        latch(pov, (float) HEIGHT / WIDTH);
        latch(spectator, 1.0f);
        long target = System.nanoTime() - BUFFER_NS;
        int first = pov.closest(target, FRAME_NS * 2);
        if (first < 0 || target <= lastVideoTime) return false;
        int second = spectator.closest(pov.times[first], FRAME_NS);
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0);
        GLES20.glViewport(0, 0, WIDTH * 2, HEIGHT);
        GLES20.glClearColor(.035f, .045f, .07f, 1);
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        GLES20.glViewport(0, 0, WIDTH, HEIGHT);
        draw(blit, GLES20.GL_TEXTURE_2D, pov.frames[first]);
        if (second >= 0) {
            GLES20.glViewport(WIDTH, 0, WIDTH, HEIGHT);
            draw(blit, GLES20.GL_TEXTURE_2D, spectator.frames[second]);
            largestPairGap = Math.max(largestPairGap, Math.abs(pov.times[first] - spectator.times[second]));
            if (++pairedFrames == FPS * 10) {
                android.util.Log.i("QuestLiveCapture", "Paired 300 frames; maximum input gap "
                        + largestPairGap / 1_000_000.0 + " ms");
                pairedFrames = 0;
                largestPairGap = 0;
            }
        }
        require(EGLExt.eglPresentationTimeANDROID(display, output, target));
        require(EGL14.eglSwapBuffers(display, output));
        lastVideoTime = target;
        return true;
    }

    private void latch(Input input, float crop) {
        input.texture.updateTexImage();
        long stamp = input.texture.getTimestamp();
        if (stamp <= 0 || stamp == input.lastStamp) return;
        input.lastStamp = stamp;
        long received = System.nanoTime();
        if (stamp < received - 500_000_000L || stamp > received + 20_000_000L) {
            // Some system producers use an epoch local to the surface.
            if (input.epochOffset == Long.MIN_VALUE) input.epochOffset = received - stamp;
            stamp += input.epochOffset;
        }
        int index = input.next;
        input.next = (index + 1) % HISTORY;
        input.texture.getTransformMatrix(input.transform);
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, framebuffer);
        GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0,
                GLES20.GL_TEXTURE_2D, input.frames[index], 0);
        GLES20.glViewport(0, 0, WIDTH, HEIGHT);
        GLES20.glUseProgram(external.id);
        GLES20.glUniformMatrix4fv(external.transform, 1, false, input.transform, 0);
        GLES20.glUniform1f(external.crop, crop);
        draw(external, GLES11Ext.GL_TEXTURE_EXTERNAL_OES, input.external);
        input.times[index] = stamp;
    }

    private void draw(Program program, int target, int texture) {
        GLES20.glUseProgram(program.id);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(target, texture);
        GLES20.glUniform1i(program.sampler, 0);
        GLES20.glEnableVertexAttribArray(program.position);
        GLES20.glVertexAttribPointer(program.position, 2, GLES20.GL_FLOAT, false, 0, quad);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDisableVertexAttribArray(program.position);
    }

    @Override public void close() {
        if (pov != null) pov.close();
        if (spectator != null) spectator.close();
        if (display != EGL14.EGL_NO_DISPLAY) {
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (output != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, output);
            if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context);
            EGL14.eglReleaseThread();
            EGL14.eglTerminate(display);
        }
    }

    private static void require(boolean success) {
        if (!success) throw new IllegalStateException("EGL error " + Integer.toHexString(EGL14.eglGetError()));
    }

    private static void configure(int target, int texture) {
        GLES20.glBindTexture(target, texture);
        GLES20.glTexParameteri(target, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(target, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(target, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(target, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
    }

    private static final class Input {
        final SurfaceTexture texture;
        final Surface surface;
        final int external;
        final int[] frames = new int[HISTORY];
        final long[] times = new long[HISTORY];
        final float[] transform = new float[16];
        int next;
        long lastStamp;
        long epochOffset = Long.MIN_VALUE;

        Input(int width, int height) {
            int[] externalName = new int[1];
            GLES20.glGenTextures(1, externalName, 0);
            external = externalName[0];
            configure(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, external);
            texture = new SurfaceTexture(external);
            texture.setDefaultBufferSize(width, height);
            surface = new Surface(texture);
            GLES20.glGenTextures(HISTORY, frames, 0);
            for (int frame : frames) {
                configure(GLES20.GL_TEXTURE_2D, frame);
                GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, WIDTH, HEIGHT,
                        0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
            }
        }

        int closest(long time, long tolerance) {
            int found = -1;
            long best = tolerance + 1;
            for (int index = 0; index < times.length; index++) {
                if (times[index] == 0) continue;
                long gap = Math.abs(time - times[index]);
                if (gap < best) {
                    found = index;
                    best = gap;
                }
            }
            return found;
        }

        void close() {
            surface.release();
            texture.release();
        }
    }

    private static final class Program {
        final int id, position, sampler, transform, crop;

        Program(boolean external) {
            String vertex = "attribute vec2 position; varying vec2 uv;"
                    + (external ? "uniform mat4 transform; uniform float crop;" : "")
                    + "void main(){gl_Position=vec4(position,0.,1.); vec2 tex=position*.5+.5;"
                    + (external ? "uv=(transform*vec4(tex.x,(tex.y-.5)*crop+.5,0.,1.)).xy;" : "uv=tex;")
                    + "}";
            String fragment = (external ? "#extension GL_OES_EGL_image_external : require\n" : "")
                    + "precision mediump float; varying vec2 uv; uniform "
                    + (external ? "samplerExternalOES" : "sampler2D")
                    + " source; void main(){gl_FragColor=texture2D(source,uv);}";
            int vs = shader(GLES20.GL_VERTEX_SHADER, vertex);
            int fs = shader(GLES20.GL_FRAGMENT_SHADER, fragment);
            id = GLES20.glCreateProgram();
            GLES20.glAttachShader(id, vs);
            GLES20.glAttachShader(id, fs);
            GLES20.glLinkProgram(id);
            GLES20.glDeleteShader(vs);
            GLES20.glDeleteShader(fs);
            int[] status = new int[1];
            GLES20.glGetProgramiv(id, GLES20.GL_LINK_STATUS, status, 0);
            if (status[0] == 0) throw new IllegalStateException(GLES20.glGetProgramInfoLog(id));
            position = GLES20.glGetAttribLocation(id, "position");
            sampler = GLES20.glGetUniformLocation(id, "source");
            transform = GLES20.glGetUniformLocation(id, "transform");
            crop = GLES20.glGetUniformLocation(id, "crop");
        }

        private static int shader(int type, String source) {
            int shader = GLES20.glCreateShader(type);
            GLES20.glShaderSource(shader, source);
            GLES20.glCompileShader(shader);
            int[] status = new int[1];
            GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0);
            if (status[0] == 0) throw new IllegalStateException(GLES20.glGetShaderInfoLog(shader));
            return shader;
        }
    }
}
