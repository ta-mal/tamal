import type { CSSProperties } from 'react';
import { updatePlatform } from './engineCheck';
import { ENGINE_ES } from './strings';

/**
 * The whole screen on an engine too old for the layouts (#1207). Inline styles on purpose: the
 * stylesheets use the very features this engine lacks, so nothing here may depend on them.
 */
const PAGE: CSSProperties = {
  boxSizing: 'border-box',
  minHeight: '100vh',
  padding: '32px 24px',
  background: '#064E3B',
  color: '#FFFFFF',
  fontFamily: 'system-ui, sans-serif',
  fontSize: 20,
  lineHeight: 1.45,
};
const TITLE: CSSProperties = { margin: '0 0 12px', fontSize: 32, lineHeight: 1.2 };
const BLOCK: CSSProperties = { maxWidth: 560, margin: '0 auto' };

export function EngineTooOld() {
  const apple = updatePlatform() === 'apple';
  const steps = apple ? ENGINE_ES.apple.steps : ENGINE_ES.steps;
  const help = apple ? ENGINE_ES.apple.help : ENGINE_ES.help;
  return (
    <main style={PAGE} role="alert" aria-labelledby="engine-title">
      <div style={BLOCK}>
        <h1 id="engine-title" style={TITLE}>
          {ENGINE_ES.title}
        </h1>
        <p>{ENGINE_ES.lead}</p>
        <h2 style={{ fontSize: 22, margin: '24px 0 8px' }}>{ENGINE_ES.stepsTitle}</h2>
        <ol style={{ paddingLeft: 28 }}>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p>{help}</p>
      </div>
    </main>
  );
}
