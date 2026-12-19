// Two ncnn Vulkan layers for transformers whose tokens live as images (w x h x dim, 4 channels a pixel): on the S22's
// Xclipse ncnn's own way (InnerProduct, MatMul on the processor, Permute between layers) is 3-10x slower than
// 1x1 convolutions + these shaders. LeoAtt = softmax(q . k * scale) . v, with heads and optional windows; LeoLN = LayerNorm
// over the channels, with zeros added at the right and bottom (ncnn's Vulkan Padding leaves old memory there). GPU only: the graph for the processor uses ncnn's own layers with the same weights file.
#pragma once
#include <layer.h>
#include <command.h>
#include <gpu.h>
#include <pipeline.h>
#include <net.h>
#include <cmath>
#include <cstring>

namespace leo {

static const char LN_COMP[] = R"(#version 450
layout (binding = 0) readonly buffer a_ { sfpvec4 a[]; };
layout (binding = 1) writeonly buffer o_ { sfpvec4 o[]; };
layout (binding = 2) readonly buffer g_ { sfpvec4 g[]; };
layout (binding = 3) readonly buffer b_ { sfpvec4 b[]; };
layout (push_constant) uniform parameter { int w; int h; int c; int cs; int ocs; float eps; int pad; } p;
void main() {
    int x = int(gl_GlobalInvocationID.x), y = int(gl_GlobalInvocationID.y), ow = p.w + p.pad;
    if (x >= ow || y >= p.h + p.pad) return;
    if (x >= p.w || y >= p.h) { for (int z = 0; z < p.c; z++) buffer_st4(o, z * p.ocs + y * ow + x, afpvec4(afp(0.))); return; }
    int i = y * p.w + x;
    float m = 0., v = 0.;
    for (int z = 0; z < p.c; z++) m += dot(vec4(buffer_ld4(a, z * p.cs + i)), vec4(1.));
    m /= float(p.c * 4);
    for (int z = 0; z < p.c; z++) { vec4 d = vec4(buffer_ld4(a, z * p.cs + i)) - m; v += dot(d, d); }
    float s = inversesqrt(v / float(p.c * 4) + p.eps);
    for (int z = 0; z < p.c; z++) buffer_st4(o, z * p.ocs + y * ow + x, afpvec4((vec4(buffer_ld4(a, z * p.cs + i)) - m) * s * vec4(buffer_ld4(g, z)) + vec4(buffer_ld4(b, z))));
})";

#define LEO_ATT_HEAD R"(#version 450
layout (push_constant) uniform parameter { int n; int m; int dh; int nb; int win; int gw; int qs; int ks; int ss; int sw; float scale; } p;
// place of token t of window b in the picture
int at(int b, int t) { if (p.win == 0) return t; int nw = p.gw / p.win; return ((b / nw) * p.win + t / p.win) * p.gw + (b % nw) * p.win + t % p.win; }
)"

static const char SCORE[] = LEO_ATT_HEAD R"(
layout (binding = 0) readonly buffer q_ { sfpvec4 q[]; };
layout (binding = 1) readonly buffer k_ { sfpvec4 k[]; };
layout (binding = 2) writeonly buffer s_ { sfpvec4 s[]; };
void main() {
    int j = int(gl_GlobalInvocationID.x) * 4, i = int(gl_GlobalInvocationID.y) * 4, z = int(gl_GlobalInvocationID.z);
    if (j >= p.m || i >= p.n) return;
    int b = z % p.nb, hd = z / p.nb;
    ivec4 qi = ivec4(at(b, i), at(b, i + 1), at(b, i + 2), at(b, i + 3)) + hd * p.dh * p.qs;
    ivec4 ki = ivec4(at(b, j), at(b, j + 1), at(b, j + 2), at(b, j + 3)) + hd * p.dh * p.ks;
    afpmat4 r = afpmat4(afp(0.));
    for (int c = 0; c < p.dh; c++) {
        afpmat4 a = transpose(afpmat4(buffer_ld4(q, qi.x), buffer_ld4(q, qi.y), buffer_ld4(q, qi.z), buffer_ld4(q, qi.w))) * afp(p.scale);
        r += a * afpmat4(buffer_ld4(k, ki.x), buffer_ld4(k, ki.y), buffer_ld4(k, ki.z), buffer_ld4(k, ki.w));
        qi += p.qs; ki += p.ks;
    }
    int o = z * p.ss + (i / 4) * p.sw + j;
    buffer_st4(s, o, r[0]); buffer_st4(s, o + 1, r[1]); buffer_st4(s, o + 2, r[2]); buffer_st4(s, o + 3, r[3]);
})";

