#!/usr/bin/env node
// Builds the synthetic media the end-to-end suites use (tests/app/media/, not in git).
// Everything is generated with ffmpeg (+ macOS `say` for a voice if present), so no one's own footage is needed:
//  e2e.mp4   12 s 1280×720 30 fps: a moving "subject" (orange disc) for Seguir cámara / Reencuadre / Seguimiento,
//            a fixed green square to erase (Borrar objetos), a noisy voice with two long pauses (Silencios, Mejorar voz,
//            Transcripción) and a steady 120 BPM click under it (Ritmo).
//  e2e2.mp4  4 s second clip (transitions, compound clips, overlay).
//  beats.wav 8 s 120 BPM drum-like clicks (music, Ritmo).
//  photo.png 1600×1200 still with the same subject + square (photo editor).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../tests/app/media');
mkdirSync(OUT, { recursive: true });
const ff = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' });
const p = (f) => join(OUT, f);
const force = process.argv.includes('--force');
const need = (f) => force || !existsSync(p(f));

// voice: "say" when available (Mac), else a pitched tone pattern that still has speech-like bursts + pauses
if (need('voice.wav')) {
  const lines = ['Hola, esto es una prueba de Leo.', 'Ahora viene una pausa larga.', 'Y aquí seguimos hablando un poco más.'];
  try {
    lines.forEach((t, i) => execFileSync('say', ['-o', p(`v${i}.aiff`), t]));
    ff('-i', p('v0.aiff'), '-i', p('v1.aiff'), '-i', p('v2.aiff'), '-filter_complex',
      '[0]apad=pad_dur=2.5[a];[1]apad=pad_dur=2.5[b];[a][b][2]concat=n=3:v=0:a=1,aresample=48000,apad=whole_dur=12[o]', '-map', '[o]', '-t', '12', p('voice.wav'));
  } catch {
    ff('-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*220*t)*sin(2*PI*3*t)*(lt(mod(t,6),2.5))':s=48000:d=12", p('voice.wav'));
  }
}
if (need('beats.wav'))
  ff('-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*60*t)*exp(-30*mod(t,0.5))+0.3*sin(2*PI*2000*t)*exp(-80*mod(t,0.5))':s=48000:d=8", p('beats.wav'));
if (need('e2e.mp4'))
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
    '-i', p('voice.wav'), '-i', p('beats.wav'),
    '-filter_complex',
    [
      '[0]drawbox=x=0:y=0:w=iw:h=ih:color=0x223344@0.6:t=fill[bg]',
      '[bg]drawbox=x=900:y=420:w=140:h=140:color=0x22cc44:t=fill[sq]',
      // the subject: a disc that walks left → right and back
      "[sq]geq=r='if(lt(hypot(X-(300+500*abs(sin(T/3))),Y-330),90),255,r(X,Y))':g='if(lt(hypot(X-(300+500*abs(sin(T/3))),Y-330),90),140,g(X,Y))':b='if(lt(hypot(X-(300+500*abs(sin(T/3))),Y-330),90),40,b(X,Y))'[v]",
      '[1]volume=1[vo];anoisesrc=d=12:c=pink:a=0.03:r=48000[n];[2]volume=0.25,aloop=loop=1:size=384000[bt];[vo][n][bt]amix=inputs=3:normalize=0,atrim=0:12[a]',
    ].join(';'),
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-ar', '48000', '-ac', '2', p('e2e.mp4'));
if (need('e2e2.mp4'))
  ff('-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-ac', '2', '-shortest', p('e2e2.mp4'));
if (need('photo.png'))
  ff('-i', p('e2e.mp4'), '-ss', '2', '-frames:v', '1', '-vf', 'scale=1600:1200', p('photo.png'));
console.log('e2e media ready in', OUT);
