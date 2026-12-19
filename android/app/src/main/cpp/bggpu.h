// The picture work of realbg.cpp («Borrar en vídeo», real background) on the GPU, GLES 3.1: the decoder's YUV goes up, the
// filled hole comes back as YUV, nothing in between crosses to the processor. Same steps and numbers as the processor's way in
// realbg.cpp (place / lay / spread / frame): keep them alike. One context, used from one thread. Any failure throws "gpu".
#pragma once
#include "cvgpu.h"
#include <stdexcept>
#include <opencv2/core.hpp>

namespace bggl {
#define HEAD64 "#version 310 es\nlayout(local_size_x=64) in; precision highp float; precision highp int; precision highp sampler2D;\n"
#define FRAG "#version 310 es\nprecision highp float; precision highp int; precision highp sampler2D; out vec4 o;\n"
static const char *VERT = "#version 310 es\nvoid main(){ gl_Position=vec4(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1., 0., 1.); }";
/** region pixel, as shown → RGB 0…255 from the decoder's planes (Job::at + Job::rgb of lama.cpp) */
#define YUV R"(
layout(binding=0) uniform sampler2D Yt; layout(binding=1) uniform sampler2D Ut;
layout(location=20) uniform ivec4 C; layout(location=21) uniform ivec4 D; layout(location=22) uniform vec3 K; layout(location=23) uniform vec2 S;
vec3 rgb(ivec2 p){
  p+=C.xy; ivec2 a=p;
  if(C.z==90)a=ivec2(p.y,D.y-1-p.x); else if(C.z==180)a=D.xy-1-p; else if(C.z==270)a=ivec2(D.x-1-p.y,p.x);
  a-=D.zw; float Y=(texelFetch(Yt,a,0).r*255.-K.z)*S.x; vec2 c=(texelFetch(Ut,a/2,0).rg*255.-128.)*S.y;
  return clamp(vec3(Y+2.*(1.-K.x)*c.y, Y-(2.*K.x*(1.-K.x)*c.y+2.*K.y*(1.-K.y)*c.x)/(1.-K.x-K.y), Y+2.*(1.-K.y)*c.x),0.,255.);
}
)"
#define GO "vec2 go(mat3 m, vec2 p){ vec3 r=m*vec3(p,1.); if(abs(r.z)<1e-9)r.z=1e-9; return r.xy/r.z; }\n"
/** what place() finds: n pairs (place, soft move), how alike; then the soft field every 16 pixels */
#define FB(b, name) "layout(std430,binding=" #b ") buffer " #name "B{int n; float alike; int put; int z; vec4 pd[320]; vec2 grid[];} " #name ";\n"
#define FIELD "layout(location=10) uniform float two;\nvec2 field(vec2 o){ float s=1e-6; vec2 v=vec2(0.); for(int i=0;i<F.n;i++){ vec2 e=F.pd[i].xy-o; float k=exp(-dot(e,e)/two)+1e-6; s+=k; v+=F.pd[i].zw*k; } return v/s; }\n"
/** (small copy) was this pixel of the warped view really seen? */
#define SEEN "layout(binding=2) uniform sampler2D keep; layout(location=2) uniform mat3 m; layout(location=3) uniform int whole;\n" \
    "bool seen(ivec2 p){ vec2 q=go(m,vec2(p)); ivec2 i=ivec2(floor(q+.5)), z=textureSize(keep,0); return all(greaterThanEqual(i,ivec2(0)))&&all(lessThan(i,z))&&(whole==1||texelFetch(keep,i,0).r>.5); }\n"
/** the exact place (region pixels) of pixel i of the box, seen from the other view; cubic like OpenCV's */
#define PLACE(name) "vec2 at" #name "(ivec2 i, mat3 m){ ivec2 k=i/16; vec2 u=vec2(i%16)/16.; int j=k.y*box.w+k.x; " \
    "vec2 e=mix(mix(" #name ".grid[j]," #name ".grid[j+1],u.x),mix(" #name ".grid[j+box.w]," #name ".grid[j+box.w+1],u.x),u.y); " \
    "return (go(m,(vec2(box.xy+i)+.5)*fk-.5+e)+.5)/fk-.5; }\n"
#define CUBIC R"(
layout(location=11) uniform ivec4 box; layout(location=12) uniform ivec2 size; layout(location=13) uniform float fk;
vec4 cw(float x){ float A=-.75, y=x+1., r=1.-x; vec3 w=vec3(((A*y-5.*A)*y+8.*A)*y-4.*A, ((A+2.)*x-(A+3.))*x*x+1., ((A+2.)*r-(A+3.))*r*r+1.); return vec4(w,1.-w.x-w.y-w.z); }
vec3 cubic(sampler2D s, vec2 p){ p=clamp(p,vec2(-1e4),vec2(1e5)); vec2 f=floor(p); vec4 a=cw(p.x-f.x), b=cw(p.y-f.y); vec3 v=vec3(0.); ivec2 z=textureSize(s,0)-1, i=ivec2(f)-1;
  for(int y=0;y<4;y++)for(int x=0;x<4;x++) v+=texelFetch(s,clamp(i+ivec2(x,y),ivec2(0),z),0).rgb*(a[x]*b[y]); return clamp(v,0.,1.)*255.; }
)"
#define PIX "ivec2 p=ivec2(gl_GlobalInvocationID.xy); if(p.x>=size.x||p.y>=size.y)return; int i=p.y*size.x+p.x;\n"
/** level 0 of the soft spread, seen at full size */
#define SOFT "layout(std430,binding=3) buffer RB{vec4 R[];}; layout(location=14) uniform ivec2 low;\n" \
    "vec3 soft(ivec2 p){ vec2 q=clamp((vec2(p)+.5)*vec2(low)/vec2(size)-.5,vec2(0.),vec2(low-1)); ivec2 a=ivec2(q), b=min(a+1,low-1); vec2 f=q-vec2(a); " \
    "return mix(mix(R[a.y*low.x+a.x].rgb,R[a.y*low.x+b.x].rgb,f.x),mix(R[b.y*low.x+a.x].rgb,R[b.y*low.x+b.x].rgb,f.x),f.y); }\n"

