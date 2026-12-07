import { createPortal } from 'react-dom';
import { useToastStore } from '../stores/toastStore';
import clsx from 'clsx';

const styleMap = {
  success: 'bg-emerald-600',
  error: 'bg-red-600',
  info: 'bg-slate-800',
};

export function ToastContainer() {
  const { toasts, remove } = useToastStore();

  return createPortal(
    <div className="pointer-events-none fixed bottom-4 right-4 z-[2100] flex w-full max-w-sm flex-col gap-2">
      {toasts.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => remove(t.id)}
          className={clsx(
            'pointer-events-auto rounded-lg px-4 py-3 text-left text-sm text-white shadow-lg transition-transform hover:scale-[1.01]',
            styleMap[t.type],
          )}
        >
          {t.message}
        </button>
      ))}
    </div>,
    document.body,
  );
}
