import { describe, expect, it } from 'vitest';
import { hostedAuthUrl, publicKey } from './hosted-auth';

function jwt(claims: object): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'HS256' })}.${part(claims)}.signature`;
}

describe('the key a hosted build may carry', () => {
  it('takes a legacy anon key and a publishable key, and none', () => {
    const anon = jwt({ role: 'anon', iss: 'supabase' });
    expect(publicKey(anon)).toBe(anon);
    expect(publicKey('sb_publishable_abc')).toBe('sb_publishable_abc');
    expect(publicKey('')).toBe('');
  });

  it('refuses a service-role key, a secret key and anything it cannot read', () => {
    expect(() => publicKey(jwt({ role: 'service_role' }))).toThrow('public');
    expect(() => publicKey('sb_secret_abc')).toThrow('public');
    expect(() => publicKey('a.b.c')).toThrow('public');
    expect(() => publicKey(jwt({}))).toThrow('public');
  });

  it('refuses a secret hidden in a careless paste of two keys', () => {
    expect(() => publicKey('sb_publishable_abc sb_secret_def')).toThrow('public');
    expect(() => publicKey('sb_publishable_abc\nsb_secret_def')).toThrow('public');
    expect(() => publicKey(`${jwt({ role: 'anon' })} ${jwt({ role: 'service_role' })}`)).toThrow(
      'public',
    );
    expect(() => publicKey('SB_SECRET_abc')).toThrow('public');
  });

  it('ignores the whitespace around a pasted key', () => {
    expect(publicKey('  sb_publishable_abc\n')).toBe('sb_publishable_abc');
  });
});

describe('the sign-in project a hosted build may call', () => {
  it('is an https origin, with no path or trailing slash, or none', () => {
    expect(hostedAuthUrl('https://proj.supabase.co/')).toBe('https://proj.supabase.co');
    expect(hostedAuthUrl('https://proj.supabase.co/auth/v1')).toBe('https://proj.supabase.co');
    expect(hostedAuthUrl('')).toBe('');
  });

  it('refuses plain http and what is no address', () => {
    expect(() => hostedAuthUrl('http://proj.supabase.co')).toThrow('https');
    expect(() => hostedAuthUrl('proj.supabase.co')).toThrow('https');
    expect(() => hostedAuthUrl('javascript:alert(1)')).toThrow('https');
  });
});