// small grey copy: from the planes / from a key
#define GREY R"(
layout(location=0) uniform vec2 sc; layout(location=1) uniform ivec2 full;
float L(ivec2 p){ return floor(dot(SRC(clamp(p,ivec2(0),full-1)),vec3(.299,.587,.114))+.5); }
void main(){ vec2 a=floor(gl_FragCoord.xy)*sc, b=a+sc; ivec2 i=ivec2(a), j=ivec2(ceil(b)); float s=0., t=0.;
  for(int y=i.y;y<j.y;y++)for(int x=i.x;x<j.x;x++){ float w=max(0.,min(b.x,float(x+1))-max(a.x,float(x)))*max(0.,min(b.y,float(y+1))-max(a.y,float(y))); s+=w*L(ivec2(x,y)); t+=w; }
  o=vec4(s/t/255.); })"
static const char *F_GREY = FRAG YUV "\n#define SRC rgb\n" GREY;
static const char *F_GREYK = FRAG "layout(binding=0) uniform sampler2D k;\nvec3 ks(ivec2 p){return texelFetch(k,p,0).rgb*255.;}\n#define SRC ks\n" GREY;
static const char *F_KEY = FRAG YUV "void main(){ o=vec4(floor(rgb(ivec2(gl_FragCoord.xy))+.5)/255.,1.); }";
static const char *F_WARP = FRAG GO "layout(binding=0) uniform sampler2D s; layout(location=2) uniform mat3 m;\n"
    "void main(){ vec2 z=vec2(textureSize(s,0)), q=go(m,floor(gl_FragCoord.xy)); o=any(lessThan(q,vec2(-.5)))||any(greaterThan(q,z-.5))?vec4(0.):textureLod(s,(q+.5)/z,0.); }";

// the followed corners → the ones that agree (medians by counting, as many at once as there are)
static const char *C_TRIM = HEAD64 GO SEEN
    "layout(std430,binding=0) readonly buffer I{vec2 pt[];}; layout(std430,binding=1) readonly buffer O{vec4 res[];};\n" FB(2, F) R"(
layout(location=1) uniform int N; layout(location=4) uniform float lim0;
shared vec2 d[320]; shared float r[320]; shared bool good[320]; shared int cnt; shared float mx,my,mr;
#define MID(V,OUT) for(int i=me;i<N;i+=64) if(good[i]){ int c=0; float v=V(i); for(int j=0;j<N;j++) if(good[j]&&(V(j)<v||(V(j)==v&&j<i)))c++; if(c==cnt/2)OUT=v; }
#define VX(i) d[i].x
#define VY(i) d[i].y
#define VR(i) r[i]
void main(){
  int me=int(gl_LocalInvocationID.x); if(me==0){cnt=0; mx=0.; my=0.; mr=0.;} memoryBarrierShared(); barrier();
  for(int i=me;i<N;i+=64){ vec4 q=res[i]; ivec2 a=ivec2(floor(q.xy+.5)), z=textureSize(keep,0); bool ok=q.w>0.&&q.z<1.&&all(greaterThanEqual(a,ivec2(0)))&&all(lessThan(a,z))&&seen(a); good[i]=ok; d[i]=q.xy-pt[i]; if(ok)atomicAdd(cnt,1); }
  memoryBarrierShared(); barrier();
  if(me==0){ F.n=0; F.alike=-1.; F.put=0; }
  MID(VX,mx) MID(VY,my)
  memoryBarrierShared(); barrier();
  for(int i=me;i<N;i+=64) r[i]=distance(d[i],vec2(mx,my));
  memoryBarrierShared(); barrier();
  MID(VR,mr)
  memoryBarrierShared(); barrier();
  if(me==0&&cnt>=15){ float lim=max(lim0,3.*mr); int n=0; for(int i=0;i<N;i++) if(good[i]&&r[i]<lim) F.pd[n++]=vec4(pt[i],d[i]); F.n=n<12?0:n; }
})";
// alike? sums over the points round the hole, 64 a group
static const char *C_RING = HEAD64 GO SEEN FB(2, F) FIELD R"(
layout(std430,binding=0) readonly buffer I{vec2 ring[];}; layout(std430,binding=1) writeonly buffer O{vec4 part[];};
layout(binding=0) uniform sampler2D g; layout(binding=1) uniform sampler2D wa; layout(location=1) uniform int N;
shared vec4 A[64]; shared vec2 B[64];
float box3(sampler2D s, ivec2 p){ float v=0.; for(int y=-1;y<2;y++)for(int x=-1;x<2;x++)v+=texelFetch(s,p+ivec2(x,y),0).r; return v*(255./9.)-128.; }
void main(){
  int me=int(gl_LocalInvocationID.x), i=int(gl_GlobalInvocationID.x); A[me]=vec4(0.); B[me]=vec2(0.);
  if(i<N&&F.n>0){ vec2 o=ring[i], z=o+field(o); ivec2 q=ivec2(z), s=textureSize(g,0);
    if(z.x>=1.&&z.y>=1.&&q.x<s.x-2&&q.y<s.y-2&&seen(q)){ float u=box3(g,ivec2(o)), v=box3(wa,ivec2(floor(z+.5))); A[me]=vec4(u,v,u*u,v*v); B[me]=vec2(u*v,1.); } }
  memoryBarrierShared(); barrier();
  if(me==0){ vec4 a=vec4(0.); vec2 b=vec2(0.); for(int k=0;k<64;k++){a+=A[k]; b+=B[k];} int w=int(gl_WorkGroupID.x)*2; part[w]=a; part[w+1]=vec4(b,0.,0.); }
})";
static const char *C_SUM = "#version 310 es\nlayout(local_size_x=1) in; precision highp float; precision highp int;\n" FB(2, F) R"(
layout(std430,binding=1) readonly buffer O{vec4 part[];}; layout(location=1) uniform int N;
void main(){ vec4 a=vec4(0.); vec2 b=vec2(0.); for(int i=0;i<N;i++){a+=part[2*i]; b+=part[2*i+1].xy;}
  float c=b.y; if(F.n==0||c<30.){F.alike=-1.; return;} a/=c; float ab=b.x/c, va=a.z-a.x*a.x, vb=a.w-a.y*a.y;
  F.alike=va<9.&&vb<9.?(abs(a.x-a.y)<12.?1.:0.):(ab-a.x*a.y)/sqrt(max(1e-6,va*vb)); })";