static const char SOFT[] = LEO_ATT_HEAD R"(
layout (binding = 0) buffer s_ { sfpvec4 s[]; };
void main() {
    int i = int(gl_GlobalInvocationID.y), o = int(gl_GlobalInvocationID.z) * p.ss + i * p.sw;
    if (i * 4 >= p.n || gl_GlobalInvocationID.x > 0) return;
    vec4 m = vec4(-1e30), t = vec4(0.);
    for (int j = 0; j < p.m; j++) m = max(m, vec4(buffer_ld4(s, o + j)));
    for (int j = 0; j < p.m; j++) t += exp(vec4(buffer_ld4(s, o + j)) - m);
    t = 1. / t;
    for (int j = 0; j < p.m; j++) buffer_st4(s, o + j, afpvec4(exp(vec4(buffer_ld4(s, o + j)) - m) * t));
})";

static const char MIX[] = LEO_ATT_HEAD R"(
layout (binding = 0) readonly buffer s_ { sfpvec4 s[]; };
layout (binding = 1) readonly buffer v_ { sfpvec4 v[]; };
layout (binding = 2) writeonly buffer o_ { sfpvec4 o[]; };
void main() {
    int i = int(gl_GlobalInvocationID.x) * 4, c = int(gl_GlobalInvocationID.y), z = int(gl_GlobalInvocationID.z);
    if (i >= p.n || c >= p.dh) return;
    int b = z % p.nb, l = (z / p.nb) * p.dh + c, so = z * p.ss + (i / 4) * p.sw, vo = l * p.ks;
    mat4 r = mat4(0.);
    for (int j = 0; j < p.m; j += 4) {
        afpmat4 a = afpmat4(buffer_ld4(v, vo + at(b, j)), buffer_ld4(v, vo + at(b, j + 1)), buffer_ld4(v, vo + at(b, j + 2)), buffer_ld4(v, vo + at(b, j + 3)));
        r += mat4(a * transpose(afpmat4(buffer_ld4(s, so + j), buffer_ld4(s, so + j + 1), buffer_ld4(s, so + j + 2), buffer_ld4(s, so + j + 3))));
    }
    for (int t = 0; t < 4; t++) buffer_st4(o, l * p.qs + at(b, i + t), afpvec4(r[t]));
})";

static ncnn::Pipeline *pipe(const ncnn::VulkanDevice *d, const char *src, const ncnn::Option &opt, int x, int y, int z) {
    std::vector<uint32_t> spv;
    if (ncnn::compile_spirv_module(src, (int) strlen(src), opt, spv)) return nullptr;
    ncnn::Pipeline *p = new ncnn::Pipeline(d);
    p->set_local_size_xyz(x, y, z);
    if (p->create(spv.data(), spv.size() * 4, std::vector<ncnn::vk_specialization_type>())) { delete p; return nullptr; }
    return p;
}

