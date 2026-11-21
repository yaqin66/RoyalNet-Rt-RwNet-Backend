import { buildApp } from './app.js';
import { describeEnv, loadEnv } from './config/env.js';
import { createPool } from './core/database/pool.js';
import { makeRequireAuth } from './core/http/authGuard.js';
import { createLogger } from './core/logger.js';
import { AuthService } from './modules/auth/services/AuthService.js';
import { ServicePlanService } from './modules/plans/services/ServicePlanService.js';
import { CustomerService } from './modules/customers/services/CustomerService.js';
import { InvoiceService } from './modules/billing/services/InvoiceService.js';
import { AutoIsolirService } from './modules/billing/services/AutoIsolirService.js';
import { FakeMikroTikTransport } from './integrations/mikrotik/FakeMikroTikTransport.js';
import { NodeMikroTikTransport } from './integrations/mikrotik/NodeMikroTikTransport.js';
import { PaymentService } from './modules/payments/services/PaymentService.js';
import { PaymentWebhookService } from './modules/payments/services/PaymentWebhookService.js';
import { NetworkMonitoringService } from './modules/network/services/NetworkMonitoringService.js';
import { RegistrationGisService } from './modules/gis/services/RegistrationGisService.js';
import { InventoryService } from './modules/inventory/services/InventoryService.js';
import { TicketService } from './modules/tickets/services/TicketService.js';
import { OltMonitoringService } from './modules/olt/services/OltMonitoringService.js';
import { AgentWalletService } from './modules/agents/services/AgentWalletService.js';
import { ObservabilityService } from './modules/observability/services/ObservabilityService.js';
import { PortalService } from './modules/portal/services/PortalService.js';
import { WhatsAppGatewayService } from './modules/whatsapp/services/WhatsAppGatewayServices.js';
import { WhatsAppGatewayController } from './modules/whatsapp/controllers/WhatsAppGatewayController.js';
import { registerWhatsAppRoutes } from './modules/whatsapp/routes/whatsapp.routes.js';
import { InMemoryQueueBroker } from './queues/contracts.js';
import { OutboxPublisher } from './workers/outboxPublisher.worker.js';
import { FinanceReportService } from './modules/finance/services/FinanceReportService.js';
import { FinanceReportController } from './modules/finance/controllers/FinanceReportController.js';
import { registerFinanceRoutes } from './modules/finance/routes/finance.routes.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });

  logger.info({ msg: 'starting', config: describeEnv(env) });

  const { pool, close } = createPool({ env, logger });
  const authService = new AuthService({ pool, config: env.auth, logger });
  const plansService = new ServicePlanService(pool);
  const mikrotikTransport =
    process.env['USE_FAKE_MIKROTIK'] === 'true'
      ? new FakeMikroTikTransport()
      : new NodeMikroTikTransport({ pool, logger });
  const autoIsolirService = new AutoIsolirService(pool, mikrotikTransport, logger);
  const customerService = new CustomerService(pool, autoIsolirService);
  const invoiceService = new InvoiceService(pool);
  const paymentWebhookService = new PaymentWebhookService({ pool, logger });
  const paymentService = new PaymentService(pool, paymentWebhookService);
  const queueBroker = new InMemoryQueueBroker();
  const outboxPublisher = new OutboxPublisher({ pool, queue: queueBroker, logger });
  const networkService = new NetworkMonitoringService(pool, outboxPublisher, mikrotikTransport);
  const gisService = new RegistrationGisService(pool, mikrotikTransport);
  const inventoryService = new InventoryService(pool);
  const ticketService = new TicketService(pool);
  const oltService = new OltMonitoringService(pool);
  const agentWalletService = new AgentWalletService(pool);
  const observabilityService = new ObservabilityService(pool);
  const portalService = new PortalService({
    pool,
    authConfig: env.auth,
    logger,
    graceDays: env.PORTAL_GRACE_DAYS,
  });

  const waGatewayService = new WhatsAppGatewayService(pool);
  const waGatewayController = new WhatsAppGatewayController(waGatewayService);
  const financeReportService = new FinanceReportService(pool);
  const financeReportController = new FinanceReportController(financeReportService);

  const app = buildApp({
    logger,
    pool,
    corsOrigins: env.CORS_ALLOWED_ORIGINS,
    auth: { service: authService, config: env.auth },
    plansService,
    customerService,
    invoiceService,
    autoIsolirService,
    paymentWebhook: {
      service: paymentWebhookService,
      paymentService,
    },
    networkService,
    gisService,
    inventoryService,
    ticketService,
    oltService,
    agentWalletService,
    observabilityService,
    portalService,
  });

  const requireAuth = makeRequireAuth({ jwtSecret: env.auth.jwtSecret });
  registerWhatsAppRoutes(app, waGatewayController, { requireAuth });
  registerFinanceRoutes(app, financeReportController, { requireAuth });
  waGatewayService.startBackgroundScheduler();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ msg: 'shutdown_started', signal });

    try {
      await app.close();
      await close();
      logger.info({ msg: 'shutdown_complete' });
      process.exit(0);
    } catch (error) {
      logger.error({
        msg: 'shutdown_failed',
        error: error instanceof Error ? error.message : String(error),
      });
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    logger.info({ msg: 'listening', port: env.PORT, host: env.HOST });
  } catch (error) {
    logger.fatal({
      msg: 'listen_failed',
      error: error instanceof Error ? error.message : String(error),
    });
    await close().catch(() => undefined);
    process.exit(1);
  }
}

void main();