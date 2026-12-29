import type { AgentStatus, LoadingAnimationId } from '../../shared/types';
import './LoadingAnimation.css';

interface LoadingAnimationDef {
  id: LoadingAnimationId;
  label: string;
  /** Where it is drawn: across the profile row, or on the profile icon. */
  slot: 'row' | 'icon';
  /** Number of moving parts, positioned in LoadingAnimation.css. */
  parts: number;
}

export const LOADING_ANIMATIONS: LoadingAnimationDef[] = [
  { id: 'scanner', label: 'Scanner', slot: 'row', parts: 1 },
  { id: 'drip', label: 'Drip', slot: 'row', parts: 2 },
  { id: 'equalizer', label: 'Equalizer', slot: 'row', parts: 6 },
  { id: 'embers', label: 'Embers', slot: 'row', parts: 6 },
  { id: 'breath', label: 'Breath', slot: 'row', parts: 1 },
  { id: 'comet', label: 'Comet', slot: 'icon', parts: 1 },
  { id: 'shine', label: 'Shine', slot: 'icon', parts: 1 },
  { id: 'shuttle', label: 'Shuttle', slot: 'icon', parts: 1 },
  { id: 'aurora', label: 'Aurora', slot: 'row', parts: 1 },
  { id: 'typing', label: 'Typing', slot: 'icon', parts: 3 },
  { id: 'none', label: 'None', slot: 'row', parts: 0 },
];

interface LoadingAnimationProps {
  /** An unknown id (hand-edited or newer settings file) draws just the edge. */
  animation: LoadingAnimationId;
  status: AgentStatus;
  slot: 'row' | 'icon';
}

/**
 * Activity indicator for a profile row. Render it once per slot; the color
 * comes from the inherited --status-color. Parts exist only while the agent
 * is working or needs input, so an idle row has nothing to animate.
 */
export function LoadingAnimation({ animation, status, slot }: LoadingAnimationProps) {
  const def = LOADING_ANIMATIONS.find((a) => a.id === animation);
  const active = status === 'working' || status === 'needs-input';
  const parts = active && def?.slot === slot ? def.parts : 0;
  const showEdge = slot === 'row' && status !== 'offline';
  if (!showEdge && parts === 0) return null;

  return (
    <div
      // Remount per status: "needs input" plays a fixed number of rounds, and
      // a round count applied to an already-running animation ends it at once.
      key={status}
      className={`load-anim load-anim-${slot} ${parts > 0 ? `load-${def?.id}` : ''} ${status === 'needs-input' ? 'load-anim-brief' : ''}`}
      aria-hidden
    >
      {Array.from({ length: parts }, (_, i) => <i key={i} />)}
    </div>
  );
}
