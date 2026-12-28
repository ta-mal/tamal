import type { RepeatResult } from '../../../local/orderRepeat';
import { S } from '../../../strings';

/** What the waiter reads after "Pedir lo mismo": what came back and each dish left out, with why. */
export function sameNotice(result: Pick<RepeatResult, 'pieces' | 'skipped'>): string {
  const T = S.pos.same;
  const parts = [result.pieces > 0 ? T.copied(result.pieces) : T.nothing];
  if (result.skipped.length > 0) {
    parts.push(
      T.notCopied(result.skipped.map((each) => `${each.name} (${T.why[each.why]})`).join(', ')),
    );
  }
  return `${parts.join('. ')}.`;
}
