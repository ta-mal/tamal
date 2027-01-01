/**
 * TM-1895 (waiter loop r66 nit): on the "Cobrado" sheet the main button is the next thing to do.
 * While a balance remains that is "Cobrar el resto" ("Listo" is secondary); once nothing is left
 * it is "Listo". Both keep their place, only the look changes.
 */
export function doneButtonClasses(left: number): { rest: string; finish: string } {
  const main = 'btn btn-primary btn-pos pos-submit';
  const second = 'btn btn-outline btn-pos';
  return left > 0 ? { rest: main, finish: second } : { rest: second, finish: main };
}
