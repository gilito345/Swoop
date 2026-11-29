import { useEffect, useState } from 'react';
import { netSamples, onNet, type NetSample } from '../lib/netstats';
import { t } from '../lib/i18n';

const label = (op: string) => (op === 'game:action' ? t('Move') : op === 'room:sync' ? t('Check-in') : op === 'room:tick' ? t('Timer') : op.replace(/^\w+:/, ''));
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

/** Hidden timing readout for online games: how long each request took and where the time went. */
export function NetTiming({ onClose }: { onClose: () => void }) {
  const [, force] = useState(0);
  useEffect(() => onNet(() => force((n) => n + 1)), []);
  const all = netSamples();
  const moves = all.filter((s) => s.op === 'game:action');
  const recent = [...all].reverse().slice(0, 8);
  const row = (s: NetSample, i: number) => (
    <tr key={i}>
      <td>{label(s.op)}{s.cold ? ' ❄︎' : ''}</td>
      <td><b>{s.rtt}</b></td>
      <td>{s.s ?? '–'}</td>
      <td>{s.db ?? '–'}</td>
      <td>{s.s != null ? Math.max(0, s.rtt - s.s) : '–'}</td>
    </tr>
  );
  return (
    <div className="net-timing" onClick={onClose} role="status">
      <div className="nt-head">
        {moves.length
          ? t('Your moves: avg {a} ms · last {l} ms', { a: avg(moves.slice(-10).map((m) => m.rtt)), l: moves[moves.length - 1].rtt })
          : t('Make a move to measure it')}
      </div>
      <table>
        <thead><tr><th /><th>{t('total')}</th><th>{t('server')}</th><th>{t('db')}</th><th>{t('network')}</th></tr></thead>
        <tbody>{recent.map(row)}</tbody>
      </table>
      <div className="nt-foot">{t('ms · ❄︎ = server was waking up · tap to hide')}{all.at(-1)?.region ? ` · ${all.at(-1)!.region}` : ''}</div>
    </div>
  );
}
