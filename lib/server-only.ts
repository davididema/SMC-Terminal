/**
 * Minimal runtime guard for modules that must never execute in the browser.
 *
 * Importing this module from a Client Component makes the browser bundle throw
 * during module evaluation instead of silently shipping server-only code.
 * Server Components, route handlers, server actions, middleware, and Node tests
 * do not define `window`, so the guard is inert there.
 */
if (typeof window !== 'undefined') {
  throw new Error(
    'Server-only module imported into client code. This module must not be used in a Client Component.'
  );
}
