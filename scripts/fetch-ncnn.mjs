// Native libraries of the Android app that are not in git: ncnn (Vulkan) and opencv-mobile, from their official GitHub
// releases, into android/app/ncnn/ and android/app/opencv/. Run once per checkout: node scripts/fetch-ncnn.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = join(dirname(fileURLToPath(import.meta.url)), '..', 'android', 'app')
const LIBS = [
  { dir: 'ncnn', check: 'arm64-v8a/lib/cmake/ncnn', name: 'ncnn-20261020-android-vulkan', url: 'https://github.com/Tencent/ncnn/releases/download/20261020/' },
  { dir: 'opencv', check: 'sdk/native/jni', name: 'opencv-mobile-4.14.0-android', url: 'https://github.com/nihui/opencv-mobile/releases/download/v38/' },
]
for (const { dir, check, name, url } of LIBS) {
  const out = join(app, dir)
  if (existsSync(join(out, check))) { console.log(`${dir}: already there`); continue }
  if (existsSync(out)) throw new Error(`${out} exists but has no ${check}: move it away and run this again`)
  const tmp = mkdtempSync(join(app, `.${dir}-`)) // same disk as the target, so the rename works
  try {
    const zip = join(tmp, 'lib.zip')
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', zip, `${url}${name}.zip`], { stdio: 'inherit' })
    execFileSync('unzip', ['-q', zip, '-d', tmp], { stdio: 'inherit' })
    if (!existsSync(join(tmp, name, check))) throw new Error(`${name}.zip has no ${name}/${check}`)
    renameSync(join(tmp, name), out)
    console.log(`${dir}: ${name}`)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
