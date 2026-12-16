import { riderInitial } from '@cgel/shared';
import { inkOnColor } from '../mapPalette.js';

export interface RiderBadgeProps {
  name: string;
  color: string;
  size: number;
  className?: string;
}

/** 字母頭像：圓形底色 = 車手顏色、字色白或深（看哪個對比高）、顯示名字第一個字。 */
export function RiderBadge({ name, color, size, className }: RiderBadgeProps) {
  const ink = inkOnColor(color);
  const fontSize = Math.max(12, Math.round(size * 0.46));
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: size,
        height: size,
        borderRadius: '50%',
        backgroundColor: color,
        color: ink,
        fontSize,
        fontWeight: 700,
        lineHeight: 1,
        border: 'none',
        userSelect: 'none',
        textShadow: ink === '#ffffff' ? '0 1px 2px rgb(0 0 0 / 0.25)' : 'none',
      }}
    >
      {riderInitial(name)}
    </span>
  );
}
