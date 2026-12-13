/** How the manager signs in: `password` (Supabase Auth) or `demo`. */
declare const __TAMAL_SIGN_IN__: 'password' | 'demo';
/** Hosted build only (#618): the Supabase project's address and public key. Both `''` in development,
 * where the dev server passes `/auth/v1` on and adds the key. */
declare const __TAMAL_HOSTED__: boolean;
declare const __TAMAL_AUTH_URL__: string;
declare const __TAMAL_AUTH_KEY__: string;
