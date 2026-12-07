import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { useConfirmStore, type ConfirmVariant } from '../stores/confirmStore';
import { Button } from './Button';

const variantStyles: Record<
  ConfirmVariant,
  { icon: string; ring: string; badge: string; confirmVariant: 'danger' | 'primary' | 'success' }
> = {
  danger: {
    icon: 'text-red-600',
    ring: 'ring-red-100',
    badge: 'bg-red-100',
    confirmVariant: 'danger',
  },
  warning: {
    icon: 'text-amber-600',
    ring: 'ring-amber-100',
    badge: 'bg-amber-100',
    confirmVariant: 'primary',
  },
  info: {
    icon: 'text-brand-600',
    ring: 'ring-brand-100',
    badge: 'bg-brand-100',
    confirmVariant: 'primary',
  },
};

const defaultLabel: Record<ConfirmVariant, string> = {
  danger: 'Ya, Hapus',
  warning: 'Lanjutkan',
  info: 'OK',
};

function VariantIcon({ variant }: { variant: ConfirmVariant }) {
  if (variant === 'danger') {
    return (
      <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
        />
      </svg>
    );
  }
  if (variant === 'warning') {
    return (
      <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
        />
      </svg>
    );
  }
  return (
    <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
      />
    </svg>
  );
}

/**
 * Global confirmation dialog host. Rendered once at the app root; drive it from
 * anywhere with the imperative `confirm()` helper instead of `window.confirm`.
 */
export function ConfirmDialog() {
  const request = useConfirmStore((s) => s.request);
  const close = useConfirmStore((s) => s.close);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [request, close]);

  if (!request) return null;

  const variant = request.variant ?? 'danger';
  const styles = variantStyles[variant];

  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-end justify-center bg-slate-900/60 p-4 backdrop-blur-sm sm:items-center"
      onClick={() => close(false)}
      role="presentation"
    >
      <div
        className="w-full max-w-md animate-[confirmIn_150ms_ease-out] overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-900/5"
        onClick={(e) => e.stopPropagation()}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={request.description ? 'confirm-description' : undefined}
      >
        <div className="flex items-start gap-4 p-5">
          <div
            className={clsx(
              'flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-4',
              styles.badge,
              styles.ring,
              styles.icon,
            )}
          >
            <VariantIcon variant={variant} />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <h3 id="confirm-title" className="text-base font-semibold text-slate-900">
              {request.title}
            </h3>
            {request.description && (
              <p id="confirm-description" className="mt-1.5 text-sm leading-relaxed text-slate-500">
                {request.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            onClick={() => close(false)}
            className="w-full sm:w-auto"
          >
            {request.cancelLabel ?? 'Batal'}
          </Button>
          <Button
            type="button"
            variant={styles.confirmVariant}
            onClick={() => close(true)}
            className="w-full sm:w-auto"
          >
            {request.confirmLabel ?? defaultLabel[variant]}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
