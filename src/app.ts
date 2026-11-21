// src/app.ts
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';

import { AppError, isAppError } from './core/errors/AppError.js';
import { ERROR_CODES } from './core/errors/errorCodes.js';
import { makeRequireAuth } from './core/http/authGuard.js';
import { resolveRequestId, REQUEST_ID_HEADER } from './core/http/requestContext.js';
import type { Logger } from './core/logger.js';
import type { QueryablePool } from './core/database/pool.js';
import { HealthController } from './modules/health/controllers/HealthController.js';
import { registerHealthRoutes } from './modules/health/routes/health.routes.js';
import { AuthController } from './modules/auth/controllers/AuthController.js';
import { registerAuthRoutes } from './modules/auth/routes/auth.routes.js';
import type { AuthConfig } from './modules/auth/config/authConfig.js';
import type { AuthService } from './modules/auth/services/AuthService.js';
import { ServicePlanController } from './modules/plans/controllers/ServicePlanController.js';
import { registerServicePlanRoutes } from './modules/plans/routes/servicePlan.routes.js';
import type { ServicePlanService } from './modules/plans/services/ServicePlanService.js';
import { CustomerController } from './modules/customers/controllers/CustomerController.js';
import { registerCustomerRoutes } from './modules/customers/routes/customer.routes.js';
import type { CustomerService } from './modules/customers/services/CustomerService.js';
import { InvoiceController } from './modules/billing/controllers/InvoiceController.js';
import { registerInvoiceRoutes } from './modules/billing/routes/invoice.routes.js';
import type { InvoiceService } from './modules/billing/services/InvoiceService.js';
import type { AutoIsolirService } from './modules/billing/services/AutoIsolirService.js';
import {
  PaymentWebhookController,
  type PaymentWebhookConfig,
} from './modules/payments/controllers/PaymentWebhookController.js';
import { registerPaymentWebhookRoutes } from './modules/payments/routes/paymentWebhook.routes.js';
import type { PaymentService } from './modules/payments/services/PaymentService.js';
import type { PaymentWebhookService } from './modules/payments/services/PaymentWebhookService.js';
import { NetworkController } from './modules/network/controllers/NetworkController.js';
import { registerNetworkRoutes } from './modules/network/routes/network.routes.js';
import type { NetworkMonitoringService } from './modules/network/services/NetworkMonitoringService.js';
import { RegistrationGisController } from './modules/gis/controllers/RegistrationGisController.js';
import { registerGisRoutes } from './modules/gis/routes/gis.routes.js';
import type { RegistrationGisService } from './modules/gis/services/RegistrationGisService.js';
import { InventoryController } from './modules/inventory/controllers/InventoryController.js';
import { registerInventoryRoutes } from './modules/inventory/routes/inventory.routes.js';
import type { InventoryService } from './modules/inventory/services/InventoryService.js';
import { TicketController } from './modules/tickets/controllers/TicketController.js';
import { registerTicketRoutes } from './modules/tickets/routes/ticket.routes.js';
import type { TicketService } from './modules/tickets/services/TicketService.js';
import { OltController } from './modules/olt/controllers/OltController.js';
import { registerOltRoutes } from './modules/olt/routes/olt.routes.js';
import type { OltMonitoringService } from './modules/olt/services/OltMonitoringService.js';
import { AgentController } from './modules/agents/controllers/AgentController.js';
import { registerAgentRoutes } from './modules/agents/routes/agent.routes.js';
import type { AgentWalletService } from './modules/agents/services/AgentWalletService.js';
import { ObservabilityController } from './modules/observability/controllers/ObservabilityController.js';
import { registerObservabilityRoutes } from './modules/observability/routes/observability.routes.js';
import type { ObservabilityService } from './modules/observability/services/ObservabilityService.js';
import { PortalController } from './modules/portal/controllers/PortalController.js';
import { registerPortalRoutes } from './modules/portal/routes/portal.endpoints.js';
import { makeRequireCustomerAuth } from './modules/portal/routes/portal.routes.js';
import type { PortalService } from './modules/portal/services/PortalService.js';