static const char *C_GRID = HEAD64 FB(2, F) FIELD R"(
layout(location=11) uniform ivec4 box; layout(location=1) uniform int N; layout(location=13) uniform float fk;
void main(){ int i=int(gl_GlobalInvocationID.x); if(i<N) F.grid[i]=field((vec2(box.xy+ivec2(i%box.w,i/box.w)*16)+.5)*fk-.5); })";

// a picture: the two keys mixed; what differs from the picture outside the hole goes to the spread (one for both: it's linear)
static const char *C_FRAME = YUV GO CUBIC FB(0, P) FB(1, Q) PLACE(P) PLACE(Q) R"(
layout(std430,binding=2) writeonly buffer GB{vec4 G[];}; layout(std430,binding=3) writeonly buffer BB{vec4 B[];};
layout(binding=3) uniform sampler2D k0; layout(binding=4) uniform sampler2D k1; layout(binding=5) uniform sampler2D mask;
layout(location=0) uniform mat3 m0; layout(location=3) uniform mat3 m1; layout(location=6) uniform vec2 share;
void main(){ )" PIX R"(
  vec2 w=share*vec2(P.alike>=.6?1.:0.,Q.alike>=.6?1.:0.); float s=w.x+w.y; vec3 g=vec3(0.);
  if(w.x>0.)g+=w.x*cubic(k0,atP(p,m0)); if(w.y>0.)g+=w.y*cubic(k1,atQ(p,m1)); if(s>0.)g/=s;
  float k=texelFetch(mask,box.xy+p,0).r>.5?0.:1.; G[i]=vec4(g,s>0.?1.:0.); B[i]=vec4((rgb(box.xy+p)-g)*k,k); })";
static const char *C_OUT = YUV CUBIC SOFT R"(
layout(std430,binding=2) readonly buffer GB{vec4 G[];}; layout(std430,binding=1) writeonly buffer OB{uint flag; uint v[];};
layout(binding=3) uniform sampler2D k0; layout(location=0) uniform int direct;
void main(){ )" PIX R"(
  vec3 c=direct==1?texelFetch(k0,box.xy+p,0).rgb*255.:G[i].rgb+soft(p); if(i==0)flag=direct==1||G[0].w>0.?1u:0u;
  c=floor(clamp(c,0.,255.)+.5); float y=K.x*c.r+(1.-K.x-K.y)*c.g+K.y*c.b;
  uvec3 q=uvec3(clamp(vec3(y/S.x+K.z,(c.b-y)/(2.*(1.-K.y))/S.y+128.,(c.r-y)/(2.*(1.-K.x))/S.y+128.),0.,255.)+.5); v[i]=q.x|q.y<<8|q.z<<16; })";

