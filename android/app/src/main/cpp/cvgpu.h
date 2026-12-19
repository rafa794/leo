// Corners (OpenCV's goodFeaturesToTrack) with the heavy part on the GPU: GLES 3.1 compute does the corner strength of every
// pixel and keeps the local maxima; sorting and spacing them out stays on the processor. Used from one thread.
#pragma once
#include <EGL/egl.h>
#include <GLES3/gl31.h>
#include <android/log.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>
#include <vector>
#include <opencv2/core/core.hpp>

// Following them (calcOpticalFlowPyrLK there and back, 21×21, 4 sizes) too: one work group a point. All in full-size pixels.
static const char *FLOW = R"(#version 310 es
layout(local_size_x=63) in; precision highp float; precision highp int; precision highp sampler2D;
layout(binding=0) uniform sampler2D A; layout(binding=1) uniform sampler2D B;
layout(std430,binding=0) readonly buffer I{vec2 pt[];}; layout(std430,binding=1) writeonly buffer O{vec4 res[];};
shared vec3 T[441]; shared vec3 P[63]; shared vec2 cur, last; shared vec3 inv; shared int go, good;
vec2 z; float lod; int dir;
float at(bool first, vec2 p){ vec2 u=(p+.5)/z; return 255.*((first==(dir==0))?textureLod(A,u,lod).r:textureLod(B,u,lod).r); }
vec3 total(){ vec3 t=vec3(0.); for(int i=0;i<63;i++)t+=P[i]; return t; }
void main(){
  int me=int(gl_LocalInvocationID.x); uint id=gl_WorkGroupID.x; z=vec2(textureSize(A,0));
  vec2 start=pt[id], there=start;
  if(me==0){good=1; cur=start;}
  memoryBarrierShared(); barrier();
  for(dir=0;dir<2;dir++){
    vec2 from=dir==0?start:there;
    for(int L=3;L>=0;L--){
      float s=float(1<<L); lod=float(L);
      vec3 g=vec3(0.);
      for(int i=me;i<441;i+=63){
        vec2 q=from+vec2(i%21-10,i/21-10)*s;
        float a=at(true,q+vec2(-s,-s)),b=at(true,q+vec2(0.,-s)),c=at(true,q+vec2(s,-s)),d=at(true,q+vec2(-s,0.)),f=at(true,q+vec2(s,0.)),h=at(true,q+vec2(-s,s)),k=at(true,q+vec2(0.,s)),j=at(true,q+vec2(s,s));
        vec2 e=vec2(3.*(c+j-a-h)+10.*(f-d),3.*(h+j-a-c)+10.*(k-b))/32.;
        T[i]=vec3(at(true,q),e); g+=vec3(e.x*e.x,e.x*e.y,e.y*e.y);
      }
      P[me]=g; memoryBarrierShared(); barrier();
      if(me==0){
        vec3 m=total(); float det=m.x*m.z-m.y*m.y, low=(m.x+m.z-sqrt((m.x-m.z)*(m.x-m.z)+4.*m.y*m.y))/882.;
        go=1; last=vec2(0.);
        if(low<.1||det<1e-6){go=0; if(L==0)good=0;} else inv=vec3(m.z,-m.y,m.x)/det;
      }
      memoryBarrierShared(); barrier();
      for(int n=0;n<30;n++){
        if(go==0)break;
        vec2 w=vec2(0.);
        for(int i=me;i<441;i+=63) w+=(at(false,cur+vec2(i%21-10,i/21-10)*s)-T[i].x)*T[i].yz;
        P[me]=vec3(w,0.); memoryBarrierShared(); barrier();
        if(me==0){
          vec2 v=total().xy, m=-vec2(inv.x*v.x+inv.y*v.y,inv.y*v.x+inv.z*v.y);
          cur+=m*s;
          if(dot(m,m)<=1e-4)go=0;
          else if(n>0&&abs(m.x+last.x)<.01&&abs(m.y+last.y)<.01){cur-=m*s*.5; go=0;}
          last=m;
          if(any(lessThan(cur,vec2(-21.*s)))||any(greaterThan(cur,z+21.*s))){go=0; good=0;}
        }
        memoryBarrierShared(); barrier();
      }
    }
    if(dir==0){ there=cur; memoryBarrierShared(); barrier(); }
  }
  if(me==0) res[id]=vec4(there,distance(cur,start),good==1&&all(greaterThanEqual(there,vec2(0.)))&&all(lessThan(there,z))?1.:0.);
})";

