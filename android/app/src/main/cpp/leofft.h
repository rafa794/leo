// The two Fourier layers of LaMa (scripts/lama/mk.py) for ncnn, on the GPU (Vulkan) and the processor:
// LeoRFFT = torch.fft.rfftn over the picture, norm "ortho": C real channels, w x h -> 2C channels (real, imaginary, real...),
// w/2+1 x h. LeoIRFFT = the way back (w even). Plain sums with a table of sines: the sizes are small (32-64) and the same
// number of reads as one of the 1x1 convolutions next to them.
#pragma once
#include "leoatt.h"
#include <vector>

namespace leo {

// one pass along a line of n pictures points -> m. dir 0: real -> complex along x; 1 / -1: complex along y, there / back;
// 2: complex -> real along x
static const char FFT_COMP[] = R"(#version 450
layout (binding = 0) readonly buffer a_ { sfpvec4 a[]; };
layout (binding = 1) writeonly buffer o_ { sfpvec4 o[]; };
layout (binding = 2) readonly buffer t_ { vec2 t[]; };
layout (push_constant) uniform parameter { int dir; int n; int m; int lines; int cs; int ocs; int w; int ow; float k; } p;
void main() {
    int u = int(gl_GlobalInvocationID.x), l = int(gl_GlobalInvocationID.y), z = int(gl_GlobalInvocationID.z);
    if (u >= p.m || l >= p.lines) return;
    if (p.dir == 0) {
        int i = z * p.cs + l * p.w;
        vec4 x = vec4(buffer_ld4(a, i)), re = x, im = vec4(0.);
        // x and n - x share their cosine, and their sine with the sign changed
        for (int j = 1, q = u; j < p.n / 2; j++, q = q + u >= p.n ? q + u - p.n : q + u) {
            vec4 c = vec4(buffer_ld4(a, i + j)), d = vec4(buffer_ld4(a, i + p.n - j));
            re += (c + d) * t[q].x; im -= (c - d) * t[q].y;
        }
        x = vec4(buffer_ld4(a, i + p.n / 2)); re += (u & 1) == 0 ? x : -x;
        re *= p.k; im *= p.k;
        int s = l * p.ow + u;
        buffer_st4(o, 2 * z * p.ocs + s, afpvec4(re.x, im.x, re.y, im.y)); buffer_st4(o, (2 * z + 1) * p.ocs + s, afpvec4(re.z, im.z, re.w, im.w));
    } else if (p.dir == 2) {
        int i = 2 * z * p.cs + l * p.w, h = p.m / 2;
        vec4 r = vec4(0.);
        for (int j = 1, q = u; j < h; j++, q = q + u >= p.m ? q + u - p.m : q + u) {
            vec4 c = vec4(buffer_ld4(a, i + j)), d = vec4(buffer_ld4(a, i + p.cs + j));
            r += vec4(c.xz, d.xz) * t[q].x - vec4(c.yw, d.yw) * t[q].y;
        }
        vec4 f = vec4(vec4(buffer_ld4(a, i)).xz, vec4(buffer_ld4(a, i + p.cs)).xz), e = vec4(vec4(buffer_ld4(a, i + h)).xz, vec4(buffer_ld4(a, i + p.cs + h)).xz);
        buffer_st4(o, z * p.ocs + l * p.ow + u, afpvec4((2. * r + f + ((u & 1) == 0 ? e : -e)) * p.k));
    } else {
        int i = z * p.cs + l;
        vec4 r = vec4(0.);
        for (int j = 0, q = 0; j < p.n; j++, q = q + u >= p.n ? q + u - p.n : q + u) {
            vec4 c = vec4(buffer_ld4(a, i + j * p.w)); float s = p.dir > 0 ? t[q].y : -t[q].y;
            r += c * t[q].x + vec4(c.y, -c.x, c.w, -c.z) * s;
        }
        buffer_st4(o, z * p.ocs + u * p.ow + l, afpvec4(r * p.k));
    }
})";

class Fft : public ncnn::Layer {
public:
    explicit Fft(bool b) : back(b) { one_blob_only = true; support_vulkan = true; support_vulkan_packing = true; }
    int create_pipeline(const ncnn::Option &opt) override { if (!opt.use_vulkan_compute || !vkdev) return 0; p = pipe(vkdev, FFT_COMP, opt, 8, 8, 1); return p ? 0 : -1; }
    int destroy_pipeline(const ncnn::Option &) override { delete p; p = nullptr; return 0; }

    int forward(const ncnn::VkMat &a, ncnn::VkMat &o, ncnn::VkCompute &cmd, const ncnn::Option &opt) const override {
        if (a.elempack != 4 || (back && a.c % 2)) return -1;
        int W = back ? (a.w - 1) * 2 : a.w, H = a.h, F = W / 2 + 1, C = back ? a.c / 2 : a.c;
        if (W % 2) return -1;
        ncnn::VkMat tw, th, mid;
        if (table(W, tw, cmd, opt) || table(H, th, cmd, opt)) return -100;
        mid.create(F, H, 2 * C, a.elemsize, 4, opt.workspace_vkallocator); o.create(back ? W : F, H, back ? C : 2 * C, a.elemsize, 4, opt.blob_vkallocator);
        if (mid.empty() || o.empty()) return -100;
        auto run = [&](int dir, int n, int m, int lines, const ncnn::VkMat &x, const ncnn::VkMat &y, const ncnn::VkMat &t, int N, int c) {
            std::vector<ncnn::vk_constant_type> k(9);
            k[0].i = dir; k[1].i = n; k[2].i = m; k[3].i = lines; k[4].i = (int) x.cstep; k[5].i = (int) y.cstep; k[6].i = x.w; k[7].i = y.w; k[8].f = 1.f / sqrtf((float) N);
            ncnn::VkMat d; d.w = m; d.h = lines; d.c = c; cmd.record_pipeline(p, std::vector<ncnn::VkMat>{x, y, t}, k, d);
        };
        if (!back) { run(0, W, F, H, a, mid, tw, W, C); run(1, H, H, F, mid, o, th, H, 2 * C); }
        else { run(-1, H, H, F, a, mid, th, H, 2 * C); run(2, F, W, H, mid, o, tw, W, C); }
        return 0;
    }

