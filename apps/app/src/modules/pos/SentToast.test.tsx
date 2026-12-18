import { describe, expect, it } from 'vitest';
import { sentText } from './SentToast';

// #1070: the toast after "Enviar" names the printer a rerouted ticket came out at.

describe('sentText', () => {
  it('names the stations when every ticket came out at its own printer', () => {
    expect(sentText('Mesa 7', ['Cocina', 'Barra'], [])).toBe('Mesa 7: enviado a Cocina y Barra');
  });

  it('says where a rerouted ticket came out instead of "enviado a" its station', () => {
    expect(
      sentText('Mesa 7', ['Cocina'], [{ station: 'Cocina', printer: 'Impresora Barra' }]),
    ).toBe('Mesa 7: la comanda de Cocina salió en Impresora Barra');
  });

  it('keeps the other stations and adds the rerouted ticket', () => {
    expect(
      sentText('Mesa 7', ['Barra', 'Cocina'], [{ station: 'Cocina', printer: 'Impresora Barra' }]),
    ).toBe('Mesa 7: enviado a Barra. La comanda de Cocina salió en Impresora Barra');
  });
});
