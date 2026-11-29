import type { CSSProperties } from 'react';
import type { Card as CardT, Rank } from '../../shared/types';
import { rankWord, t } from '../lib/i18n';

const SUIT: Record<string, { sym: string; red: boolean }> = {
  S: { sym: '♠', red: false }, H: { sym: '♥', red: true }, D: { sym: '♦', red: true }, C: { sym: '♣', red: false }, X: { sym: '★', red: false }
};

export const rankLabel = (r: Rank) => (r === 'JK' ? 'JOKER' : r);

export type CardTone = 'valid' | 'collect' | 'swoop' | 'dim' | undefined;

interface Props {
  card?: CardT | null;
  back?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  selected?: boolean;
  tone?: CardTone;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
  label?: string;
  available?: boolean;
}

export function Card({ card, back, size = 'md', selected, tone, onClick, className = '', style, label, available }: Props) {
  const classes = ['card', `card-${size}`, className];
  if (selected) classes.push('selected');
  if (tone) classes.push(`tone-${tone}`);
  if (onClick) classes.push('clickable');
  if (back || !card) {
    classes.push('card-back');
    if (available) classes.push('mystery-available');
    return (
      <button type="button" className={classes.join(' ')} style={style} onClick={onClick} disabled={!onClick}
        aria-label={label ?? (available ? t('Mystery card (available)') : t('Face-down card'))}>
        <span className="back-pattern"><span className="back-mark">S</span></span>
        {available && <span className="mystery-q">?</span>}
      </button>
    );
  }
  const suit = SUIT[card.suit];
  const special = card.rank === '10' || card.rank === 'JK';
  if (suit.red) classes.push('red');
  if (card.rank === 'JK') classes.push('joker');
  if (card.rank === '10') classes.push('ten');
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag type={onClick ? 'button' : undefined} className={classes.join(' ')} style={style} onClick={onClick}
      aria-label={label ?? `${rankWord(card.rank)}${special ? ` (${t('Swoop card')})` : ''}`} aria-pressed={onClick ? !!selected : undefined}>
      {card.rank === 'JK' ? (
        <>
          <span className="corner tl">★</span>
          <span className="joker-face"><span className="joker-star">★</span><span className="joker-word">JOKER</span></span>
          <span className="corner br">★</span>
        </>
      ) : (
        <>
          <span className="corner tl"><b>{card.rank}</b><i>{suit.sym}</i></span>
          <span className="pip">{suit.sym}</span>
          {card.rank === '10' && <span className="swoop-tag">SWOOP</span>}
          <span className="corner br"><b>{card.rank}</b><i>{suit.sym}</i></span>
        </>
      )}
    </Tag>
  );
}
