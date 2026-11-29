import { Fragment } from 'react';

/** Render text with paragraphs separated by blank lines and **bold** spans (used for translated rich text). */
export function Rich({ text, inline }: { text: string; inline?: boolean }) {
  const parts = (para: string) => para.split(/(\*\*[^*]+\*\*)/).map((part, j) =>
    part.startsWith('**') ? <b key={j}>{part.slice(2, -2)}</b> : <Fragment key={j}>{part}</Fragment>);
  if (inline) return <>{parts(text)}</>;
  return <>{text.split('\n\n').map((para, i) => <p key={i}>{parts(para)}</p>)}</>;
}