    int forward(const ncnn::Mat &a, ncnn::Mat &o, const ncnn::Option &opt) const override {
        int W = back ? (a.w - 1) * 2 : a.w, H = a.h, F = W / 2 + 1, C = back ? a.c / 2 : a.c;
        if (W % 2 || (back && a.c % 2)) return -1;
        o.create(back ? W : F, H, back ? C : 2 * C, (size_t) 4u, opt.blob_allocator); if (o.empty()) return -100;
        std::vector<float> tw = sines(W), th = sines(H); const float k = 1.f / sqrtf((float) W * H);
        auto axpy = [](float *y, const float *x, float s, int n) { for (int i = 0; i < n; i++) y[i] += x[i] * s; };
        #pragma omp parallel for num_threads(opt.num_threads)
        for (int c = 0; c < C; c++) {
            // (lines along x are summed H at a time, on a turned copy)
            std::vector<float> tr(W * H), re(F * H), im(F * H), r2(F * H), i2(F * H);
            auto columns = [&](float s) { // r2, i2 (H rows of F) -> along y; s = 1 there, -1 back
                for (int v = 0; v < H; v++) for (int y = 0; y < H; y++) {
                    int q = v * y % H; float cs = th[2 * q], sn = th[2 * q + 1] * s; float *R = (back ? r2.data() : o.channel(2 * c).row(0)) + v * F, *I = (back ? i2.data() : o.channel(2 * c + 1).row(0)) + v * F;
                    const float *x = (back ? a.channel(2 * c).row(0) : re.data()) + y * F, *z = (back ? a.channel(2 * c + 1).row(0) : im.data()) + y * F;
                    axpy(R, x, cs * k, F); axpy(R, z, sn * k, F); axpy(I, z, cs * k, F); axpy(I, x, -sn * k, F);
                }
            };
            if (!back) {
                const float *x = a.channel(c);
                for (int y = 0; y < H; y++) for (int i = 0; i < W; i++) tr[i * H + y] = x[y * W + i];
                for (int u = 0; u < F; u++) for (int i = 0; i < W; i++) { int q = u * i % W; axpy(&r2[u * H], &tr[i * H], tw[2 * q], H); axpy(&i2[u * H], &tr[i * H], -tw[2 * q + 1], H); }
                for (int y = 0; y < H; y++) for (int u = 0; u < F; u++) { re[y * F + u] = r2[u * H + y]; im[y * F + u] = i2[u * H + y]; }
                o.channel(2 * c).fill(0.f); o.channel(2 * c + 1).fill(0.f); columns(1);
            } else {
                columns(-1); float *d = o.channel(c);
                for (int y = 0; y < H; y++) for (int u = 0; u < F; u++) { re[u * H + y] = r2[y * F + u]; im[u * H + y] = i2[y * F + u]; }
                for (int i = 0; i < W; i++) for (int u = 0; u < F; u++) { int q = u * i % W; float e = u == 0 || u == F - 1 ? 1.f : 2.f; axpy(&tr[i * H], &re[u * H], e * tw[2 * q], H); axpy(&tr[i * H], &im[u * H], -e * tw[2 * q + 1], H); }
                for (int y = 0; y < H; y++) for (int i = 0; i < W; i++) d[y * W + i] = tr[i * H + y];
            }
        }
        return 0;
    }

private:
    static std::vector<float> sines(int n) { std::vector<float> t(2 * n); for (int i = 0; i < n; i++) { t[2 * i] = (float) cos(2 * M_PI * i / n); t[2 * i + 1] = (float) sin(2 * M_PI * i / n); } return t; }
    int table(int n, ncnn::VkMat &g, ncnn::VkCompute &cmd, const ncnn::Option &opt) const {
        std::vector<float> t = sines(n); ncnn::Mat m(2 * n); memcpy(m.data, t.data(), 8 * n);
        ncnn::Option o = opt; o.use_fp16_packed = o.use_fp16_storage = o.use_fp16_arithmetic = false; o.blob_vkallocator = opt.workspace_vkallocator;
        cmd.record_clone(m, g, o); return g.empty() ? -100 : 0;
    }
    bool back; ncnn::Pipeline *p = nullptr;
};
static ncnn::Layer *rfft(void *) { return new Fft(false); }
static ncnn::Layer *irfft(void *) { return new Fft(true); }
static void addFft(ncnn::Net &n) { n.register_custom_layer("LeoRFFT", rfft); n.register_custom_layer("LeoIRFFT", irfft); }
}
