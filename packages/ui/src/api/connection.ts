import { ApiError, createHttpTasksApi, SIGN_IN_PATH, type TasksApi } from './client';

/**
 * The version of the Ntasks HTTP API these pages are made for. An Ntasks
 * names its own in the `x-ntasks-api-version` header of every answer and in
 * `GET /api/version` (docs/api.md, "Versions"); one whose version is lower
 * lacks something these pages read.
 */
export const API_VERSION = 21;

/** How the pages' requests say who is asking. */
export interface TokenSource {
  /**
   * The bearer token for the next request, or null when signed out. It is asked
   * before every request, so it answers from memory and refreshes its token
   * itself; a write sent while the page closes waits for it.
   */
  token(): string | null | Promise<string | null>;
  /** What Sign in does when nobody is signed in: an address to open, or a function to call. */
  signIn: string | (() => void);
}

/**
 * `apiOrigin` as an origin, such as `https://tasks.example.com`. An address
 * that is none, or that is not on the web (`data:`, `file:`), is refused by
 * name.
 */
export function originOf(apiOrigin: string): string {
  let url: URL | null = null;
  try {
    url = new URL(apiOrigin);
  } catch {
    url = null;
  }
  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error(`apiOrigin must be an origin such as https://tasks.example.com, not ${JSON.stringify(apiOrigin)}.`);
  }
  return url.origin;
}

/**
 * The address Sign in opens from the page at `pageHref`. On Ntasks's own
 * sign-in page it names that page, which opens once the person has signed in.
 * An address a host gave for its own sign-in stays as it is.
 */
export function signInAddress(signIn: string, pageHref: string): string {
  const here = new URL(pageHref, window.location.href);
  const address = new URL(signIn, here);
  const home = here.pathname === '/' && here.search === '' && here.hash === '';
  if (address.origin !== here.origin || address.pathname !== SIGN_IN_PATH || address.search !== '' || home)
    return signIn;
  const page = new URLSearchParams({ return: `${here.pathname}${here.search}${here.hash}` });
  return `${signIn.replace(/[?#].*$/u, '')}?${page}${address.hash}`;
}

const USE_SESSION_COOKIE = Symbol('use session cookie');

/**
 * The Ntasks session cookie: the default, for pages served by the Ntasks
 * Worker itself. It sends no token, since the browser sends the cookie to its
 * own origin, and Sign in opens the Worker's sign-in page.
 */
export function sessionCookie(apiOrigin?: string): TokenSource {
  const source = {
    [USE_SESSION_COOKIE]: true,
    token: () => null,
    signIn: apiOrigin === undefined ? SIGN_IN_PATH : new URL(SIGN_IN_PATH, apiOrigin).href,
  };
  return source;
}

/**
 * The Tasks API at `apiOrigin`, each request carrying the token `source()`
 * names when it is sent. Left out, `apiOrigin` is the page's own origin.
 */
export function connect(apiOrigin: string | undefined, source: () => TokenSource): TasksApi {
  return createHttpTasksApi(async (input, init = {}) => {
    const current = source();
    const token = await current.token();
    if (token === null && !(USE_SESSION_COOKIE in current))
      throw new ApiError('Sign in to see your tasks.', 401, 'sign_in_required');
    const headers = new Headers(init.headers);
    if (token !== null) headers.set('authorization', `Bearer ${token}`);
    const address = apiOrigin === undefined ? input : new URL(input, apiOrigin).href;
    try {
      return await fetch(address, { ...init, headers, credentials: 'same-origin' });
    } catch (error) {
      // No answer came. Each browser has its own words for that, such as "Failed to fetch"; a cancelled read is not one.
      if (error instanceof TypeError)
        throw new Error('Could not reach Ntasks. Check your connection and try again.', { cause: error });
      throw error;
    }
  }, apiOrigin ?? window.location.origin);
}