// a key: its box as colours + «still empty»; each other view laid in it where it's real
static const char *C_INIT = CUBIC R"(
layout(std430,binding=4) writeonly buffer OB{vec4 O[];}; layout(binding=3) uniform sampler2D k0; layout(binding=5) uniform sampler2D mask;
void main(){ )" PIX "O[i]=vec4(texelFetch(k0,box.xy+p,0).rgb*255.,texelFetch(mask,box.xy+p,0).r>.5?1.:0.); }";
static const char *C_LAY = GO CUBIC FB(0, P) PLACE(P) R"(
layout(std430,binding=2) writeonly buffer GB{vec4 G[];}; layout(std430,binding=3) writeonly buffer BB{vec4 B[];}; layout(std430,binding=4) readonly buffer OB{vec4 O[];};
layout(binding=3) uniform sampler2D k0; layout(binding=5) uniform sampler2D mask; layout(location=0) uniform mat3 m0; layout(location=3) uniform int mode;
void main(){ )" PIX R"( vec4 was=O[i];
  if(mode==2){ float k=1.-was.w; G[i]=vec4(0.,0.,0.,was.w); B[i]=vec4(was.rgb*k,k); return; }
  if(P.alike<.8){ G[i]=vec4(0.); B[i]=vec4(0.); return; }
  vec2 q=atP(p,m0); vec3 g=cubic(k0,q); ivec2 z=textureSize(mask,0), a=ivec2(floor(clamp(q,vec2(-9.),vec2(z)+9.)+.5));
  bool ok=all(greaterThanEqual(a,ivec2(0)))&&all(lessThan(a,z))&&(mode==1||texelFetch(mask,a,0).g>.5), put=ok&&was.w>.5; float k=ok&&!put?1.:0.;
  if(put)atomicAdd(P.put,1); G[i]=vec4(g,put?1.:0.); B[i]=vec4((was.rgb-g)*k,k); })";
static const char *C_APPLY = CUBIC SOFT FB(0, P) R"(
layout(std430,binding=1) buffer CB{int left[];}; layout(std430,binding=2) readonly buffer GB{vec4 G[];}; layout(std430,binding=4) buffer OB{vec4 O[];};
layout(location=0) uniform int slot; layout(location=1) uniform int mode;
void main(){ )" PIX R"( vec4 g=G[i]; bool w=O[i].w>.5;
  if(g.w>.5&&(mode==2||P.put>=60)){ O[i]=vec4(g.rgb+soft(p),0.); w=false; } if(w)atomicAdd(left[slot],1); })";
static const char *C_STORE = CUBIC R"(
layout(std430,binding=4) readonly buffer OB{vec4 O[];}; layout(rgba8,binding=0) writeonly uniform image2D k;
void main(){ )" PIX "imageStore(k,box.xy+p,vec4(floor(clamp(O[i].rgb,0.,255.)+.5)/255.,1.)); }";

// spread(): averages of ever bigger squares (a: from, z: to = offset, width, height), then down again, smoothed
static const char *C_DOWN = R"(
layout(std430,binding=0) readonly buffer AB{vec4 A[];}; layout(std430,binding=1) writeonly buffer ZB{vec4 Z[];}; layout(location=0) uniform ivec3 a; layout(location=1) uniform ivec3 z;
void main(){ ivec2 p=ivec2(gl_GlobalInvocationID.xy); if(any(greaterThanEqual(p,z.yz)))return; vec2 s=vec2(a.yz)/vec2(z.yz), f=vec2(p)*s, t=f+s; ivec2 i=ivec2(f), j=min(ivec2(ceil(t)),a.yz); vec4 v=vec4(0.); float n=0.;
  for(int y=i.y;y<j.y;y++)for(int x=i.x;x<j.x;x++){ float w=max(0.,min(t.x,float(x+1))-max(f.x,float(x)))*max(0.,min(t.y,float(y+1))-max(f.y,float(y))); v+=A[a.x+y*a.y+x]*w; n+=w; }
  Z[z.x+p.y*z.y+p.x]=v/n; })";
static const char *C_UP = R"(
layout(std430,binding=0) readonly buffer AB{vec4 A[];}; layout(std430,binding=1) buffer RB{vec4 R[];}; layout(location=0) uniform ivec3 a; layout(location=1) uniform ivec3 z;
void main(){ ivec2 p=ivec2(gl_GlobalInvocationID.xy); if(any(greaterThanEqual(p,z.yz)))return; int i=z.x+p.y*z.y+p.x; vec4 v=A[i];
  if(v.w>.02){ R[i]=vec4(v.rgb/v.w,0.); return; } if(a.y==0){ R[i]=vec4(0.,0.,0.,1.); return; }
  vec2 q=clamp((vec2(p)+.5)*vec2(a.yz)/vec2(z.yz)-.5,vec2(0.),vec2(a.yz-1)); ivec2 m=ivec2(q), n=min(m+1,a.yz-1); vec2 f=q-vec2(m);
  R[i]=vec4(mix(mix(R[a.x+m.y*a.y+m.x].rgb,R[a.x+m.y*a.y+n.x].rgb,f.x),mix(R[a.x+n.y*a.y+m.x].rgb,R[a.x+n.y*a.y+n.x].rgb,f.x),f.y),1.); })";
static const char *C_BLUR = R"(
layout(std430,binding=0) readonly buffer AB{vec4 A[];}; layout(std430,binding=1) writeonly buffer ZB{vec4 Z[];}; layout(location=1) uniform ivec3 z;
int b(int i, int n){ i=abs(i); return n==1?0:i>=n?2*n-2-i:i; }
void main(){ ivec2 p=ivec2(gl_GlobalInvocationID.xy); if(any(greaterThanEqual(p,z.yz)))return; int i=z.x+p.y*z.y+p.x; vec4 c=A[i];
  if(c.w>.5){ vec3 v=vec3(0.); for(int y=-1;y<2;y++)for(int x=-1;x<2;x++)v+=A[z.x+b(p.y+y,z.z)*z.y+b(p.x+x,z.y)].rgb; c.rgb=v/9.; } Z[i]=c; })";