export interface BuildAppOptions {
  readonly logger: Logger;
  readonly pool: Pick<QueryablePool, 'query'>;
  readonly readinessTimeoutMs?: number;
  readonly corsOrigins?: readonly string[];
  readonly auth?: {
    readonly service: AuthService;
    readonly config: AuthConfig;
  };
  readonly plansService?: ServicePlanService;
  readonly customerService?: CustomerService;
  readonly invoiceService?: InvoiceService;
  readonly autoIsolirService?: AutoIsolirService;
  readonly paymentWebhook?: {
    readonly service: PaymentWebhookService;
    readonly paymentService?: PaymentService;
    readonly config?: PaymentWebhookConfig;
  };
  readonly networkService?: NetworkMonitoringService;
  readonly gisService?: RegistrationGisService;
  readonly inventoryService?: InventoryService;
  readonly ticketService?: TicketService;
  readonly oltService?: OltMonitoringService;
  readonly agentWalletService?: AgentWalletService;
  readonly observabilityService?: ObservabilityService;
  readonly portalService?: PortalService;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: false,
    genReqId: (req) => resolveRequestId(req.headers[REQUEST_ID_HEADER]),
  });

  if (options.oltService !== undefined) {
    options.oltService.startAutoPolling(5 * 60 * 1000);
  }

  if (options.autoIsolirService !== undefined) {
    options.autoIsolirService.startScheduler(15 * 60 * 1000);
  }

  const requestLogger = (requestId: string): Logger =>
    options.logger.child({ request_id: requestId });

  app.addHook('onRequest', async (request) => {
    requestLogger(request.id).info({
      msg: 'request_start',
      method: request.method,
      url: request.url.split('?')[0],
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    requestLogger(request.id).info({
      msg: 'request_done',
      method: request.method,
      route: request.routeOptions.url ?? request.url.split('?')[0],
      status: reply.statusCode,
      duration_ms: Math.round(reply.elapsedTime),
    });
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const log = requestLogger(request.id);

    if (isAppError(error)) {
      const status = error.httpStatus;
      if (status >= 500) {
        log.error({ msg: 'app_error', code: error.code, status, message: error.message });
      } else {
        log.warn({ msg: 'app_error', code: error.code, status, message: error.message });
      }
      reply.code(status).send(error.toJSON());
      return;
    }

    const candidate = error as { statusCode?: unknown; message?: unknown };
    const status =
      typeof candidate.statusCode === 'number' && candidate.statusCode >= 400 && candidate.statusCode < 500
        ? candidate.statusCode
        : 500;

    log.error({
      msg: 'unhandled_error',
      status,
      message: error instanceof Error ? error.message : String(error),
    });

    const appError =
      status === 500
        ? new AppError(ERROR_CODES.INTERNAL, 500, 'Terjadi kesalahan internal')
        : new AppError(
            ERROR_CODES.VALIDATION_FAILED,
            status,
            typeof candidate.message === 'string' ? candidate.message : 'Permintaan tidak valid',
          );

    reply.code(status).send(appError.toJSON());
  });

  app.setNotFoundHandler((request, reply) => {
    const notFound = new AppError(ERROR_CODES.NOT_FOUND, 404, 'Endpoint tidak ditemukan');
    requestLogger(request.id).warn({ msg: 'route_not_found', url: request.url.split('?')[0] });
    reply.code(404).send(notFound.toJSON());
  });

  void app.register(cookie);
  const corsOrigins = options.corsOrigins ?? [];
  if (corsOrigins.length > 0) {
    void app.register(cors, {
      origin: [...corsOrigins],
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    });
  }

  const health = new HealthController({
    pool: options.pool,
    logger: options.logger,
    readinessTimeoutMs: options.readinessTimeoutMs ?? 2000,
  });
  registerHealthRoutes(app, health);

  let requireAuthInstance: ((request: any, reply: any) => Promise<void>) | null = null;
  if (options.auth !== undefined) {
    const requireAuth = makeRequireAuth({ jwtSecret: options.auth.config.jwtSecret });
    requireAuthInstance = requireAuth;
    const authController = new AuthController({
      service: options.auth.service,
      config: options.auth.config,
    });
    registerAuthRoutes(app, authController, { requireAuth });
  }

  if (options.plansService !== undefined) {
    const planController = new ServicePlanController(options.plansService);
    registerServicePlanRoutes(app, planController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.customerService !== undefined) {
    const customerController = new CustomerController(options.customerService);
    registerCustomerRoutes(app, customerController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.invoiceService !== undefined) {
    const invoiceController = new InvoiceController(options.invoiceService, options.autoIsolirService);
    registerInvoiceRoutes(app, invoiceController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.paymentWebhook !== undefined) {
    const paymentController = new PaymentWebhookController({
      service: options.paymentWebhook.service,
      paymentService: options.paymentWebhook.paymentService,
      config: options.paymentWebhook.config ?? {},
      logger: options.logger,
    });
    registerPaymentWebhookRoutes(app, paymentController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.networkService !== undefined) {
    const networkController = new NetworkController(options.networkService);
    registerNetworkRoutes(app, networkController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.gisService !== undefined) {
    const gisController = new RegistrationGisController(options.gisService);
    registerGisRoutes(app, gisController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.inventoryService !== undefined) {
    const invController = new InventoryController(options.inventoryService);
    registerInventoryRoutes(app, invController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.ticketService !== undefined) {
    const ticketController = new TicketController(options.ticketService);
    registerTicketRoutes(app, ticketController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.oltService !== undefined) {
    const oltController = new OltController(options.oltService);
    registerOltRoutes(app, oltController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.agentWalletService !== undefined) {
    const agentController = new AgentController(options.agentWalletService);
    registerAgentRoutes(app, agentController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.observabilityService !== undefined) {
    const obsController = new ObservabilityController(options.observabilityService, options.pool);
    registerObservabilityRoutes(app, obsController, {
      requireAuth: requireAuthInstance ?? (async () => {}),
    });
  }

  if (options.portalService !== undefined && options.auth !== undefined) {
    const portalController = new PortalController(options.portalService);
    registerPortalRoutes(app, portalController, {
      requireCustomerAuth: makeRequireCustomerAuth({ jwtSecret: options.auth.config.jwtSecret }),
    });
  }

  return app;
}