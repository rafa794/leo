// «Descargar desde URL» (desktop only): yt-dlp (Unlicense, https://github.com/yt-dlp/yt-dlp), downloaded once from its
// official GitHub release into userData/bin, checked against the release's SHA2-256SUMS, and run as a child process.
// No ffmpeg: video-only and audio-only streams are downloaded separately and joined in the editor with mediabunny
// (a remux, no re-encoding). Files go to a temp folder and are served to the editor at app://orion/__ytfile?id=…
const { app, ipcMain, net } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const ASSET =
  process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
const binDir = () => path.join(app.getPath('userData'), 'bin');
const binPath = () => path.join(binDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const tmpDir = () => path.join(app.getPath('temp'), 'leo-downloads');

const jobs = new Map(); // job id → child process
const files = new Map(); // file id → absolute path (only files this module wrote)

async function fetchBytes(url) {
  const r = await net.fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Download (or re-download, for updates) yt-dlp and check its SHA-256 against the release's list. */
async function install() {
  const [bin, sums] = await Promise.all([fetchBytes(BASE + ASSET), fetchBytes(BASE + 'SHA2-256SUMS')]);
  const want = sums
    .toString('utf8')
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .find((p) => p[1] === ASSET)?.[0];
  const got = crypto.createHash('sha256').update(bin).digest('hex');
  if (!want || want.toLowerCase() !== got) throw new Error('La descarga de yt-dlp no coincide con su firma');
  fs.mkdirSync(binDir(), { recursive: true });
  const tmp = binPath() + '.part';
  fs.writeFileSync(tmp, bin, { mode: 0o755 });
  fs.renameSync(tmp, binPath());
}

async function ensure() {
  if (!fs.existsSync(binPath())) await install();
}

function run(args, onLine, jobId) {
  return new Promise((resolve, reject) => {
    const p = spawn(binPath(), args, { windowsHide: true });
    if (jobId) jobs.set(jobId, p);
    let out = '';
    let err = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      const s = d.toString();
      out += s;
      if (!onLine) return;
      buf += s;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach(onLine);
    });
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code, signal) => {
      if (jobId) jobs.delete(jobId);
      if (signal) reject(new Error('cancelled'));
      else if (code === 0) resolve(out);
      else reject(new Error((err.trim().split('\n').pop() || `yt-dlp ${code}`).replace(/^ERROR:\s*/, '')));
    });
  });
}

const BASIC = ['--no-playlist', '--no-warnings', '--no-progress', '--no-mtime'];

/** Title, thumbnail, duration and the formats (only the fields the editor needs). */
async function info(url) {
  await ensure();
  const j = JSON.parse(await run([...BASIC, '-J', url]));
  return {
    title: j.title ?? '',
    duration: j.duration ?? 0,
    thumbnail: j.thumbnail ?? '',
    site: j.extractor_key ?? '',
    formats: (j.formats ?? [])
      .filter((f) => f.ext !== 'mhtml' && !/storyboard/i.test(f.format_note ?? ''))
      .map((f) => ({
        id: String(f.format_id),
        ext: f.ext ?? '',
        // null = unknown codec (Instagram, Vimeo HLS…): kept as '' so the editor can tell it from 'none'
        vcodec: f.vcodec ?? '',
        acodec: f.acodec ?? '',
        height: f.height ?? 0,
        width: f.width ?? 0,
        fps: f.fps ?? 0,
        size: f.filesize ?? f.filesize_approx ?? 0,
        tbr: f.tbr ?? 0,
        abr: f.abr ?? 0,
        note: f.format_note ?? '',
        protocol: f.protocol ?? '',
      })),
  };
}

/** Download one format into the temp folder; progress (0–1) goes to the window. Returns a file id. */
async function download(e, { job, url, format }) {
  await ensure();
  fs.mkdirSync(tmpDir(), { recursive: true });
  const stem = path.join(tmpDir(), `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  let last = '';
  const onLine = (l) => {
    const m = /^leo-progress (\S+) (\S+)/.exec(l);
    if (m) {
      const done = Number(m[1]);
      const total = Number(m[2]);
      if (total > 0) e.sender.send('orion:yt-progress', job, done / total);
    }
    const f = /^leo-file (.+)$/.exec(l);
    if (f) last = f[1].trim();
  };
  await run(
    [
      '--no-playlist', '--no-warnings', '--no-mtime', '--newline', '--no-part',
      '--progress-template', 'download:leo-progress %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s',
      '--print', 'after_move:leo-file %(filepath)s',
      '-f', format, '-o', `${stem}.%(ext)s`, url,
    ],
    onLine,
    job,
  );
  if (!last || !fs.existsSync(last)) throw new Error('yt-dlp no dejó ningún archivo');
  const id = crypto.randomUUID();
  files.set(id, last);
  return { id, name: path.basename(last), size: fs.statSync(last).size };
}

/** app://orion/__ytfile?id=… → the downloaded file (streamed). */
function serveFile(id) {
  const p = files.get(id);
  if (!p || !fs.existsSync(p)) return new Response('No', { status: 404 });
  const { Readable } = require('node:stream');
  return new Response(Readable.toWeb(fs.createReadStream(p)), { headers: { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream', 'content-length': String(fs.statSync(p).size) } });
}

function register() {
  ipcMain.handle('orion:yt-info', (_e, url) => info(String(url)));
  ipcMain.handle('orion:yt-download', (e, opts) => download(e, opts));
  ipcMain.handle('orion:yt-cancel', (_e, job) => {
    jobs.get(job)?.kill();
  });
  ipcMain.handle('orion:yt-release', (_e, id) => {
    const p = files.get(id);
    files.delete(id);
    if (p) fs.rm(p, { force: true }, () => {});
  });
  ipcMain.handle('orion:yt-update', async () => {
    await install();
    return (await run(['--version'])).trim();
  });
  app.on('will-quit', () => fs.rmSync(tmpDir(), { recursive: true, force: true }));
}

module.exports = { register, serveFile };
