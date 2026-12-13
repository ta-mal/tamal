/**
 * What the hosted build (#618) may bake into the page for the manager's sign-in: the Supabase
 * project's address and its public key. Both end up in the bundle, so a wrong paste in the host's
 * dashboard must fail the build, never publish a secret.
 */

const PUBLIC =
  "TAMAL_AUTH_ANON_KEY must be the project's public anon (or publishable) key, never a secret or service-role key";

/** The role a legacy Supabase JWT key carries, or undefined when it is no readable JWT. */
function roleOf(key: string): string | undefined {
  const payload = key.split('.')[1] ?? '';
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: unknown;
    };
    return typeof claims.role === 'string' ? claims.role : undefined;
  } catch {
    return undefined;
  }
}

/** The key as it is when it is public (or empty: the sign-in then says it is not set up). */
export function publicKey(key: string): string {
  if (key === '' || key.startsWith('sb_publishable_')) return key;
  if (key.startsWith('sb_secret_') || key.split('.').length !== 3 || roleOf(key) !== 'anon') {
    throw new Error(PUBLIC);
  }
  return key;
}

/** The project's origin when it is an https address, '' when none; never a path or a slash. */
export function hostedAuthUrl(url: string): string {
  if (url === '') return '';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('The sign-in project address must be an https address');
  }
  if (parsed.protocol !== 'https:') throw new Error('The sign-in project address must be https');
  return parsed.origin;
}
