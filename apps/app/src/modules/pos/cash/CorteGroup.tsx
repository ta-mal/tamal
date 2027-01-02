import { paper } from '@tamal/tickets';
import type { ReactNode } from 'react';

/** One kind of case: a native disclosure, closed, its summary the count and the sum (#1686). */
export function Group(props: {
  id: string;
  label: string;
  count: number;
  amount: string;
  omitted: number;
  /** TM-2345: drawn open, for a group already inside a closed line of "Ventas de hoy". */
  open?: boolean | undefined;
  children: ReactNode;
}) {
  if (props.count === 0) return null;
  return (
    <details
      className="corte-case-group"
      data-testid={`corte-cases-${props.id}`}
      open={props.open === true ? true : undefined}
    >
      <summary>
        <span className="corte-case-label">{props.label}</span>
        <span className="corte-case-count">{props.count}</span>
        <span className="corte-case-amount">{props.amount}</span>
      </summary>
      <ol>{props.children}</ol>
      {props.omitted > 0 && <p className="corte-case-more">{paper.shift.omitted(props.omitted)}</p>}
    </details>
  );
}

/** One case: what and how much, then its facts, a line per group of them. */
export function Case(props: { title: string; amount: string; lines: (string | null)[][] }) {
  return (
    <li className="corte-case" data-testid="corte-case">
      <div className="corte-case-what">
        <b>{props.title}</b>
        <span className="corte-case-amount">{props.amount}</span>
      </div>
      {props.lines
        .map((facts) => facts.filter((f): f is string => f !== null && f !== ''))
        .filter((facts) => facts.length > 0)
        .map((facts) => (
          <p key={facts.join('|')}>{facts.join(' · ')}</p>
        ))}
    </li>
  );
}

/** #1800: a reason's subtotal inside a group, its cases listed under it. */
export function Reason(props: { label: string; count: number; amount: string }) {
  return (
    <li className="corte-case-reason" data-testid="corte-case-reason">
      <span>{props.label}</span>
      <span className="corte-case-count">{props.count}</span>
      <span className="corte-case-amount">{props.amount}</span>
    </li>
  );
}
