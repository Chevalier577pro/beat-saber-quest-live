#include "spectator-output.hpp"
#include "main.hpp"

#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <android/native_window.h>
#include <atomic>
#include <deque>
#include <map>
#include <memory>
#include <mutex>

// The pinned Hollywood dependency schedules plugin events on Unity's GL thread.
void IssuePluginEvent(void (*callback)(int), int id);

namespace {
    struct Output {
        ANativeWindow* window;
        const GLuint texture;
        EGLDisplay display = EGL_NO_DISPLAY;
        EGLSurface surface = EGL_NO_SURFACE;
        EGLContext context = EGL_NO_CONTEXT;
        GLuint program = 0;
        GLuint vertices = 0;
        std::atomic<bool> failed = false;
        std::mutex mutex;
        std::deque<int64_t> timestamps;

        Output(ANativeWindow* native, GLuint name) : window(native), texture(name) {}
        ~Output() {
            if (surface != EGL_NO_SURFACE) eglDestroySurface(display, surface);
            if (context != EGL_NO_CONTEXT) eglDestroyContext(display, context);
            ANativeWindow_release(window);
        }
    };

    std::mutex outputsMutex;
    std::map<int, std::shared_ptr<Output>> outputs;
    int nextId = 1;

    std::shared_ptr<Output> Find(int id) {
        std::lock_guard lock(outputsMutex);
        auto entry = outputs.find(id);
        return entry == outputs.end() ? nullptr : entry->second;
    }

    GLuint Compile(GLenum kind, const char* source) {
        const auto shader = glCreateShader(kind);
        glShaderSource(shader, 1, &source, nullptr);
        glCompileShader(shader);
        GLint compiled = GL_FALSE;
        glGetShaderiv(shader, GL_COMPILE_STATUS, &compiled);
        if (compiled == GL_TRUE) return shader;
        glDeleteShader(shader);
        return 0;
    }

    GLuint MakeProgram() {
        constexpr auto vertex = R"(#version 300 es
            out vec2 uv;
            void main() {
                uv = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
                gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
            })";
        constexpr auto fragment = R"(#version 300 es
            precision mediump float;
            in vec2 uv;
            uniform sampler2D frame;
            out vec4 color;
            void main() {
                color = vec4(pow(texture(frame, uv).rgb, vec3(1.0 / 2.2)), 1.0);
            })";
        const auto vs = Compile(GL_VERTEX_SHADER, vertex);
        const auto fs = Compile(GL_FRAGMENT_SHADER, fragment);
        GLuint program = 0;
        if (vs && fs) {
            program = glCreateProgram();
            glAttachShader(program, vs);
            glAttachShader(program, fs);
            glLinkProgram(program);
            GLint linked = GL_FALSE;
            glGetProgramiv(program, GL_LINK_STATUS, &linked);
            if (linked != GL_TRUE) {
                glDeleteProgram(program);
                program = 0;
            }
        }
        if (vs) glDeleteShader(vs);
        if (fs) glDeleteShader(fs);
        return program;
    }

    bool Configure(Output& output, EGLContext sharedContext) {
        output.display = eglGetCurrentDisplay();
        const EGLint attributes[] = {EGL_SURFACE_TYPE, EGL_WINDOW_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
            EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE};
        EGLConfig config;
        EGLint count = 0;
        if (!eglChooseConfig(output.display, attributes, &config, 1, &count) || count == 0) return false;
        const EGLint contextAttributes[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
        output.context = eglCreateContext(output.display, config, sharedContext, contextAttributes);
        if (output.context == EGL_NO_CONTEXT) return false;
        output.surface = eglCreateWindowSurface(output.display, config, output.window, nullptr);
        return output.surface != EGL_NO_SURFACE;
    }

    void Draw(int id) {
        const auto output = Find(id);
        if (!output || output->failed) return;
        int64_t timestamp;
        {
            std::lock_guard lock(output->mutex);
            if (output->timestamps.empty()) return;
            timestamp = output->timestamps.front();
            output->timestamps.pop_front();
        }
        const auto unityDisplay = eglGetCurrentDisplay();
        const auto unityContext = eglGetCurrentContext();
        const auto unityDraw = eglGetCurrentSurface(EGL_DRAW);
        const auto unityRead = eglGetCurrentSurface(EGL_READ);
        if (output->surface == EGL_NO_SURFACE && !Configure(*output, unityContext)) {
            output->failed = true;
            logger.warn("Quest Live could not open the spectator surface (EGL {})", eglGetError());
            return;
        }

        // The shared texture was rendered by Unity's context. Queue a GPU
        // fence before sampling it from the separate context.
        const auto fence = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
        glFlush();
        if (!eglMakeCurrent(output->display, output->surface, output->surface, output->context)) {
            if (fence) glDeleteSync(fence);
            output->failed = true;
            logger.warn("Quest Live could not bind the spectator surface (EGL {})", eglGetError());
            return;
        }
        if (fence) {
            glWaitSync(fence, 0, GL_TIMEOUT_IGNORED);
            glDeleteSync(fence);
        }
        if (!output->program) {
            output->program = MakeProgram();
            glGenVertexArrays(1, &output->vertices);
            eglSwapInterval(output->display, 0);
        }
        static const auto presentationTime = reinterpret_cast<PFNEGLPRESENTATIONTIMEANDROIDPROC>(
            eglGetProcAddress("eglPresentationTimeANDROID"));
        if (output->program && presentationTime) {
            glViewport(0, 0, SpectatorOutput::width, SpectatorOutput::height);
            glUseProgram(output->program);
            glBindVertexArray(output->vertices);
            glActiveTexture(GL_TEXTURE0);
            glBindTexture(GL_TEXTURE_2D, output->texture);
            glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
            presentationTime(output->display, output->surface, timestamp);
            if (!eglSwapBuffers(output->display, output->surface)) {
                output->failed = true;
                logger.warn("Quest Live spectator surface stopped (EGL {})", eglGetError());
            }
        } else {
            output->failed = true;
            logger.warn("Quest Live could not initialize the spectator blit");
        }
        // Unity may overwrite the shared render texture on its next frame.
        // Order that write after this context has finished sampling it.
        const auto copied = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
        glFlush();
        if (!eglMakeCurrent(unityDisplay, unityDraw, unityRead, unityContext)) {
            output->failed = true;
            logger.warn("Quest Live could not restore Unity's EGL context (EGL {})", eglGetError());
            return;
        }
        if (copied) {
            glWaitSync(copied, 0, GL_TIMEOUT_IGNORED);
            glDeleteSync(copied);
        }
    }

    void Destroy(int id) {
        auto output = Find(id);
        if (!output) return;
        if (output->program) glDeleteProgram(output->program);
        std::lock_guard lock(outputsMutex);
        outputs.erase(id);
    }
}

int SpectatorOutput::Open(ANativeWindow* ownedWindow, unsigned int texture) {
    auto output = std::make_shared<Output>(ownedWindow, texture);
    std::lock_guard lock(outputsMutex);
    const int id = nextId++;
    outputs.emplace(id, std::move(output));
    return id;
}

void SpectatorOutput::Frame(int id, int64_t timestamp) {
    const auto output = Find(id);
    if (!output || output->failed) return;
    {
        std::lock_guard lock(output->mutex);
        if (output->timestamps.size() >= 4) return;
        output->timestamps.push_back(timestamp);
    }
    IssuePluginEvent(Draw, id);
}

bool SpectatorOutput::Failed(int id) {
    const auto output = Find(id);
    return !output || output->failed;
}

void SpectatorOutput::Close(int id) {
    IssuePluginEvent(Destroy, id);
}
