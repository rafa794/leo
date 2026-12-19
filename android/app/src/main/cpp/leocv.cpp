// The camera motion of the Estabilizador and the box tracker of Seguimiento / «Seguir cámara» on Android: the same
// pipelines as src/ai/stabilize.worker.ts and src/ai/tracking.ts (OpenCV.js), with opencv-mobile. Called from
// CvTrack.java, which decodes. Keep the sums of both sides alike.
#include <jni.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>
#include <opencv2/core/core.hpp>
#include <opencv2/imgproc/imgproc.hpp>
#include <opencv2/video/tracking.hpp>
#include "cvgpu.h"

// opencv-mobile v38 was built with a newer NDK, whose C++ library has this hash of its own; NDK 29's doesn't (link error).
// Any hash will do: it is only used inside OpenCV. Remove it when the NDK goes up and the linker finds it twice.
namespace std { inline namespace __ndk1 {
__attribute__((visibility("hidden"))) size_t __hash_memory(const void *p, size_t n) noexcept {
    size_t h = 14695981039346656037ull; // FNV-1a
    for (size_t i = 0; i < n; i++) h = (h ^ ((const unsigned char *) p)[i]) * (size_t) 1099511628211ull;
    return h;
}
} }

using cv::Mat;
using cv::Point2f;

// One thread inside OpenCV, several pictures at once outside: its own threads made things worse on the S22 (corners of a
// 640×1138 picture: 1 thread 16 ms, 4 threads 29 ms, 8 threads 57 ms).
static void oneThread() { cv::setNumThreads(1); }