class Norm : public ncnn::Layer {
public:
    Norm() { one_blob_only = true; support_vulkan = true; support_packing = true; support_vulkan_packing = true; support_fp16_storage = true; }
    int load_param(const ncnn::ParamDict &pd) override { dim = pd.get(0, 0); eps = pd.get(1, 1e-5f); pad = pd.get(2, 0); return 0; }
    int load_model(const ncnn::ModelBin &mb) override { gamma = mb.load(dim, 1); beta = mb.load(dim, 1); return gamma.empty() || beta.empty() ? -100 : 0; }
    int create_pipeline(const ncnn::Option &opt) override { p = pipe(vkdev, LN_COMP, opt, 8, 8, 1); return p ? 0 : -1; }
    int destroy_pipeline(const ncnn::Option &) override { delete p; p = nullptr; return 0; }
    int upload_model(ncnn::VkTransfer &cmd, const ncnn::Option &opt) override {
        ncnn::Mat a, b; ncnn::convert_packing(gamma, a, 4, opt); ncnn::convert_packing(beta, b, 4, opt);
        cmd.record_upload(a, gammaV, opt); cmd.record_upload(b, betaV, opt); gamma.release(); beta.release(); return 0;
    }
    int forward(const ncnn::VkMat &a, ncnn::VkMat &o, ncnn::VkCompute &cmd, const ncnn::Option &opt) const override {
        if (a.elempack != 4) return -1;
        o.create(a.w + pad, a.h + pad, a.c, a.elemsize, 4, opt.blob_vkallocator); if (o.empty()) return -100;
        std::vector<ncnn::VkMat> b = {a, o, gammaV, betaV}; std::vector<ncnn::vk_constant_type> k(7); k[6].i = pad;
        k[0].i = a.w; k[1].i = a.h; k[2].i = a.c; k[3].i = (int) a.cstep; k[4].i = (int) o.cstep; k[5].f = eps;
        ncnn::VkMat d; d.w = o.w; d.h = o.h; d.c = 1; cmd.record_pipeline(p, b, k, d); return 0;
    }
    int dim = 0, pad = 0; float eps = 0; ncnn::Mat gamma, beta; ncnn::VkMat gammaV, betaV; ncnn::Pipeline *p = nullptr;
};

class Att : public ncnn::Layer {
public:
    Att() { support_vulkan = true; support_packing = true; support_vulkan_packing = true; support_fp16_storage = true; }
    int load_param(const ncnn::ParamDict &pd) override { heads = pd.get(0, 1); win = pd.get(1, 0); return 0; }
    int create_pipeline(const ncnn::Option &opt) override {
        a = pipe(vkdev, SCORE, opt, 8, 8, 1); b = pipe(vkdev, SOFT, opt, 1, 64, 1); c = pipe(vkdev, MIX, opt, 8, 8, 1); return a && b && c ? 0 : -1;
    }
    int destroy_pipeline(const ncnn::Option &) override { delete a; delete b; delete c; a = b = c = nullptr; return 0; }
    int forward(const std::vector<ncnn::VkMat> &in, std::vector<ncnn::VkMat> &out, ncnn::VkCompute &cmd, const ncnn::Option &opt) const override {
        const ncnn::VkMat &q = in[0], &k = in[1], &v = in[2];
        if (q.elempack != 4 || k.elempack != 4 || v.elempack != 4) return -1;
        int nb = win ? (q.w / win) * (q.h / win) : 1, n = q.w * q.h / nb, m = k.w * k.h / nb, dh = q.c / heads;
        if (n % 4 || m % 4 || k.cstep != v.cstep) return -1;
        ncnn::VkMat s; s.create(m, n / 4, heads * nb, q.elemsize, 4, opt.workspace_vkallocator); if (s.empty()) return -100;
        out[0].create(q.w, q.h, q.c, q.elemsize, 4, opt.blob_vkallocator); if (out[0].empty()) return -100;
        std::vector<ncnn::vk_constant_type> t(11);
        t[0].i = n; t[1].i = m; t[2].i = dh; t[3].i = nb; t[4].i = win; t[5].i = q.w; t[6].i = (int) q.cstep; t[7].i = (int) k.cstep; t[8].i = (int) s.cstep; t[9].i = m; t[10].f = 1.f / sqrtf(dh * 4.f);
        ncnn::VkMat d; d.w = m / 4; d.h = n / 4; d.c = heads * nb; cmd.record_pipeline(a, {q, k, s}, t, d);
        d.w = 1; cmd.record_pipeline(b, {s}, t, d);
        d.w = n / 4; d.h = dh; t[6].i = (int) out[0].cstep; cmd.record_pipeline(c, {s, v, out[0]}, t, d); return 0;
    }
    int heads = 1, win = 0; ncnn::Pipeline *a = nullptr, *b = nullptr, *c = nullptr;
};
static DEFINE_LAYER_CREATOR(Norm)
static DEFINE_LAYER_CREATOR(Att)
static void add(ncnn::Net &n) { n.register_custom_layer("LeoLN", Norm_layer_creator); n.register_custom_layer("LeoAtt", Att_layer_creator); }
}
