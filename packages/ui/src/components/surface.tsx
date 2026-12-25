/**
 * The states the task page and Focus share while their read is not in hand:
 * a read that failed, a visitor who must sign in, and loading; and the banner
 * a page shows over what it could read.
 */
import { CircleAlert, LogIn, RotateCw } from 'lucide-react';
import { focusManager } from '@tanstack/react-query';
import { useEffect, type ComponentProps, type ReactNode } from 'react';
import { useHref, useLocation } from 'react-router-dom';
import { needsSignIn } from '../api/client';
import { signInAddress } from '../api/connection';
import { useSignIn } from '../api/context';
import { Button } from './ui/button';
import { NtasksLogo } from './ui/symbols';
import { cn } from '../lib/utils';

/**
 * A read that failed: what could not be read, the server's words, and Retry.
 * `keepsPage` is for one part of a page where someone may be typing: its
 * Sign in leaves the page open.
 */
export function ReadFailed({
  title,
  error,
  retrying,
  onRetry,
  collapseDetails = false,
  keepsPage = false,
}: {
  title: string;
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  collapseDetails?: boolean;
  keepsPage?: boolean;
}) {
  if (needsSignIn(error)) return <SignIn onReturn={keepsPage ? onRetry : undefined} />;
  const said = error instanceof Error && error.message !== '' ? error.message : null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-background p-4 inset-ring inset-ring-border"
      data-read-failed=""
      role="alert"
    >
      <div className="flex min-w-0 items-start gap-2">
        <CircleAlert aria-hidden size={16} className="mt-0.5 shrink-0 text-ink-2" />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium text-ink">{title}</span>
          {said ? (
            collapseDetails ? (
              <details className="text-meta text-ink-3 [overflow-wrap:anywhere]">
                <summary className="w-fit cursor-pointer">Error details</summary>
                <p className="mt-1 mb-0">{said}</p>
              </details>
            ) : (
              <span className="text-meta text-ink-3 [overflow-wrap:anywhere]">{said}</span>
            )
          ) : null}
        </div>
      </div>
      <Button type="button" size="sm" disabled={retrying} onClick={onRetry}>
        <RotateCw aria-hidden className={cn(retrying && 'motion-safe:animate-spin')} />
        {retrying ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  );
}

/**
 * The step a signed-out visitor takes: by default the Worker's sign-in page,
 * which returns here; inside a host, whatever its token source's sign-in does.
 */
export function SignIn({ standalone = false, onReturn }: { standalone?: boolean; onReturn?: () => void } = {}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-border bg-surface',
        standalone
          ? 'flex flex-col items-start gap-4 p-6 sm:p-7'
          : 'flex flex-wrap items-center justify-between gap-3 p-4',
      )}
      data-sign-in=""
    >
      {standalone ? (
        <>
          <NtasksLogo size={32} />
          <h1 className="m-0 text-page-title text-ink">Sign in to see your tasks</h1>
        </>
      ) : (
        <span className="text-sm font-medium text-ink">Sign in to see your tasks</span>
      )}
      <SignInButton variant="primary" className={standalone ? 'min-h-11 w-full' : undefined} onReturn={onReturn}>
        {standalone ? null : <LogIn aria-hidden />}
      </SignInButton>
    </div>
  );
}

/**
 * Starts a sign-in that comes back to this page. With `onReturn` the sign-in
 * page opens in a new tab, which keeps what was typed here, and `onReturn`
 * runs each time the person comes back to this tab.
 */
function SignInButton({
  children,
  onReturn,
  ...button
}: {
  children?: ReactNode;
  onReturn?: () => void;
} & Pick<ComponentProps<typeof Button>, 'variant' | 'size' | 'className'>) {
  const signIn = useSignIn();
  const page = useHref(useLocation());
  useEffect(() => {
    if (onReturn === undefined) return;
    return focusManager.subscribe((focused) => {
      if (focused) onReturn();
    });
  }, [onReturn]);
  if (typeof signIn === 'string')
    return (
      <Button asChild {...button}>
        {/* A full page load: the sign-in page is not one of this app's. */}
        <a href={signInAddress(signIn, page)} {...(onReturn ? { target: '_blank', rel: 'noreferrer' } : {})}>
          {children}
          Sign in
        </a>
      </Button>
    );
  return (
    <Button type="button" {...button} onClick={() => signIn()}>
      {children}
      Sign in
    </Button>
  );
}

/** A screen still loading shows its shape, never a value. */
export function PageSkeleton({ shape }: { shape: 'list' | 'page' }) {
  const rows = shape === 'list' ? 6 : 3;
  return (
    <div className="flex flex-col gap-3" role="status" data-page-skeleton={shape}>
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="skeleton-group flex flex-col gap-3">
        <div className="skeleton h-8 w-2/3 rounded-md" />
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="skeleton h-10 w-full rounded-md" />
        ))}
      </div>
    </div>
  );
}

/**
 * A line across a page that still shows what it read before, saying what
 * could not be read, with a way to read it again: Sign in when `error` says
 * nobody is signed in, which reads it again once the person is back, and Retry
 * otherwise.
 */
export function ReadBanner({
  title,
  children,
  error,
  retrying = false,
  onRetry,
  ...data
}: {
  title: string;
  children?: ReactNode;
  error?: unknown;
  retrying?: boolean;
  onRetry: () => void;
} & Record<`data-${string}`, string>) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-5.5 py-2 text-label text-ink"
      {...data}
    >
      <CircleAlert aria-hidden size={15} className="text-ink-2" />
      <span className="font-medium">{title}</span>
      {children === undefined ? null : <span>{children}</span>}
      {needsSignIn(error) ? (
        <SignInButton size="sm" className="ms-auto" onReturn={onRetry} />
      ) : (
        <Button size="sm" className="ms-auto" disabled={retrying} onClick={onRetry}>
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
      )}
    </div>
  );
}
