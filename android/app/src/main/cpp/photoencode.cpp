// Photos: a finished picture of the page → PNG, or the pixels of a JPEG's bitmap (PhotoSave.java). The page sends rows
// in bands; each band is filtered and compressed on its own core (deflate pieces end on a byte, so they can be joined),
// where the WebView compresses the whole picture on one.
#include <android/bitmap.h>
#include <jni.h>
#include <zlib.h>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

namespace {
struct Piece { std::vector<uint8_t> z; uLong adler = 1, crc = 0; size_t raw = 0; bool ok = false; };
struct Png { int w, h, band; std::vector<Piece> pieces; };

void be(uint8_t *p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
bool chunk(FILE *f, const char *type, const uint8_t *d, size_t n, const uLong *crcOfData = nullptr) {
    uint8_t h[8], e[4];
    be(h, (uint32_t) n);
    memcpy(h + 4, type, 4);
    uLong c = crc32(0, h + 4, 4);
    c = crcOfData ? crc32_combine(c, *crcOfData, (z_off_t) n) : n ? crc32(c, d, (uInt) n) : c;
    be(e, (uint32_t) c);
    return fwrite(h, 1, 8, f) == 8 && (!n || fwrite(d, 1, n, f) == n) && fwrite(e, 1, 4, f) == 4;
}
/** One row: the cheaper of «left» (1) and «above» (2) by the sum of the differences, as libpng guesses it. */
void filterRow(const uint8_t *row, const uint8_t *up, size_t n, uint8_t *out, std::vector<uint8_t> &a, std::vector<uint8_t> &b) {
    memcpy(a.data(), row, 4);
    for (size_t i = 4; i < n; i++) a[i] = row[i] - row[i - 4];
    const uint8_t *best = a.data();
    out[0] = 1;
    if (up) {
        for (size_t i = 0; i < n; i++) b[i] = row[i] - up[i];
        uint32_t sa = 0, sb = 0;
        for (size_t i = 0; i < n; i++) { sa += abs((int8_t) a[i]); sb += abs((int8_t) b[i]); }
        if (sb < sa) { best = b.data(); out[0] = 2; }
    }
    memcpy(out + 1, best, n);
}
}

extern "C" JNIEXPORT jlong JNICALL
Java_app_orion_editor_PhotoSave_pngOpen(JNIEnv *, jclass, jint w, jint h, jint band) {
    auto *p = new Png{w, h, band, {}};
    p->pieces.resize((h + band - 1) / band);
    return (jlong) p;
}

/** Band `i` (RGBA, not premultiplied; null = empty, all transparent). Any thread, each band once. */
extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_PhotoSave_pngBand(JNIEnv *env, jclass, jlong ptr, jint i, jobject buf) {
    auto *p = (Png *) ptr;
    if (i < 0 || i >= (int) p->pieces.size()) return false;
    const int rows = std::min(p->band, p->h - i * p->band);
    const size_t n = (size_t) p->w * 4;
    const uint8_t *px = buf ? (const uint8_t *) env->GetDirectBufferAddress(buf) : nullptr;
    if (buf && (!px || env->GetDirectBufferCapacity(buf) < (jlong) (n * rows))) return false;
    std::vector<uint8_t> line(n + 1), a(n), b(n), out(1 << 18);
    Piece &q = p->pieces[i];
    z_stream z{};
    if (deflateInit2(&z, 3, Z_DEFLATED, -15, 9, Z_DEFAULT_STRATEGY) != Z_OK) return false;
    const bool last = i + 1 == (int) p->pieces.size();
    bool ok = true;
    for (int y = 0; y < rows && ok; y++) {
        // (a band's first row can't look above: that row belongs to another core)
        if (px) filterRow(px + y * n, y ? px + (y - 1) * n : nullptr, n, line.data(), a, b);
        q.adler = adler32(q.adler, line.data(), (uInt) (n + 1));
        z.next_in = line.data();
        z.avail_in = (uInt) (n + 1);
        const int flush = y + 1 < rows ? Z_NO_FLUSH : last ? Z_FINISH : Z_SYNC_FLUSH;
        do {
            z.next_out = out.data();
            z.avail_out = (uInt) out.size();
            if (deflate(&z, flush) == Z_STREAM_ERROR) { ok = false; break; }
            q.z.insert(q.z.end(), out.data(), out.data() + (out.size() - z.avail_out));
        } while (z.avail_out == 0);
    }
    deflateEnd(&z);
    q.raw = (n + 1) * rows;
    q.crc = crc32(0, q.z.data(), (uInt) q.z.size());
    return q.ok = ok;
}

/** Band `i` from a bitmap (a photo retouched in place). */
extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_PhotoSave_pngRows(JNIEnv *env, jclass cls, jlong ptr, jint i, jobject bmp) {
    auto *p = (Png *) ptr;
    AndroidBitmapInfo in;
    if (AndroidBitmap_getInfo(env, bmp, &in) || in.format != ANDROID_BITMAP_FORMAT_RGBA_8888 || (int) in.width != p->w || (int) in.height != p->h) return false;
    const int y0 = i * p->band, rows = std::min(p->band, p->h - y0);
    const size_t n = (size_t) p->w * 4;
    std::vector<uint8_t> b(n * rows);
    uint8_t *px;
    if (AndroidBitmap_lockPixels(env, bmp, (void **) &px)) return false;
    for (int y = 0; y < rows; y++) {
        uint8_t *d = b.data() + y * n;
        memcpy(d, px + (size_t) (y0 + y) * in.stride, n);
        for (size_t k = 0; k < n; k += 4) // (bitmaps are premultiplied, PNG isn't)
            if (const int a = d[k + 3]; a && a != 255)
                for (int c = 0; c < 3; c++) d[k + c] = (uint8_t) std::min(255, (d[k + c] * 255 + a / 2) / a);
    }
    AndroidBitmap_unlockPixels(env, bmp);
    jobject buf = env->NewDirectByteBuffer(b.data(), (jlong) b.size());
    return Java_app_orion_editor_PhotoSave_pngBand(env, cls, ptr, i, buf);
}

/** Writes the file (path null: gives up) and forgets everything. */
extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_PhotoSave_pngClose(JNIEnv *env, jclass, jlong ptr, jstring path) {
    auto *p = (Png *) ptr;
    bool ok = path != nullptr;
    for (auto &q : p->pieces) ok = ok && q.ok;
    if (ok) {
        const char *s = env->GetStringUTFChars(path, nullptr);
        FILE *f = fopen(s, "wb");
        env->ReleaseStringUTFChars(path, s);
        ok = f != nullptr;
        if (f) {
            static const uint8_t sig[8] = {137, 80, 78, 71, 13, 10, 26, 10}, zh[2] = {0x78, 0x01};
            uint8_t ih[13] = {};
            be(ih, p->w); be(ih + 4, p->h);
            ih[8] = 8; ih[9] = 6;
            const uint8_t srgb = 0;
            ok = fwrite(sig, 1, 8, f) == 8 && chunk(f, "IHDR", ih, 13) && chunk(f, "sRGB", &srgb, 1) && chunk(f, "IDAT", zh, 2);
            uLong ad = 1;
            for (auto &q : p->pieces) {
                ok = ok && chunk(f, "IDAT", q.z.data(), q.z.size(), &q.crc);
                ad = adler32_combine(ad, q.adler, (z_off_t) q.raw);
                q.z = {};
            }
            uint8_t e[4];
            be(e, (uint32_t) ad);
            ok = ok && chunk(f, "IDAT", e, 4) && chunk(f, "IEND", nullptr, 0);
            ok = fclose(f) == 0 && ok;
        }
    }
    delete p;
    return ok;
}

/** A band of the JPEG's bitmap (a see-through pixel lands on black, as the canvas saves it). */
extern "C" JNIEXPORT jboolean JNICALL
Java_app_orion_editor_PhotoSave_putRows(JNIEnv *env, jclass, jobject bmp, jint y, jint rows, jobject buf) {
    AndroidBitmapInfo in;
    if (AndroidBitmap_getInfo(env, bmp, &in) || in.format != ANDROID_BITMAP_FORMAT_RGBA_8888) return false;
    auto *s = (const uint8_t *) env->GetDirectBufferAddress(buf);
    const size_t n = (size_t) in.width * 4;
    if (!s || y < 0 || y + rows > (int) in.height || env->GetDirectBufferCapacity(buf) < (jlong) (n * rows)) return false;
    uint8_t *px;
    if (AndroidBitmap_lockPixels(env, bmp, (void **) &px)) return false;
    for (int j = 0; j < rows; j++) {
        uint8_t *d = px + (size_t) (y + j) * in.stride;
        memcpy(d, s + j * n, n);
        for (size_t i = 0; i < n; i += 4)
            if (d[i + 3] != 255) {
                for (int c = 0; c < 3; c++) d[i + c] = (uint8_t) ((d[i + c] * d[i + 3] + 127) / 255);
                d[i + 3] = 255;
            }
    }
    AndroidBitmap_unlockPixels(env, bmp);
    return true;
}
