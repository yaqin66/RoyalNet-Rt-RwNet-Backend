/** Global Midtrans Snap typings (loaded via <script> in index.html). */
export interface SnapResult {
  order_id: string;
  transaction_id: string;
  gross_amount: string;
  payment_type: string;
  transaction_status: string;
  transaction_time: string;
  fraud_status?: string;
}

export interface SnapCallbacks {
  onSuccess?: (result: SnapResult) => void;
  onPending?: (result: SnapResult) => void;
  onError?: (result: SnapResult) => void;
  onClose?: () => void;
}

export interface SnapInstance {
  pay: (token: string, options?: SnapCallbacks) => void;
}

declare global {
  interface Window {
    snap?: SnapInstance;
  }
}

export {};
