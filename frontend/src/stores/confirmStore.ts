import { create } from 'zustand';

export type ConfirmVariant = 'danger' | 'warning' | 'info';

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Text of the confirm button. Defaults to a variant aware label. */
  confirmLabel?: string;
  /** Text of the cancel button. Defaults to "Batal". */
  cancelLabel?: string;
  variant?: ConfirmVariant;
}

interface ConfirmRequest extends ConfirmOptions {
  id: number;
  resolve: (value: boolean) => void;
}

interface ConfirmState {
  request: ConfirmRequest | null;
  /** Opens the dialog and resolves true when confirmed, false otherwise. */
  open: (options: ConfirmOptions) => Promise<boolean>;
  close: (value: boolean) => void;
}

let counter = 0;

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  request: null,
  open: (options) =>
    new Promise<boolean>((resolve) => {
      const current = get().request;
      // Resolve any previously pending dialog as cancelled before replacing it.
      current?.resolve(false);
      set({ request: { ...options, id: ++counter, resolve } });
    }),
  close: (value) => {
    const current = get().request;
    if (!current) return;
    set({ request: null });
    current.resolve(value);
  },
}));

/**
 * Imperative confirm helper usable outside React components, e.g.
 * `if (!(await confirm({ title: 'Hapus data?' }))) return;`
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().open(options);
}
