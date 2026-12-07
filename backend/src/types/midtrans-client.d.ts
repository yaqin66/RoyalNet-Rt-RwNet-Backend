/**
 * Minimal ambient typings for `midtrans-client` (official SDK ships no types).
 */
declare module 'midtrans-client' {
  export interface SnapOptions {
    isProduction: boolean;
    serverKey: string;
    clientKey: string;
  }

  export interface TransactionDetails {
    order_id: string;
    gross_amount: number;
  }

  export interface CustomerDetails {
    first_name?: string;
    last_name?: string;
    email?: string;
    phone?: string;
  }

  export interface ItemDetails {
    id: string;
    price: number;
    quantity: number;
    name: string;
  }

  export interface SnapTransactionParameter {
    transaction_details: TransactionDetails;
    customer_details?: CustomerDetails;
    item_details?: ItemDetails[];
    enabled_payments?: string[];
    callbacks?: { finish?: string; error?: string; pending?: string };
    expiry?: { start_time?: string; unit?: string; duration?: number };
  }

  export interface SnapTransactionResult {
    token: string;
    redirect_url?: string;
  }

  export class Snap {
    constructor(options: SnapOptions);
    createTransaction(
      parameter: SnapTransactionParameter,
    ): Promise<SnapTransactionResult>;
  }

  export class CoreApi {
    constructor(options: SnapOptions);
    charge(parameter: Record<string, unknown>): Promise<Record<string, unknown>>;
    capture(parameter: Record<string, unknown>): Promise<Record<string, unknown>>;
    transaction: {
      notification(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
      status(orderId: string): Promise<Record<string, unknown>>;
    };
  }

  const midtransClient: { Snap: typeof Snap; CoreApi: typeof CoreApi };
  export default midtransClient;
}