static float median(std::vector<float> a) {
    if (a.empty()) return NAN;
    std::sort(a.begin(), a.end());
    size_t m = a.size() / 2;
    return a.size() % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/* ---------- pictures ---------- */

/** A plane of 8 or 16 bit samples (P010: the top byte counts), `step` bytes from sample to sample. */
static Mat plane(const unsigned char *p, int w, int h, int stride, int step, bool wide) {
    if (!wide && step == 1) return Mat(h, w, CV_8UC1, (void *) p, stride);
    Mat m(h, w, CV_8UC1);
    const int o = wide ? 1 : 0;
    for (int y = 0; y < h; y++) {
        const unsigned char *s = p + (size_t) y * stride + o;
        unsigned char *d = m.ptr(y);
        for (int x = 0; x < w; x++) d[x] = s[x * step];
    }
    return m;
}

/** src (a plane as stored) drawn on W×H through m: shown picture (0…1, 0…1) → output pixels. Outside the crop: `fill`. */
static Mat draw(const Mat &src, int rot, const float *m, const float *crop, int W, int H, int fill) {
    const bool turn = rot == 90 || rot == 270;
    const int dw = turn ? src.rows : src.cols, dh = turn ? src.cols : src.rows;
    // shrunk by a whole number first, every pixel counted (a warp alone would skip pixels); the rest is done below
    const double k = std::max(std::hypot(m[0], m[1]) / dw, std::hypot(m[2], m[3]) / dh);
    const int whole = k > 0 ? std::min(16, (int) (1 / k + 0.05)) : 1;
    Mat s = src;
    if (whole > 1) cv::resize(src(cv::Rect(0, 0, src.cols / whole * whole, src.rows / whole * whole)), s, cv::Size(src.cols / whole, src.rows / whole), 0, 0, cv::INTER_AREA);
    if (rot) { Mat r; cv::rotate(s, r, rot == 90 ? cv::ROTATE_90_CLOCKWISE : rot == 180 ? cv::ROTATE_180 : cv::ROTATE_90_COUNTERCLOCKWISE); s = r; }
    if (crop[0] > 0 || crop[1] > 0 || crop[2] > 0 || crop[3] > 0) {
        Mat c(s.size(), CV_8UC1, cv::Scalar(fill));
        int x0 = std::lround(crop[0] * s.cols), y0 = std::lround(crop[1] * s.rows), x1 = std::lround((1 - crop[2]) * s.cols), y1 = std::lround((1 - crop[3]) * s.rows);
        cv::Rect r(x0, y0, std::max(1, x1 - x0), std::max(1, y1 - y0));
        r &= cv::Rect(0, 0, s.cols, s.rows);
        s(r).copyTo(c(r));
        s = c;
    }
    if (m[0] == W && m[3] == H && !m[1] && !m[2] && !m[4] && !m[5]) { // the whole picture, as it is
        Mat out;
        cv::resize(s, out, cv::Size(W, H), 0, 0, cv::INTER_LINEAR);
        return out;
    }
    // pixel centres: u = (x + 0.5) / cols
    const double ax = m[0] / s.cols, bx = m[2] / s.rows, ay = m[1] / s.cols, by = m[3] / s.rows;
    Mat a = (cv::Mat_<double>(2, 3) << ax, bx, m[4] + (ax + bx) * .5 - .5, ay, by, m[5] + (ay + by) * .5 - .5);
    Mat out;
    cv::warpAffine(s, out, a, cv::Size(W, H), cv::INTER_LINEAR, cv::BORDER_CONSTANT, cv::Scalar(fill));
    return out;
}

struct Yuv {
    const unsigned char *y, *u, *v;
    int ys, us, yp, up, left, top, w, h, rot;
    bool wide;
    Mat luma() const { return plane(y + (size_t) top * ys + left * yp, w, h, ys, yp, wide); }
    Mat chroma(const unsigned char *c) const { return plane(c + (size_t) (top / 2) * us + (left / 2) * up, w / 2, h / 2, us, up, wide); }
};
static Yuv yuv(JNIEnv *env, jobject y, jobject u, jobject v, jintArray ga) {
    int g[9];
    env->GetIntArrayRegion(ga, 0, 9, g);
    Yuv p{(const unsigned char *) env->GetDirectBufferAddress(y), (const unsigned char *) env->GetDirectBufferAddress(u), (const unsigned char *) env->GetDirectBufferAddress(v),
          g[0], g[1], g[2], g[3], g[4], g[5], g[6], g[7], g[8], g[2] == 2};
    return p;
}

/* ---------- Estabilizador ---------- */

struct Sim { double a, b, tx, ty; };

static bool fitSim(const std::vector<Point2f> &p, const std::vector<Point2f> &q, const std::vector<int> &idx, Sim &o) {
    const size_t n = idx.size();
    if (n < 2) return false;
    double px = 0, py = 0, qx = 0, qy = 0;
    for (int i : idx) { px += p[i].x; py += p[i].y; qx += q[i].x; qy += q[i].y; }
    px /= n; py /= n; qx /= n; qy /= n;
    double sxx = 0, a = 0, b = 0;
    for (int i : idx) {
        double ux = p[i].x - px, uy = p[i].y - py, vx = q[i].x - qx, vy = q[i].y - qy;
        sxx += ux * ux + uy * uy;
        a += ux * vx + uy * vy;
        b += ux * vy - uy * vx;
    }
    if (sxx < 1e-9) return false;
    a /= sxx; b /= sxx;
    o = {a, b, qx - (a * px - b * py), qy - (b * px + a * py)};
    return true;
}

static std::vector<int> inliers(const std::vector<Point2f> &p, const std::vector<Point2f> &q, const Sim &m, double t2) {
    std::vector<int> r;
    for (int k = 0; k < (int) p.size(); k++) {
        double x = p[k].x, y = p[k].y, ex = m.a * x - m.b * y + m.tx - q[k].x, ey = m.b * x + m.a * y + m.ty - q[k].y;
        if (ex * ex + ey * ey < t2) r.push_back(k);
    }
    return r;
}

static bool ransacSim(const std::vector<Point2f> &p, const std::vector<Point2f> &q, double thresh, Sim &sim, int &found) {
    const int n = (int) p.size();
    if (n < 6) return false;
    const double t2 = thresh * thresh;
    std::vector<int> best;
    uint32_t seed = 12345; // the same result every time
    auto rnd = [&] { seed = (seed * 1103515245u + 12345u) & 0x7fffffff; return seed / 2147483648.0; };
    for (int it = 0; it < 250; it++) {
        int i = (int) (rnd() * n), j = (int) (rnd() * n);
        if (i == j) j = (j + 1) % n;
        Sim m;
        if (!fitSim(p, q, {i, j}, m)) continue;
        double s = std::hypot(m.a, m.b);
        if (s < 0.8 || s > 1.25) continue; // cameras don't zoom that much between two frames
        auto inl = inliers(p, q, m, t2);
        if (inl.size() > best.size()) {
            best.swap(inl);
            if (best.size() > n * 0.85) break;
        }
    }
    if (best.size() < std::max(8., n * 0.25) || !fitSim(p, q, best, sim)) return false;
    for (int r = 0; r < 2; r++) {
        auto inl = inliers(p, q, sim, t2);
        if (inl.size() >= 8) { fitSim(p, q, inl, sim); best.swap(inl); }
    }
    found = (int) best.size();
    return true;
}

struct Shot { Mat g; std::vector<Mat> pyr; std::shared_ptr<GpuCorners::Raw> raw; std::vector<Point2f> pts; std::vector<cv::Vec4f> there; };
static const cv::Size WIN(21, 21);

/** From picture a to b; out: dx, dy (fraction of the picture, round its centre), turn (rad), log zoom. Not measured: untouched. */
static void motionOf(const Shot &a, const Shot &b, float *out) {
    std::vector<Point2f> p, q;
    if (!a.there.empty()) { // worked out on the GPU
        for (size_t k = 0; k < a.there.size(); k++) {
            const auto &t = a.there[k];
            if (t[3] < 1 || !(t[2] <= 0.5f)) continue;
            p.push_back(a.pts[k]);
            q.emplace_back(t[0], t[1]);
        }
    } else {
        std::vector<Point2f> c0 = a.pts, c1, back;
        if (c0.empty()) { if (a.raw) c0 = GpuCorners::pick(*a.raw, a.g.cols, a.g.rows, 400, 0.005, 12); else cv::goodFeaturesToTrack(a.g, c0, 400, 0.005, 12, cv::noArray(), 3, false, 0.04); }
        if (c0.size() < 8) return;
        std::vector<Mat> pa = a.pyr, pb = b.pyr;
        if (pa.empty()) cv::buildOpticalFlowPyramid(a.g, pa, WIN, 3);
        if (pb.empty()) cv::buildOpticalFlowPyramid(b.g, pb, WIN, 3);
        std::vector<unsigned char> st, st2;
        std::vector<float> err;
        const cv::TermCriteria crit(cv::TermCriteria::COUNT + cv::TermCriteria::EPS, 30, 0.01);
        cv::calcOpticalFlowPyrLK(pa, pb, c0, c1, st, err, WIN, 3, crit);
        cv::calcOpticalFlowPyrLK(pb, pa, c1, back, st2, err, WIN, 3, crit);
        for (size_t k = 0; k < c0.size(); k++) {
            if (!st[k] || !st2[k] || std::hypot(back[k].x - c0[k].x, back[k].y - c0[k].y) > 0.5) continue;
            p.push_back(c0[k]);
            q.push_back(c1[k]);
        }
    }
    Sim m;
    int n;
    if (!ransacSim(p, q, 1.5, m, n)) return;
    const double W = a.g.cols, H = a.g.rows, cx = W / 2, cy = H / 2;
    out[0] = (float) ((m.a * cx - m.b * cy + m.tx - cx) / W);
    out[1] = (float) ((m.b * cx + m.a * cy + m.ty - cy) / H);
    out[2] = (float) std::atan2(m.b, m.a);
    out[3] = (float) std::log(std::hypot(m.a, m.b));
}

/** Each step only needs its two pictures: four threads take steps while the decoder's thread hands in pictures. */
struct Stab {
    int W, H;
    std::vector<float> motion;
    std::shared_ptr<Shot> prev;
    struct Step { std::shared_ptr<Shot> a, b; int k; };
    std::deque<Step> todo;
    std::mutex mx;
    std::condition_variable more, room;
    bool end = false;
    std::vector<std::thread> crew;

    Stab(int w, int h, int n, bool useGpu) : W(w), H(h), motion((size_t) n * 4, NAN) {
        std::fill(motion.begin(), motion.begin() + 4, 0.f);
        for (int i = 0; i < 4; i++) crew.emplace_back([this] {
            for (;;) {
                Step s;
                {
                    std::unique_lock<std::mutex> l(mx);
                    more.wait(l, [&] { return end || !todo.empty(); });
                    if (todo.empty()) return;
                    s = std::move(todo.front());
                    todo.pop_front();
                }
                room.notify_one();
                try { motionOf(*s.a, *s.b, &motion[(size_t) s.k * 4]); } catch (...) {} // (a step not measured)
            }
        });
        if (useGpu) gpuThread = std::thread([this] { gpuRun(); });
    }
    // GPU (cvgpu.h): its own thread, so it works on a picture while the next one is being read; the crew only fits the motion.
    // A phone that can't, or a failure half way: the crew does it all.
    std::unique_ptr<GpuCorners> gpu;
    std::thread gpuThread;
    std::deque<std::pair<int, Mat>> fresh;
    std::condition_variable freshMore, freshRoom;
    bool freshEnd = false;
    std::atomic<bool> onGpu{false};
    int fed = 0;
    void gpuRun() {
        gpu = std::make_unique<GpuCorners>();
        onGpu = gpu->open(W, H);
        __android_log_print(ANDROID_LOG_INFO, "LeoVision", "camera motion on the %s", onGpu ? "GPU" : "processor (no GLES 3.1 compute)");
        for (;;) {
            std::pair<int, Mat> f;
            {
                std::unique_lock<std::mutex> l(mx);
                freshMore.wait(l, [&] { return freshEnd || !fresh.empty(); });
                if (fresh.empty()) break;
                f = std::move(fresh.front());
                fresh.pop_front();
            }
            freshRoom.notify_one();
            addGpu(f.first, f.second);
        }
        take();
        gpu->close();
    }
    void push(const std::shared_ptr<Shot> &a, const std::shared_ptr<Shot> &b, int k) {
        std::unique_lock<std::mutex> l(mx);
        room.wait(l, [&] { return todo.size() < 8; });
        todo.push_back({a, b, k});
        l.unlock();
        more.notify_one();
    }
    void addGpu(int k, const Mat &g) {
        auto now = std::make_shared<Shot>();
        now->g = g;
        if (!gpu->ok) { if (prev && k > 0) push(prev, now, k); prev = now; return; }
        gpu->start(fed, g);
        if (prev && k > 0) {
            auto raw = std::make_shared<GpuCorners::Raw>();
            bool ok = gpu->read((fed - 1) & 1, *raw);
            if (ok) prev->pts = GpuCorners::pick(*raw, W, H, 400, 0.005, 12);
            take(); // the step before this one, now done
            if (ok && prev->pts.size() >= 8) {
                gpu->follow(fed, prev->pts);
                busyA = prev; busyB = now; busyK = k; busyF = fed;
            } else push(prev, now, k);
            if (!ok) { __android_log_print(ANDROID_LOG_WARN, "LeoVision", "gpu corners failed, the processor goes on"); gpu->ok = false; onGpu = false; }
        }
        fed++;
        prev = now;
    }
    std::shared_ptr<Shot> busyA, busyB; // the step being followed on the GPU
    int busyK = 0, busyF = 0;
    void take() {
        if (!busyA) return;
        std::vector<cv::Vec4f> o(busyA->pts.size());
        if (gpu->followed(busyF, o)) busyA->there.swap(o); // (else the processor does it)
        push(busyA, busyB, busyK);
        busyA = busyB = nullptr;
    }
    void add(int k, const Mat &g) {
        if (gpuThread.joinable()) {
            std::unique_lock<std::mutex> l(mx);
            freshRoom.wait(l, [&] { return fresh.size() < 4; });
            fresh.emplace_back(k, g);
            l.unlock();
            freshMore.notify_one();
            return;
        }
        auto now = std::make_shared<Shot>();
        now->g = g;
        cv::buildOpticalFlowPyramid(g, now->pyr, WIN, 3);
        if (prev && k > 0) {
            std::unique_lock<std::mutex> l(mx);
            room.wait(l, [&] { return todo.size() < 8; });
            todo.push_back({prev, now, k});
            l.unlock();
            more.notify_one();
        }
        prev = now;
    }
    void finish(bool drop) {
        if (gpuThread.joinable()) {
            { std::lock_guard<std::mutex> l(mx); freshEnd = true; if (drop) fresh.clear(); }
            freshMore.notify_all();
            gpuThread.join();
        }
        { std::lock_guard<std::mutex> l(mx); end = true; if (drop) todo.clear(); }
        more.notify_all();
        for (auto &t : crew) t.join();
        crew.clear();
    }
    ~Stab() { finish(true); }
};

/* ---------- Seguimiento («median flow», src/ai/tracking.ts) ---------- */

struct Box { float cx, cy, w, h; };
struct Tracker {
    int w, h;
    std::vector<Mat> f;
    bool scale = false;

    Box clamp(Box b) const { return {std::clamp(b.cx, 0.f, (float) w), std::clamp(b.cy, 0.f, (float) h), std::max(6.f, std::min((float) w, b.w)), std::max(6.f, std::min((float) h, b.h))}; }
    cv::Rect rect(const Box &b, float grow = 1) const {
        int bw = std::min(w, std::max(4, (int) std::lround(b.w * grow))), bh = std::min(h, std::max(4, (int) std::lround(b.h * grow)));
        int x = std::max(0, std::min(w - bw, (int) std::lround(b.cx - bw / 2.f))), y = std::max(0, std::min(h - bh, (int) std::lround(b.cy - bh / 2.f)));
        return {x, y, bw, bh};
    }
    /** the template looked for around a place → its box and how sure (0…1); score < 0 = no room to look */
    float search(const Mat &img, const Mat &tpl, const Box &at, Box &o) const {
        Box g = at;
        g.w = std::max(at.w * 2.6f, tpl.cols + 8.f);
        g.h = std::max(at.h * 2.6f, tpl.rows + 8.f);
        cv::Rect a = rect(g);
        if (tpl.empty() || a.width <= tpl.cols || a.height <= tpl.rows) return -1;
        Mat r;
        cv::matchTemplate(img(a), tpl, r, cv::TM_CCOEFF_NORMED);
        double mx;
        cv::Point p;
        cv::minMaxLoc(r, nullptr, &mx, nullptr, &p);
        o = {a.x + p.x + tpl.cols / 2.f, a.y + p.y + tpl.rows / 2.f, at.w, at.h};
        return (float) mx;
    }
    bool step(const Mat &a, const Mat &b, const Box &at, Box &o, float &conf) const {
        cv::Rect r = rect(at, 0.9f);
        std::vector<Point2f> p, q, back;
        cv::goodFeaturesToTrack(a(r), p, 80, 0.01, 3, cv::noArray(), 3, false, 0.04);
        for (auto &x : p) { x.x += r.x; x.y += r.y; }
        // plain objects (a ball, a shirt): a grid, so there is always something to follow
        if (p.size() < 12) for (int gy = 1; gy <= 6; gy++) for (int gx = 1; gx <= 6; gx++) p.emplace_back(r.x + r.width * gx / 7.f, r.y + r.height * gy / 7.f);
        std::vector<unsigned char> s1, s2;
        std::vector<float> err;
        const cv::Size win(15, 15);
        const cv::TermCriteria crit(cv::TermCriteria::COUNT + cv::TermCriteria::EPS, 20, 0.03);
        cv::calcOpticalFlowPyrLK(a, b, p, q, s1, err, win, 3, crit);
        cv::calcOpticalFlowPyrLK(b, a, q, back, s2, err, win, 3, crit);
        std::vector<float> fb(p.size(), INFINITY), fin;
        for (size_t k = 0; k < p.size(); k++) if (s1[k] && s2[k]) fin.push_back(fb[k] = std::hypot(back[k].x - p[k].x, back[k].y - p[k].y));
        const float lim = std::max(1.f, fin.empty() ? 1.f : median(fin));
        std::vector<int> good;
        for (size_t k = 0; k < p.size(); k++) if (fb[k] <= lim && fb[k] < 3) good.push_back((int) k);
        if (good.size() < 4) return false;
        std::vector<float> dx, dy, ra;
        for (int k : good) { dx.push_back(q[k].x - p[k].x); dy.push_back(q[k].y - p[k].y); }
        float s = 1;
        if (scale && good.size() >= 6) {
            for (size_t i = 0; i < good.size(); i++)
                for (size_t j = i + 1; j < good.size() && ra.size() < 400; j++) {
                    int m = good[i], n = good[j];
                    float d0 = std::hypot(p[m].x - p[n].x, p[m].y - p[n].y);
                    if (d0 >= 4) ra.push_back(std::hypot(q[m].x - q[n].x, q[m].y - q[n].y) / d0);
                }
            if (!ra.empty()) s = std::clamp(median(ra), 0.9f, 1.1f);
        }
        o = {at.cx + median(dx), at.cy + median(dy), at.w * s, at.h * s};
        conf = std::min(1.f, good.size() / 12.f);
        return true;
    }
    void run(int anchor, const Box &start, int dir, float *out, const std::function<bool()> &go) const {
        const int n = (int) f.size();
        auto put = [&](int i, const Box &b, float c) { float *d = out + i * 5; d[0] = b.cx; d[1] = b.cy; d[2] = b.w; d[3] = b.h; d[4] = c; };
        const Mat first = f[anchor](rect(start)).clone();
        Mat latest = first;
        Box b = clamp(start);
        int lost = 0;
        for (int i = anchor + dir; i >= 0 && i < n; i += dir) {
            if (!go()) return;
            Box r;
            float conf = 0;
            bool ok = step(f[i - dir], f[i], b, r, conf);
            // against the object's own look; when the points failed, look for it
            if (!ok || i % 6 == 0) {
                const Box guess = ok ? r : b;
                Box x1, x2;
                float s1 = search(f[i], first, guess, x1), s2 = search(f[i], latest, guess, x2);
                const Box &best = s1 >= s2 ? x1 : x2;
                const float sc = std::max(s1, s2);
                if (!ok && sc > 0.55f) { r = {best.cx, best.cy, b.w, b.h}; conf = sc * 0.8f; ok = true; }
                else if (ok && sc > 0.8f && std::hypot(best.cx - r.cx, best.cy - r.cy) < r.w * 0.5f) { r.cx = (r.cx + best.cx) / 2; r.cy = (r.cy + best.cy) / 2; } // pull back drift
            }
            if (ok) {
                b = clamp(r);
                lost = 0;
                if (conf > 0.7f && i % 10 == 0) latest = f[i](rect(b)).clone();
            } else lost++;
            put(i, b, ok ? conf : 0);
            if (lost > 45) { // gone for a while: the last place for the rest
                for (int j = i + dir; j >= 0 && j < n; j += dir) put(j, b, 0);
                return;
            }
        }
    }
};

/* ---------- JNI ---------- */

#define FN(name) JNICALL Java_app_orion_editor_CvTrack_##name
static void fail(JNIEnv *env, const char *what) { env->ThrowNew(env->FindClass("java/lang/RuntimeException"), what); }

extern "C" {
JNIEXPORT jlong FN(stabOpen)(JNIEnv *, jclass, jint w, jint h, jint n, jboolean gpu) { oneThread(); return (jlong) new Stab(w, h, n, gpu); }
JNIEXPORT jboolean FN(stabOnGpu)(JNIEnv *, jclass, jlong h) { return ((Stab *) h)->onGpu; }
JNIEXPORT void FN(stabClose)(JNIEnv *, jclass, jlong h) { delete (Stab *) h; }
/** Picture k. geo: row strides (Y, UV), pixel strides (Y, UV), left, top, w, h, rotation. */
JNIEXPORT void FN(stabFrame)(JNIEnv *env, jclass, jlong h, jint k, jobject y, jobject u, jobject v, jintArray geo) {
    try {
        auto &s = *(Stab *) h;
        Yuv p = yuv(env, y, u, v, geo);
        const float m[6] = {(float) s.W, 0, 0, (float) s.H, 0, 0}, crop[4] = {0, 0, 0, 0};
        s.add(k, draw(p.luma(), p.rot, m, crop, s.W, s.H, 16));
    } catch (const std::exception &e) { fail(env, e.what()); }
}
/** Waits for the last steps → n × [dx, dy, turn, log zoom], NaN = not measured */
JNIEXPORT jfloatArray FN(stabEnd)(JNIEnv *env, jclass, jlong h) {
    auto &s = *(Stab *) h;
    s.finish(false);
    jfloatArray r = env->NewFloatArray((jsize) s.motion.size());
    env->SetFloatArrayRegion(r, 0, (jsize) s.motion.size(), s.motion.data());
    return r;
}
JNIEXPORT jlong FN(trackOpen)(JNIEnv *, jclass, jint w, jint h) { oneThread(); auto *t = new Tracker; t->w = w; t->h = h; return (jlong) t; }
JNIEXPORT void FN(trackClose)(JNIEnv *, jclass, jlong h) { delete (Tracker *) h; }
/** One more picture, drawn through m (6 from `at`) with the crop (4); rgba (direct w×h×4) also in colour when given. No y: black. */
JNIEXPORT void FN(trackFrame)(JNIEnv *env, jclass, jlong h, jobject y, jobject u, jobject v, jintArray geo, jfloatArray ma, jint at, jfloatArray ca, jobject rgba) {
    try {
        auto &t = *(Tracker *) h;
        if (!y) { t.f.push_back(t.f.empty() ? Mat(t.h, t.w, CV_8UC1, cv::Scalar(16)) : t.f.back()); return; }
        Yuv p = yuv(env, y, u, v, geo);
        float m[6], crop[4];
        env->GetFloatArrayRegion(ma, at, 6, m);
        env->GetFloatArrayRegion(ca, 0, 4, crop);
        Mat g = draw(p.luma(), p.rot, m, crop, t.w, t.h, 16);
        t.f.push_back(g);
        if (!rgba) return;
        Mat U = draw(p.chroma(p.u), p.rot, m, crop, t.w, t.h, 128), V = draw(p.chroma(p.v), p.rot, m, crop, t.w, t.h, 128);
        auto *d = (unsigned char *) env->GetDirectBufferAddress(rgba);
        const bool hd = std::max(p.w, p.h) >= 1280;
        const float rv = hd ? 1.793f : 1.596f, gu = hd ? .213f : .392f, gv = hd ? .533f : .813f, bu = hd ? 2.112f : 2.017f;
        auto cl = [](float q) { return (unsigned char) (q < 0 ? 0 : q > 255 ? 255 : q); };
        for (int j = 0; j < t.h; j++) {
            const unsigned char *a = g.ptr(j), *b = U.ptr(j), *c = V.ptr(j);
            for (int i = 0; i < t.w; i++, d += 4) {
                const float yy = 1.164f * (a[i] - 16), uu = b[i] - 128.f, vv = c[i] - 128.f;
                d[0] = cl(yy + rv * vv); d[1] = cl(yy - gu * uu - gv * vv); d[2] = cl(yy + bu * uu); d[3] = 255;
            }
        }
    } catch (const std::exception &e) { fail(env, e.what()); }
}
/** Follows box (cx, cy, w, h in pixels) both ways from picture `anchor` → n × [cx, cy, w, h, confidence]; null = cancelled */
JNIEXPORT jfloatArray FN(trackRun)(JNIEnv *env, jclass, jlong h, jint anchor, jfloatArray ba, jboolean scale, jobject cancel) {
    try {
        auto &t = *(Tracker *) h;
        float b[4];
        env->GetFloatArrayRegion(ba, 0, 4, b);
        t.scale = scale;
        const Box start{b[0], b[1], b[2], b[3]};
        std::vector<float> out(t.f.size() * 5);
        const float one[5] = {b[0], b[1], b[2], b[3], 1};
        std::copy(one, one + 5, out.begin() + anchor * 5);
        // both ways at once; this thread watches for the cancel
        std::atomic<bool> stop{false};
        std::atomic<int> left{2};
        std::atomic<bool> bad{false};
        std::vector<std::thread> crew;
        for (int dir : {1, -1}) crew.emplace_back([&, dir] {
            try { t.run(anchor, start, dir, out.data(), [&] { return !stop; }); } catch (...) { bad = true; }
            left--;
        });
        jmethodID get = env->GetMethodID(env->GetObjectClass(cancel), "get", "()Z");
        while (left > 0) {
            if (env->CallBooleanMethod(cancel, get)) stop = true;
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        for (auto &c : crew) c.join();
        if (stop) return nullptr;
        if (bad) { fail(env, "tracker"); return nullptr; }
        jfloatArray r = env->NewFloatArray((jsize) out.size());
        env->SetFloatArrayRegion(r, 0, (jsize) out.size(), out.data());
        return r;
    } catch (const std::exception &e) { fail(env, e.what()); return nullptr; }
}
}