struct GpuCorners {
    static const int CAP = 60000; // local maxima kept (3 ints each)
    EGLDisplay d = EGL_NO_DISPLAY; EGLContext c = EGL_NO_CONTEXT; EGLSurface s = EGL_NO_SURFACE;
    GLuint prog[3] = {0, 0, 0}, flow = 0, pics[3] = {0, 0, 0}, in = 0, out[2] = {0, 0}, src = 0, grad = 0, eig = 0, buf[2] = {0, 0};
    GLsync sync[2] = {nullptr, nullptr}, fsync[2] = {nullptr, nullptr};
    int W = 0, H = 0;
    bool ok = false;

    static GLuint make(const char *body, bool whole = false) {
        std::string t = whole ? std::string(body) : std::string("#version 310 es\nlayout(local_size_x=8,local_size_y=8) in; precision highp float; precision highp int; precision highp sampler2D; precision highp image2D;\n") + body;
        const char *p = t.c_str();
        GLuint sh = glCreateShader(GL_COMPUTE_SHADER), pr = glCreateProgram();
        glShaderSource(sh, 1, &p, nullptr); glCompileShader(sh);
        GLint built = 0; glGetShaderiv(sh, GL_COMPILE_STATUS, &built);
        if (!built) { char b[600] = ""; glGetShaderInfoLog(sh, 600, nullptr, b); __android_log_print(ANDROID_LOG_WARN, "LeoVision", "compute shader: %s", b); }
        glAttachShader(pr, sh); glLinkProgram(pr); glDeleteShader(sh);
        GLint good = 0;
        glGetProgramiv(pr, GL_LINK_STATUS, &good);
        if (!good) { char b[600] = ""; glGetProgramInfoLog(pr, 600, nullptr, b); __android_log_print(ANDROID_LOG_WARN, "LeoVision", "corners shader: %s", b); glDeleteProgram(pr); return 0; }
        return pr;
    }
    static GLuint tex(GLenum f, int w, int h) {
        GLuint t; glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); glTexStorage2D(GL_TEXTURE_2D, 1, f, w, h);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        return t;
    }
    bool open(int w, int h) {
        W = w; H = h;
        d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        if (!eglInitialize(d, nullptr, nullptr)) return false;
        const EGLint ca[] = {EGL_RENDERABLE_TYPE, 0x40 /* ES3 */, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE};
        EGLConfig cfg; EGLint n = 0;
        if (!eglChooseConfig(d, ca, &cfg, 1, &n) || !n) return false;
        const EGLint xa[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE}, pa[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
        c = eglCreateContext(d, cfg, EGL_NO_CONTEXT, xa);
        s = eglCreatePbufferSurface(d, cfg, pa);
        if (c == EGL_NO_CONTEXT || !eglMakeCurrent(d, s, s, c)) return false;
        GLint a = 0, b = 0; glGetIntegerv(GL_MAJOR_VERSION, &a); glGetIntegerv(GL_MINOR_VERSION, &b);
        if (a * 10 + b < 31) { __android_log_print(ANDROID_LOG_WARN, "LeoVision", "only GLES %d.%d", a, b); return false; }
        prog[0] = make("layout(binding=0) uniform sampler2D s; layout(rgba16f,binding=0) writeonly uniform image2D o;\n"
            "ivec2 z; float g(ivec2 p){p=abs(p); p=min(p,2*(z-1)-p); return texelFetch(s,p,0).r;}\n"
            "void main(){z=textureSize(s,0); ivec2 p=ivec2(gl_GlobalInvocationID.xy); if(any(greaterThanEqual(p,z)))return;\n"
            "float a=g(p+ivec2(-1,-1)),b=g(p+ivec2(0,-1)),c=g(p+ivec2(1,-1)),d=g(p+ivec2(-1,0)),f=g(p+ivec2(1,0)),h=g(p+ivec2(-1,1)),i=g(p+ivec2(0,1)),j=g(p+ivec2(1,1));\n"
            "float x=(c+2.*f+j)-(a+2.*d+h), y=(h+2.*i+j)-(a+2.*b+c); imageStore(o,p,vec4(x*x,x*y,y*y,0.));}");
        prog[1] = make("layout(binding=0) uniform sampler2D s; layout(r32f,binding=0) writeonly uniform image2D o;\n"
            "void main(){ivec2 z=textureSize(s,0),p=ivec2(gl_GlobalInvocationID.xy); if(any(greaterThanEqual(p,z)))return; vec3 m=vec3(0.);\n"
            "for(int j=-1;j<2;j++)for(int i=-1;i<2;i++)m+=texelFetch(s,clamp(p+ivec2(i,j),ivec2(0),z-1),0).rgb;\n"
            "float a=m.x*.5,c=m.z*.5; imageStore(o,p,vec4(a+c-sqrt((a-c)*(a-c)+m.y*m.y)));}");
        prog[2] = make("layout(binding=0) uniform sampler2D s; layout(std430,binding=0) buffer B{uint n; uint v[];};\n"
            "void main(){ivec2 z=textureSize(s,0),p=ivec2(gl_GlobalInvocationID.xy); if(any(lessThan(p,ivec2(1)))||any(greaterThanEqual(p,z-1)))return;\n"
            "float e=texelFetch(s,p,0).r; if(e<=1e-6)return; for(int j=-1;j<2;j++)for(int i=-1;i<2;i++)if(texelFetch(s,p+ivec2(i,j),0).r>e)return;\n"
            "uint k=atomicAdd(n,1u); if(k<60000u){v[k*2u]=floatBitsToUint(e); v[k*2u+1u]=uint(p.y)<<16|uint(p.x);}}");
        if (!prog[0] || !prog[1] || !prog[2]) return false;
        if (!(flow = make(FLOW, true))) return false;
        for (GLuint &t : pics) {
            glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); glTexStorage2D(GL_TEXTURE_2D, 4, GL_R8, w, h);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        }
        glGenBuffers(1, &in); glBindBuffer(GL_SHADER_STORAGE_BUFFER, in); glBufferData(GL_SHADER_STORAGE_BUFFER, 400 * 8, nullptr, GL_DYNAMIC_DRAW);
        glGenBuffers(2, out);
        for (GLuint b2 : out) { glBindBuffer(GL_SHADER_STORAGE_BUFFER, b2); glBufferData(GL_SHADER_STORAGE_BUFFER, 400 * 16, nullptr, GL_DYNAMIC_READ); }
        grad = tex(GL_RGBA16F, w, h); eig = tex(GL_R32F, w, h);
        glGenBuffers(2, buf);
        for (GLuint b2 : buf) { glBindBuffer(GL_SHADER_STORAGE_BUFFER, b2); glBufferData(GL_SHADER_STORAGE_BUFFER, 4 + CAP * 8, nullptr, GL_DYNAMIC_READ); }
        return ok = glGetError() == GL_NO_ERROR;
    }
    /** Starts on a picture (slot 0 / 1: one can be under way while the other is read). */
    void start(int k, const cv::Mat &g) {
        src = pics[k % 3];
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1); glPixelStorei(GL_UNPACK_ROW_LENGTH, (GLint) g.step);
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, src);
        glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, W, H, GL_RED, GL_UNSIGNED_BYTE, g.data);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
        glGenerateMipmap(GL_TEXTURE_2D);
        start(k);
    }
    /** The same with picture k already in pics[k % 3], mipmaps too (bggpu.h). */
    void start(int k) {
        const int slot = k & 1;
        src = pics[k % 3];
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, src);
        const GLuint zero = 0;
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, buf[slot]); glBufferSubData(GL_SHADER_STORAGE_BUFFER, 0, 4, &zero);
        glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 0, buf[slot]);
        const GLuint x = (W + 7) / 8, y = (H + 7) / 8;
        glUseProgram(prog[0]); glBindImageTexture(0, grad, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RGBA16F); glDispatchCompute(x, y, 1);
        glMemoryBarrier(GL_TEXTURE_FETCH_BARRIER_BIT);
        glUseProgram(prog[1]); glBindTexture(GL_TEXTURE_2D, grad); glBindImageTexture(0, eig, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_R32F); glDispatchCompute(x, y, 1);
        glMemoryBarrier(GL_TEXTURE_FETCH_BARRIER_BIT);
        glUseProgram(prog[2]); glBindTexture(GL_TEXTURE_2D, eig); glDispatchCompute(x, y, 1);
        glMemoryBarrier(GL_BUFFER_UPDATE_BARRIER_BIT);
        sync[slot] = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0); glFlush();
    }
    struct Raw { std::vector<std::pair<float, unsigned>> v; };
    bool read(int slot, Raw &o) {
        GLenum w = glClientWaitSync(sync[slot], GL_SYNC_FLUSH_COMMANDS_BIT, 2000000000ull);
        glDeleteSync(sync[slot]); sync[slot] = nullptr;
        if (w != GL_ALREADY_SIGNALED && w != GL_CONDITION_SATISFIED) return false;
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, buf[slot]);
        auto *p = (const unsigned *) glMapBufferRange(GL_SHADER_STORAGE_BUFFER, 0, 4 + CAP * 8, GL_MAP_READ_BIT);
        if (!p) return false;
        const unsigned n = std::min(p[0], (unsigned) CAP);
        o.v.resize(n);
        memcpy((void *) o.v.data(), p + 1, n * 8);
        glUnmapBuffer(GL_SHADER_STORAGE_BUFFER);
        return glGetError() == GL_NO_ERROR;
    }
    /** Follows points from picture k - 1 to picture k (both started) and back. */
    void follow(int k, const std::vector<cv::Point2f> &p) {
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, in); glBufferData(GL_SHADER_STORAGE_BUFFER, 400 * 8, nullptr, GL_DYNAMIC_DRAW);
        glBufferSubData(GL_SHADER_STORAGE_BUFFER, 0, p.size() * 8, p.data());
        glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 0, in); glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 1, out[k & 1]);
        glUseProgram(flow);
        glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, pics[k % 3]);
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, pics[(k + 2) % 3]);
        glDispatchCompute((GLuint) p.size(), 1, 1);
        glMemoryBarrier(GL_BUFFER_UPDATE_BARRIER_BIT);
        fsync[k & 1] = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0); glFlush();
    }
    /** → x, y there, how far from home it came back, 1 = found */
    bool followed(int k, std::vector<cv::Vec4f> &o) {
        GLenum w = glClientWaitSync(fsync[k & 1], GL_SYNC_FLUSH_COMMANDS_BIT, 2000000000ull);
        glDeleteSync(fsync[k & 1]); fsync[k & 1] = nullptr;
        if (w != GL_ALREADY_SIGNALED && w != GL_CONDITION_SATISFIED) return false;
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, out[k & 1]);
        void *p = glMapBufferRange(GL_SHADER_STORAGE_BUFFER, 0, (GLsizeiptr) (o.size() * 16), GL_MAP_READ_BIT);
        if (!p) return false;
        memcpy(o.data(), p, o.size() * 16);
        glUnmapBuffer(GL_SHADER_STORAGE_BUFFER);
        return glGetError() == GL_NO_ERROR;
    }
    /** Like goodFeaturesToTrack: at least quality × the best, strongest first, `dist` apart. (On any thread.) */
    static std::vector<cv::Point2f> pick(Raw &r, int w, int h, int most, double quality, int dist) {
        float mx = 0;
        for (auto &e : r.v) mx = std::max(mx, e.first);
        const float lim = (float) (mx * quality);
        r.v.erase(std::remove_if(r.v.begin(), r.v.end(), [&](auto &e) { return e.first <= lim; }), r.v.end());
        auto less = [](const std::pair<float, unsigned> &a, const std::pair<float, unsigned> &b) { return a.first != b.first ? a.first < b.first : a.second < b.second; };
        std::make_heap(r.v.begin(), r.v.end(), less); // (only as many as needed come out in order)
        const int gw = w / dist + 1, gh = h / dist + 1;
        std::vector<std::vector<cv::Point2f>> grid((size_t) gw * gh);
        std::vector<cv::Point2f> out;
        for (auto end = r.v.end(); end != r.v.begin(); ) {
            std::pop_heap(r.v.begin(), end, less);
            const auto e = *--end;
            const int x = e.second & 0xffff, y = e.second >> 16, cx = x / dist, cy = y / dist;
            bool free = true;
            for (int j = std::max(0, cy - 1); free && j <= std::min(gh - 1, cy + 1); j++)
                for (int i = std::max(0, cx - 1); free && i <= std::min(gw - 1, cx + 1); i++)
                    for (auto &q : grid[(size_t) j * gw + i]) if ((q.x - x) * (q.x - x) + (q.y - y) * (q.y - y) < dist * dist) { free = false; break; }
            if (!free) continue;
            grid[(size_t) cy * gw + cx].emplace_back((float) x, (float) y);
            out.emplace_back((float) x, (float) y);
            if ((int) out.size() >= most) break;
        }
        return out;
    }
    void close() {
        if (c != EGL_NO_CONTEXT) { eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT); eglDestroyContext(d, c); }
        if (s != EGL_NO_SURFACE) eglDestroySurface(d, s);
        c = EGL_NO_CONTEXT; s = EGL_NO_SURFACE;
    }
};