struct GpuBg {
    typedef cv::Matx33d H33;
    struct Look { int W, H, rot, cx, cy; float kr, kb, y0, ys, cs; }; // the decoder's picture (lama.cpp's Job) and where the region is
    GpuCorners cor; Look L{}; int W = 0, H = 0, w = 0, h = 0, gw = 0, gh = 0, gl = 0; double f = 1; cv::Rect b;
    int ux = 0, uy = 0, uw = 0, uh = 0;                                // the part of the decoder's picture that goes up
    static const int AHEAD = 3, STRIDE = 320;                          // pictures on the way in the last pass; corners a picture
    GLuint fGrey = 0, fGreyK = 0, fKey = 0, fWarp = 0, trim = 0, ringP = 0, sum = 0, grid = 0, frameP = 0, outP = 0, init = 0, layP = 0, apply = 0, store = 0, down = 0, up = 0, blur = 0;
    GLuint fbo = 0, vao = 0, Y[3] = {}, U[3] = {}, keep = 0, mask = 0, fg = 0, wa[2] = {}, F[2] = {}, res[2] = {}, part = 0, ringB = 0, ptsB = 0, G = 0, B = 0, PL = 0, PR[2] = {}, cnt = 0, out[AHEAD] = {};
    GLsync fence[AHEAD] = {}; int planes = 0, ringN = 0; std::vector<cv::Vec3i> lv;
    std::vector<GLuint> key, keyG, keyO; std::vector<int> ptsN;

