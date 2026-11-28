import { projectDuration, useEditor } from '../store/editor';
import { formatTime } from '../lib/util';

/**
 * "00:12 / 01:30". Its own little component: it changes on every frame while playing, and only this text should
 * re-render then, not the whole editor around it.
 */
export default function TimeReadout({ frames }: { frames: boolean }) {
  const time = useEditor((s) => s.time);
  const fps = useEditor((s) => s.settings.fps);
  const duration = useEditor((s) => projectDuration(s.clips));
  return (
    <>
      <b>{formatTime(time, frames, fps)}</b> / {formatTime(duration, frames, fps)}
    </>
  );
}
