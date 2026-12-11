import { formatClock } from "./lib/transcript";
import { Icon } from "./ui";
import "./playback.css";

/** "▶ Play · first spoke at 03:12": plays from where a speaker first spoke, tinted with their colour (`--spk`). */
export function PlayFirst({ ms, onSeek }: { ms: number; onSeek: (ms: number) => void }) {
  return (
    <button type="button" className="play-first" onClick={() => onSeek(ms)}>
      <span className="play-first-btn">
        <Icon name="play" size={10} /> Play
      </span>
      <span>
        first spoke at <span className="mono">{formatClock(ms)}</span>
      </span>
    </button>
  );
}