    static void need(bool ok) { if (!ok) throw std::runtime_error("gpu"); }
    static void check(const char *where) { GLenum e = glGetError(); if (e) { __android_log_print(ANDROID_LOG_WARN, "LeoErase", "GL %x at %s", e, where); need(false); } }
    static GLuint frag(const char *src) {
        GLuint p = glCreateProgram(); const char *s[2] = {VERT, src}; GLenum k[2] = {GL_VERTEX_SHADER, GL_FRAGMENT_SHADER};
        for (int i = 0; i < 2; i++) { GLuint sh = glCreateShader(k[i]); glShaderSource(sh, 1, &s[i], nullptr); glCompileShader(sh); glAttachShader(p, sh); glDeleteShader(sh); GLint ok = 0; glGetShaderiv(sh, GL_COMPILE_STATUS, &ok); if (!ok) { char t[500] = ""; glGetShaderInfoLog(sh, 500, nullptr, t); __android_log_print(ANDROID_LOG_WARN, "LeoErase", "shader: %s", t); } }
        glLinkProgram(p); GLint ok = 0; glGetProgramiv(p, GL_LINK_STATUS, &ok); need(ok); return p;
    }
    bool bad = false;
    GLuint comp(const char *s, bool whole = false) { GLuint p = GpuCorners::make(s, whole); if (!p) { bad = true; const char *m = strstr(s, "void main"); __android_log_print(ANDROID_LOG_WARN, "LeoErase", "not built: %.120s", m ? m : s); } return p; }
    static GLuint pic(GLenum fmt, int w, int h, int levels = 1) {
        GLuint t; glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); glTexStorage2D(GL_TEXTURE_2D, levels, fmt, w, h);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, levels > 1 ? GL_LINEAR_MIPMAP_NEAREST : GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, levels > 1 ? GL_LINEAR : GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE); return t;
    }
    static GLuint buffer(size_t n, const void *d = nullptr, GLenum use = GL_DYNAMIC_COPY) { GLuint x; glGenBuffers(1, &x); glBindBuffer(GL_SHADER_STORAGE_BUFFER, x); glBufferData(GL_SHADER_STORAGE_BUFFER, (GLsizeiptr) n, d, use); return x; }
    static void bind(int i, GLuint x) { glBindBufferBase(GL_SHADER_STORAGE_BUFFER, i, x); }
    static void use(int i, GLuint t) { glActiveTexture(GL_TEXTURE0 + i); glBindTexture(GL_TEXTURE_2D, t); }
    static void wall() { glMemoryBarrier(GL_SHADER_STORAGE_BARRIER_BIT); }
    static void mat(int at, const H33 &m) { float v[9]; const double s = std::fabs(m(2, 2)) > 1e-12 ? m(2, 2) : 1; for (int i = 0; i < 9; i++) v[i] = (float) (m.val[i] / s); glUniformMatrix3fv(at, 1, GL_TRUE, v); }
    void look() const { glUniform4i(20, L.cx, L.cy, L.rot, 0); glUniform4i(21, L.W, L.H, ux, uy); glUniform3f(22, L.kr, L.kb, L.y0); glUniform2f(23, L.ys, L.cs); }
    void boxed() const { glUniform4i(11, b.x, b.y, 0, gw); glUniform2i(12, b.width, b.height); glUniform1f(13, (float) f); }
    void overBox() const { glDispatchCompute((GLuint) (b.width + 7) / 8, (GLuint) (b.height + 7) / 8, 1); }
    void draw(GLuint to, int x, int y) const { glBindFramebuffer(GL_FRAMEBUFFER, fbo); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, to, 0); glViewport(0, 0, x, y); glDrawArrays(GL_TRIANGLES, 0, 3); }
    static void mips(GLuint t) { use(0, t); glGenerateMipmap(GL_TEXTURE_2D); }

    /** hole, seenOk: the region's size; keepS: the small copy's */
    void open(const Look &l, const cv::Mat &hole, const cv::Mat &seenOk, const cv::Mat &keepS, const std::vector<cv::Point2f> &ring, cv::Rect box, double scale) {
        L = l; W = hole.cols; H = hole.rows; w = keepS.cols; h = keepS.rows; b = box; f = scale;
        { const bool ok = cor.open(w, h); if (!ok) __android_log_print(ANDROID_LOG_WARN, "LeoErase", "no GPU corners"); need(ok); }
        const bool turn = l.rot == 90 || l.rot == 270; int x0, y0;
        switch (l.rot) { case 90: x0 = l.cy; y0 = l.H - l.cx - W; break; case 180: x0 = l.W - l.cx - W; y0 = l.H - l.cy - H; break; case 270: x0 = l.W - l.cy - H; y0 = l.cx; break; default: x0 = l.cx; y0 = l.cy; }
        const int x1 = std::min(l.W, (x0 + (turn ? H : W) + 1) & ~1), y1 = std::min(l.H, (y0 + (turn ? W : H) + 1) & ~1); ux = x0 & ~1; uy = y0 & ~1; uw = x1 - ux; uh = y1 - uy;
        need(x0 >= 0 && y0 >= 0 && uw > 0 && uh > 0);
        fGrey = frag(F_GREY); fGreyK = frag(F_GREYK); fKey = frag(F_KEY); fWarp = frag(F_WARP);
        trim = comp(C_TRIM, true); ringP = comp(C_RING, true); sum = comp(C_SUM, true); grid = comp(C_GRID, true);
        frameP = comp(C_FRAME); outP = comp(C_OUT); init = comp(C_INIT); layP = comp(C_LAY); apply = comp(C_APPLY); store = comp(C_STORE); down = comp(C_DOWN); up = comp(C_UP); blur = comp(C_BLUR);
        need(!bad);
        glGenFramebuffers(1, &fbo); glGenVertexArrays(1, &vao); glBindVertexArray(vao);
        for (int i = 0; i < 3; i++) { Y[i] = pic(GL_R8, uw, uh); U[i] = pic(GL_RG8, uw / 2, uh / 2); }
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1); glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
        cv::Mat ks = keepS.isContinuous() ? keepS : keepS.clone(), two(H, W, CV_8UC2);
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) two.at<cv::Vec2b>(y, x) = cv::Vec2b(hole.at<uchar>(y, x), seenOk.at<uchar>(y, x));
        glActiveTexture(GL_TEXTURE0);
        keep = pic(GL_R8, w, h); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, w, h, GL_RED, GL_UNSIGNED_BYTE, ks.data);
        mask = pic(GL_RG8, W, H); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, W, H, GL_RG, GL_UNSIGNED_BYTE, two.data);
        fg = pic(GL_R8, w, h, 4); for (GLuint &t : wa) t = pic(GL_R8, w, h, 4);
        gw = b.width / 16 + 2; gh = b.height / 16 + 2; ringN = (int) ring.size();
        for (int i = 0; i < 2; i++) { F[i] = buffer(16 + 320 * 16 + (size_t) gw * gh * 8); res[i] = buffer(STRIDE * 16); }
        part = buffer((size_t) (ringN / 64 + 1) * 32); ringB = buffer(std::max<size_t>(8, ring.size() * 8), ring.empty() ? nullptr : ring.data(), GL_STATIC_DRAW);
        const size_t a = (size_t) b.width * b.height; G = buffer(a * 16); B = buffer(a * 16);
        int o = 0, x = (b.width + 3) / 4, y = (b.height + 3) / 4; for (;;) { lv.emplace_back(o, x, y); o += x * y; if (std::min(x, y) <= 1) break; x = (x + 1) / 2; y = (y + 1) / 2; }
        PL = buffer((size_t) o * 16); for (GLuint &r : PR) r = buffer((size_t) o * 16);
        for (GLuint &r : out) r = buffer(4 + a * 4, nullptr, GL_DYNAMIC_READ);
        check("open");
    }
    /** the decoder's picture goes up (copied when this returns) */
    void upload(const uchar *y, const uchar *uv) {
        planes = (planes + 1) % 3; glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, L.W); use(0, Y[planes]); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, uw, uh, GL_RED, GL_UNSIGNED_BYTE, y + (size_t) uy * L.W + ux);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, L.W / 2); use(0, U[planes]); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, uw / 2, uh / 2, GL_RG, GL_UNSIGNED_BYTE, uv + (size_t) (uy / 2) * L.W + ux);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    }
    void grey(GLuint to) const { glUseProgram(fGrey); look(); glUniform2f(0, W / (float) w, H / (float) h); glUniform2i(1, W, H); use(0, Y[planes]); use(1, U[planes]); draw(to, w, h); mips(to); }
    /** small grey copy of key i as it is now */
    void greyOfKey(int i) const { glMemoryBarrier(GL_TEXTURE_FETCH_BARRIER_BIT); glUseProgram(fGreyK); glUniform2f(0, W / (float) w, H / (float) h); glUniform2i(1, W, H); use(0, key[i]); draw(keyG[i], w, h); mips(keyG[i]); }
    /** first pass: the uploaded picture is also key i */
    void keep0(int i) {
        while ((int) key.size() <= i) { key.push_back(pic(GL_RGBA8, W, H)); keyG.push_back(pic(GL_R8, w, h, 4)); }
        glUseProgram(fKey); look(); use(0, Y[planes]); use(1, U[planes]); draw(key[i], W, H); grey(keyG[i]);
    }
    /** every picture's corners (small copy), for the passes to come */
    void points(const std::vector<std::vector<cv::Point2f>> &p) {
        std::vector<cv::Point2f> all(std::max<size_t>(1, p.size()) * STRIDE); ptsN.clear();
        for (size_t t = 0; t < p.size(); t++) { const int n = std::min<int>(STRIDE, (int) p[t].size()); std::copy(p[t].begin(), p[t].begin() + n, all.begin() + (ptrdiff_t) t * STRIDE); ptsN.push_back(n); }
        ptsB = buffer(all.size() * 8, all.data(), GL_STATIC_DRAW);
        const size_t a = (size_t) b.width * b.height; for (size_t i = 0; i < key.size(); i++) keyO.push_back(buffer(a * 16)); cnt = buffer((key.size() + 1) * 4, nullptr, GL_DYNAMIC_READ); check("keys");
    }
    /** place() of realbg.cpp into F[k]: picture t (grey g) against a view's grey sg; m: t → the view */
    void place(int k, int t, GLuint g, GLuint sg, const H33 &m, bool whole) {
        glUseProgram(fWarp); mat(2, m); use(0, sg); draw(wa[k], w, h); mips(wa[k]);
        const int n = ptsN[t]; const float two = (float) (2 * 70 * f * 70 * f);
        glBindBufferRange(GL_SHADER_STORAGE_BUFFER, 0, ptsB, (GLintptr) t * STRIDE * 8, STRIDE * 8); bind(1, res[k]);
        use(2, keep); use(1, wa[k]); use(0, g);
        if (n) { glUseProgram(cor.flow); glDispatchCompute((GLuint) n, 1, 1); wall(); }
        bind(2, F[k]); glUseProgram(trim); glUniform1i(1, n); mat(2, m); glUniform1i(3, whole); glUniform1f(4, (float) (3 * f)); glDispatchCompute(1, 1, 1); wall();
        const int groups = (ringN + 63) / 64;
        bind(0, ringB); bind(1, part); glUseProgram(ringP); glUniform1i(1, ringN); mat(2, m); glUniform1i(3, whole); glUniform1f(10, two); if (groups) glDispatchCompute((GLuint) groups, 1, 1);
        glUseProgram(grid); glUniform1i(1, gw * gh); glUniform1f(10, two); glUniform4i(11, b.x, b.y, 0, gw); glUniform1f(13, (float) f); glDispatchCompute((GLuint) (gw * gh + 63) / 64, 1, 1); wall();
        glUseProgram(sum); glUniform1i(1, groups); glDispatchCompute(1, 1, 1); wall();
    }
    /** spread() of realbg.cpp: B → PR[0] */
    void spread() {
        glUseProgram(down); bind(1, PL);
        for (size_t i = 0; i < lv.size(); i++) { const cv::Vec3i a = i ? lv[i - 1] : cv::Vec3i(0, b.width, b.height), z = lv[i]; bind(0, i ? PL : B); glUniform3i(0, a[0], a[1], a[2]); glUniform3i(1, z[0], z[1], z[2]); glDispatchCompute((GLuint) (z[1] + 7) / 8, (GLuint) (z[2] + 7) / 8, 1); wall(); }
        for (int i = (int) lv.size() - 1; i >= 0; i--) {
            const cv::Vec3i z = lv[i], a = i + 1 < (int) lv.size() ? lv[i + 1] : cv::Vec3i(0, 0, 0); const GLuint x = (GLuint) (z[1] + 7) / 8, y = (GLuint) (z[2] + 7) / 8;
            glUseProgram(up); bind(0, PL); bind(1, PR[0]); glUniform3i(0, a[0], a[1], a[2]); glUniform3i(1, z[0], z[1], z[2]); glDispatchCompute(x, y, 1); wall();
            glUseProgram(blur); glUniform3i(1, z[0], z[1], z[2]); for (int n = 0; n < 6; n++) { bind(0, PR[n & 1]); bind(1, PR[~n & 1]); glDispatchCompute(x, y, 1); wall(); }
        }
    }
    // ---- keys ----
    void keyOpen(int i) { glUseProgram(init); boxed(); bind(4, keyO[i]); use(3, key[i]); use(5, mask); overBox(); wall(); }
    void zeroLeft() { std::vector<int> z(std::max<size_t>(1, key.size()), 0); glBindBuffer(GL_SHADER_STORAGE_BUFFER, cnt); glBufferSubData(GL_SHADER_STORAGE_BUFFER, 0, (GLsizeiptr) z.size() * 4, z.data()); }
    /** mode 0: view s, real pixels only; 1: all of it; 2: no view, the few loose pixels from what's round them. last: this one's count of empty pixels is wanted */
    void lay(int i, int t, int s, const H33 &m, int mode, GLuint g, bool last) {
        if (mode != 2) place(0, t, g, keyG[s], m, mode == 1);
        glMemoryBarrier(GL_TEXTURE_FETCH_BARRIER_BIT);
        glUseProgram(layP); boxed(); mat(0, m); glUniform1i(3, mode); bind(0, F[0]); bind(2, G); bind(3, B); bind(4, keyO[i]); use(3, key[s]); use(5, mask); overBox(); wall();
        spread();
        glUseProgram(apply); boxed(); glUniform2i(14, lv[0][1], lv[0][2]); glUniform1i(0, last ? i : (int) key.size()); glUniform1i(1, mode); bind(0, F[0]); bind(1, cnt); bind(2, G); bind(3, PR[0]); bind(4, keyO[i]); overBox(); wall();
        glFlush();
    }
    template <class T> void fetch(GLuint from, size_t n, T *to) {
        glMemoryBarrier(GL_BUFFER_UPDATE_BARRIER_BIT); GLsync s = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0); wait(s);
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, from); void *p = glMapBufferRange(GL_SHADER_STORAGE_BUFFER, 0, (GLsizeiptr) (n * sizeof(T)), GL_MAP_READ_BIT); need(p); memcpy((void *) to, p, n * sizeof(T)); glUnmapBuffer(GL_SHADER_STORAGE_BUFFER);
    }
    static void wait(GLsync &s) { GLenum r = glClientWaitSync(s, GL_SYNC_FLUSH_COMMANDS_BIT, 5000000000ull); glDeleteSync(s); s = nullptr; need(r == GL_ALREADY_SIGNALED || r == GL_CONDITION_SATISFIED); }
    std::vector<int> left() { std::vector<int> v(key.size()); if (!v.empty()) fetch(cnt, v.size(), v.data()); check("left"); return v; }
    void keyStore(int i) { glUseProgram(store); boxed(); bind(4, keyO[i]); glBindImageTexture(0, key[i], 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RGBA8); overBox(); glMemoryBarrier(GL_TEXTURE_FETCH_BARRIER_BIT | GL_FRAMEBUFFER_BARRIER_BIT); }
    cv::Mat empty(int i) { std::vector<cv::Vec4f> v((size_t) b.width * b.height); fetch(keyO[i], v.size(), v.data()); cv::Mat m(b.height, b.width, CV_8U); for (size_t k = 0; k < v.size(); k++) m.data[k] = v[k][3] > .5f ? 255 : 0; return m; }
    void keyOut(int i, cv::Mat rgb) {
        cv::Mat a(H, W, CV_8UC4); glBindFramebuffer(GL_FRAMEBUFFER, fbo); glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, key[i], 0);
        glPixelStorei(GL_PACK_ALIGNMENT, 1); glReadPixels(0, 0, W, H, GL_RGBA, GL_UNSIGNED_BYTE, a.data); const int c[] = {0, 0, 1, 1, 2, 2}; cv::mixChannels(&a, 1, &rgb, 1, c, 3); check("key out");
    }
    void keyIn(int i, const cv::Mat &rgb) { cv::Mat a(H, W, CV_8UC4, cv::Scalar::all(255)); const int c[] = {0, 0, 1, 1, 2, 2}; cv::mixChannels(&rgb, 1, &a, 1, c, 3); glPixelStorei(GL_UNPACK_ALIGNMENT, 1); use(0, key[i]); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, W, H, GL_RGBA, GL_UNSIGNED_BYTE, a.data); check("key in"); }

    // ---- last pass ----
    /** starts on the uploaded picture t, between keys a and z (share: how much of each); a == z with share 1: direct = it IS key a */
    void frame(int t, int a, int z, const H33 &ma, const H33 &mz, float sa, float sz, bool direct) {
        const int k = t % AHEAD;
        if (!direct) {
            grey(fg); place(0, t, fg, keyG[a], ma, true); place(1, t, fg, keyG[z], mz, true);
            glUseProgram(frameP); look(); boxed(); mat(0, ma); mat(3, mz); glUniform2f(6, sa, sz);
            bind(0, F[0]); bind(1, F[1]); bind(2, G); bind(3, B); use(0, Y[planes]); use(1, U[planes]); use(3, key[a]); use(4, key[z]); use(5, mask); overBox(); wall();
            spread();
        }
        glUseProgram(outP); look(); boxed(); glUniform2i(14, lv[0][1], lv[0][2]); glUniform1i(0, direct); bind(1, out[k]); bind(2, G); bind(3, PR[0]); use(3, key[a]); overBox();
        glMemoryBarrier(GL_BUFFER_UPDATE_BARRIER_BIT | GL_SHADER_STORAGE_BARRIER_BIT);
        if (fence[k]) glDeleteSync(fence[k]); fence[k] = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0); glFlush(); check("frame");
    }
    /** → picture t's box as y | u << 8 | v << 16; false: the keys don't fit it */
    bool read(int t, unsigned *to) {
        const int k = t % AHEAD; need(fence[k]); wait(fence[k]); const size_t n = (size_t) b.width * b.height;
        glBindBuffer(GL_SHADER_STORAGE_BUFFER, out[k]); auto *p = (const unsigned *) glMapBufferRange(GL_SHADER_STORAGE_BUFFER, 0, (GLsizeiptr) (4 + n * 4), GL_MAP_READ_BIT); need(p);
        const bool ok = p[0] == 1; memcpy(to, p + 1, n * 4); glUnmapBuffer(GL_SHADER_STORAGE_BUFFER); check("read"); return ok;
    }
    void close() { cor.close(); } // (the context takes everything with it)
};
}
