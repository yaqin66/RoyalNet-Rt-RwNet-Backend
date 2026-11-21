-- ============================================================================
--  ROYALNET BSS/OSS  ::  CANONICAL DDL (PostgreSQL 16+)
-- ----------------------------------------------------------------------------
--  File        : db/init.sql
--  Target DB   : PostgreSQL >= 16 (kompatibel untuk >= 15)
--  Access      : node-postgres (lib `pg`) -- 100% raw SQL, TANPA ORM
--  Idempotent  : YA (objek yang ada di-`IF NOT EXISTS`)
--
--  CARA PAKAI
--    psql -v ON_ERROR_STOP=1 -d royalnet -f db/init.sql
--
--  KONVENSI PENAMAAN (BINDING -- lihat .clinerules)
--    * snake_case, tabel = plural domain.
--    * Instan waktu : *_at (TIMESTAMPTZ)   Hari kalender : *_date (DATE, WIB)
--    * Status/enum  : *_status
--    * Uang         : amount_idr (BIGINT rupiah utuh)
--    * Biaya        : fee_*_idr (BIGINT rupiah utuh)
--    * Kuantitas    : *_qty
--    * JSONB        : *_json / *_snapshot
--    * BOOLEAN      : is_* / can_* / allow_*
--
--  ATURAN UANG (BINDING)
--    1) Uang = BIGINT rupiah utuh. NEVER float/double/numeric uang.
--    2) Kolom inti (amount_idr, subtotal_idr, total_idr) selalu >= 0.
--    3) Penyesuaian negatif (diskon, reversal, saldo komisi) memakai kolom
--       signed tersendiri atau *_entry_type / balance_effect.
--
--  URUTAN: 1 ext -> 2 platform -> 3 referensi -> 4 CRM -> 5 katalog ->
--          6 billing -> 7 jaringan -> 8 tiket -> 9 notifikasi -> 10 outbox -> 11 seed
-- ============================================================================

-- ============================================================================
-- 1. EXTENSIONS
-- ============================================================================
BEGIN;

SET LOCAL TIME ZONE 'UTC';

-- WAJIB: gen_random_uuid(). Tersedia di semua distribusi resmi PostgreSQL.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

COMMENT ON EXTENSION pgcrypto IS
  'Dipakai HANYA untuk gen_random_uuid(). Kripto password/hash dilakukan di aplikasi.';

-- OPSIONAL: pg_trgm (pencarian ILIKE). DDL tetap valid bila tidak tersedia.
DO $do_trgm$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN
    RAISE WARNING 'pg_trgm tidak aktif; pencarian ILIKE memakai seq scan';
END
$do_trgm$;

COMMIT;


-- ============================================================================
-- 2. PLATFORM / IDENTITY
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id               UUID          NOT NULL DEFAULT gen_random_uuid(),
    username                VARCHAR(64)   NOT NULL,
    email                   VARCHAR(255),
    phone                   VARCHAR(32),
    password_hash           TEXT          NOT NULL,
    full_name               VARCHAR(160)  NOT NULL,
    user_role               VARCHAR(24)   NOT NULL DEFAULT 'customer',
    staff_role_code         VARCHAR(48),
    is_active               BOOLEAN       NOT NULL DEFAULT TRUE,
    is_email_verified       BOOLEAN       NOT NULL DEFAULT FALSE,
    is_phone_verified       BOOLEAN       NOT NULL DEFAULT FALSE,
    failed_login_count      SMALLINT      NOT NULL DEFAULT 0,
    locked_until            TIMESTAMPTZ,
    last_login_at           TIMESTAMPTZ,
    last_password_change_at TIMESTAMPTZ,
    mfa_secret_encrypted    TEXT,
    record_version          BIGINT        NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
    deleted_at              TIMESTAMPTZ,

    CONSTRAINT users_username_format_chk CHECK (username ~ '^[A-Za-z0-9._-]{3,64}$'),
    CONSTRAINT users_role_chk CHECK (user_role IN ('staff', 'customer', 'agent')),
    CONSTRAINT users_email_lower_chk CHECK (email IS NULL OR email = lower(email)),
    CONSTRAINT users_phone_format_chk CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{8,15}$'),
    CONSTRAINT users_staff_role_required_chk
        CHECK (user_role <> 'staff' OR staff_role_code IS NOT NULL)
);

COMMENT ON COLUMN users.public_id IS 'UUID publik untuk API/URL; PK BIGINT tetap internal.';
COMMENT ON COLUMN users.staff_role_code IS 'Soft FK ke roles.kode. NULL untuk customer/agent.';
COMMENT ON COLUMN users.record_version IS 'Optimistic locking: UPDATE ... WHERE id=$1 AND record_version=$2.';

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_lower
    ON users (lower(email)) WHERE email IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_public_id ON users (public_id);
CREATE INDEX IF NOT EXISTS ix_users_phone ON users (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_users_role_active
    ON users (user_role) WHERE deleted_at IS NULL AND is_active;


CREATE TABLE IF NOT EXISTS roles (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode             VARCHAR(48)   NOT NULL,
    nama             VARCHAR(120)  NOT NULL,
    scope            VARCHAR(16)   NOT NULL,
    permissions_json JSONB         NOT NULL DEFAULT '[]'::jsonb,
    is_system        BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT roles_kode_format_chk CHECK (kode ~ '^[a-z][a-z0-9_]*$'),
    CONSTRAINT roles_scope_chk CHECK (scope IN ('staff', 'agent', 'customer', 'system')),
    CONSTRAINT roles_permissions_array_chk CHECK (jsonb_typeof(permissions_json) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_roles_kode ON roles (kode);

COMMENT ON COLUMN roles.permissions_json IS
  'Array permission, contoh ["invoice:read","network:reload"]. Divalidasi di service layer.';


CREATE TABLE IF NOT EXISTS role_permissions (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    role_kode       VARCHAR(48)  NOT NULL,
    permission_kode VARCHAR(96)  NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT role_permissions_fk_role
        FOREIGN KEY (role_kode) REFERENCES roles (kode)
        ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT role_permissions_format_chk
        CHECK (permission_kode ~ '^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_role_permissions_role_perm
    ON role_permissions (role_kode, permission_kode);
CREATE INDEX IF NOT EXISTS ix_role_permissions_perm ON role_permissions (permission_kode);


CREATE TABLE IF NOT EXISTS refresh_tokens (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id          BIGINT        NOT NULL,
    token_hash       CHAR(64)      NOT NULL,
    device_label     VARCHAR(160),
    client_ip        INET,
    user_agent       TEXT,
    expires_at       TIMESTAMPTZ   NOT NULL,
    revoked_at       TIMESTAMPTZ,
    replaced_by_hash CHAR(64),
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT refresh_tokens_fk_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT refresh_tokens_expiry_chk CHECK (expires_at > created_at),
    CONSTRAINT refresh_tokens_hash_format_chk CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_refresh_tokens_hash ON refresh_tokens (token_hash);
CREATE INDEX IF NOT EXISTS ix_refresh_tokens_user_active
    ON refresh_tokens (user_id) WHERE revoked_at IS NULL;


CREATE TABLE IF NOT EXISTS audit_logs (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_id BIGINT,
    actor_kind    VARCHAR(16)  NOT NULL DEFAULT 'system',
    action        VARCHAR(96)  NOT NULL,
    entity        VARCHAR(64)  NOT NULL,
    entity_id     BIGINT,
    request_id    VARCHAR(64),
    client_ip     INET,
    before_json   JSONB,
    after_json    JSONB,
    occurred_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT audit_logs_fk_actor
        FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT audit_logs_actor_kind_chk
        CHECK (actor_kind IN ('staff', 'customer', 'agent', 'system', 'webhook', 'worker')),
    CONSTRAINT audit_logs_action_format_chk
        CHECK (action ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$')
);

CREATE INDEX IF NOT EXISTS ix_audit_logs_entity ON audit_logs (entity, entity_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_audit_logs_occurred_at ON audit_logs (occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_audit_logs_actor ON audit_logs (actor_user_id, occurred_at DESC);


-- ============================================================================
-- 3. REFERENSI (plan layanan, payment channel, router, OLT, metode isolir)
-- ============================================================================

CREATE TABLE IF NOT EXISTS service_plans (
    id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                     VARCHAR(32)    NOT NULL,
    nama                     VARCHAR(120)   NOT NULL,
    service_type             VARCHAR(16)    NOT NULL,
    speed_down_kbps          INTEGER        NOT NULL,
    speed_up_kbps            INTEGER        NOT NULL,
    mikrotik_profile_name    VARCHAR(48)    NOT NULL,
    boost_up_profile_name    VARCHAR(48),
    fup_down_profile_name    VARCHAR(48),
    monthly_price_idr        BIGINT         NOT NULL,
    installation_fee_idr     BIGINT         NOT NULL DEFAULT 0,
    tax_rate_percent         NUMERIC(5,2)   NOT NULL DEFAULT 11.00,
    proration_policy         VARCHAR(24)    NOT NULL DEFAULT 'daily_actual',
    min_proration_days       SMALLINT       NOT NULL DEFAULT 0,
    quota_gb_monthly         INTEGER,
    fup_policy               VARCHAR(24)    NOT NULL DEFAULT 'none',
    commission_onetime_idr   BIGINT         NOT NULL DEFAULT 0,
    commission_recurring_idr BIGINT         NOT NULL DEFAULT 0,
    rw_net_share_idr         BIGINT         NOT NULL DEFAULT 0,
    billing_cycle_anchor     VARCHAR(24)    NOT NULL DEFAULT 'subscription_date',
    is_active                BOOLEAN        NOT NULL DEFAULT TRUE,
    sort_order               SMALLINT       NOT NULL DEFAULT 0,
    effective_from           DATE           NOT NULL DEFAULT CURRENT_DATE,
    effective_until          DATE,
    attributes_json          JSONB          NOT NULL DEFAULT '{}'::jsonb,
    record_version           BIGINT         NOT NULL DEFAULT 0,
    created_at               TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at               TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT service_plans_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT service_plans_type_chk CHECK (service_type IN ('pppoe', 'hotspot', 'static')),
    CONSTRAINT service_plans_speed_chk
        CHECK (speed_down_kbps > 0 AND speed_up_kbps > 0 AND speed_up_kbps <= speed_down_kbps),
    CONSTRAINT service_plans_price_chk
        CHECK (monthly_price_idr >= 0 AND installation_fee_idr >= 0
               AND commission_onetime_idr >= 0 AND commission_recurring_idr >= 0
               AND rw_net_share_idr >= 0),
    CONSTRAINT service_plans_tax_chk CHECK (tax_rate_percent BETWEEN 0 AND 100),
    CONSTRAINT service_plans_proration_chk
        CHECK (proration_policy IN ('daily_actual', 'daily_thirty', 'fixed_half', 'none')),
    CONSTRAINT service_plans_min_proration_chk
        CHECK (min_proration_days BETWEEN 0 AND 30),
    CONSTRAINT service_plans_fup_policy_chk
        CHECK (fup_policy IN ('none', 'throttle', 'suspend', 'quota_reset')),
    CONSTRAINT service_plans_anchor_chk
        CHECK (billing_cycle_anchor IN ('subscription_date', 'calendar_month', 'fixed_day')),
    CONSTRAINT service_plans_effective_range_chk
        CHECK (effective_until IS NULL OR effective_until > effective_from),
    CONSTRAINT service_plans_attributes_object_chk CHECK (jsonb_typeof(attributes_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_service_plans_kode ON service_plans (kode);
CREATE INDEX IF NOT EXISTS ix_service_plans_active_type
    ON service_plans (service_type, sort_order) WHERE is_active;

COMMENT ON COLUMN service_plans.quota_gb_monthly IS
  'Basis perhitungan data_usage_daily untuk FUP. NULL = tanpa FUP.';
COMMENT ON COLUMN service_plans.commission_onetime_idr IS
  'Komisi base agen pada instalasi baru (dipecah ke komisi agen & komisi RW).';
COMMENT ON COLUMN service_plans.mikrotik_profile_name IS
  'Nama profile di RouterOS. TIDAK dibuat oleh backend; harus sudah ada.';


-- ---------------------------------------------------------------------------
-- 3b. ROUTER (MikroTik) & PAYMENT CHANNEL & METODE ISOLIR
--     Harus dibuat SEBELUM customers (FK network_router_id).
-- ---------------------------------------------------------------------------
BEGIN;

SET LOCAL TIME ZONE 'UTC';

CREATE TABLE IF NOT EXISTS network_routers (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                  VARCHAR(48)    NOT NULL,
    nama                  VARCHAR(120)   NOT NULL,
    router_role           VARCHAR(16)    NOT NULL DEFAULT 'bng',
    host                  VARCHAR(160)   NOT NULL,
    api_port              INTEGER        NOT NULL DEFAULT 8728,
    api_ssl_port          INTEGER        NOT NULL DEFAULT 8729,
    use_tls               BOOLEAN        NOT NULL DEFAULT TRUE,
    api_username          VARCHAR(64)    NOT NULL,
    -- NAMA environment variable, bukan password.
    api_password_ref      VARCHAR(96)    NOT NULL,
    model                 VARCHAR(48),
    ros_version           VARCHAR(24),
    -- Token bucket PER ROUTER; dibaca worker sebelum enqueue job.
    rate_limit_per_sec    SMALLINT       NOT NULL DEFAULT 5,
    max_concurrent_jobs   SMALLINT       NOT NULL DEFAULT 1,
    min_write_interval_ms INTEGER        NOT NULL DEFAULT 250,
    api_conn_timeout_ms   INTEGER        NOT NULL DEFAULT 8000,
    is_master             BOOLEAN        NOT NULL DEFAULT FALSE,
    is_active             BOOLEAN        NOT NULL DEFAULT TRUE,
    last_seen_at          TIMESTAMPTZ,
    last_cpu_load_pct     SMALLINT,
    health_status         VARCHAR(16)    NOT NULL DEFAULT 'unknown',
    record_version        BIGINT         NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT network_routers_kode_format_chk CHECK (kode ~ '^[a-z0-9][a-z0-9_-]{1,47}$'),
    CONSTRAINT network_routers_role_chk CHECK (router_role IN ('core', 'bng', 'aggregation')),
    CONSTRAINT network_routers_api_port_chk CHECK (api_port BETWEEN 1 AND 65535),
    CONSTRAINT network_routers_api_ssl_port_chk CHECK (api_ssl_port BETWEEN 1 AND 65535),
    CONSTRAINT network_routers_rate_chk
        CHECK (rate_limit_per_sec BETWEEN 1 AND 200
               AND max_concurrent_jobs BETWEEN 1 AND 32
               AND min_write_interval_ms BETWEEN 0 AND 60000),
    CONSTRAINT network_routers_timeout_chk
        CHECK (api_conn_timeout_ms BETWEEN 1000 AND 120000),
    CONSTRAINT network_routers_cpu_pct_chk
        CHECK (last_cpu_load_pct IS NULL OR last_cpu_load_pct BETWEEN 0 AND 100),
    CONSTRAINT network_routers_health_chk
        CHECK (health_status IN ('unknown', 'healthy', 'degraded', 'unreachable')),
    CONSTRAINT network_routers_password_ref_chk
        CHECK (api_password_ref ~ '^[A-Za-z_][A-Za-z0-9_]*$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_network_routers_kode ON network_routers (kode);
CREATE UNIQUE INDEX IF NOT EXISTS ux_network_routers_single_master
    ON network_routers (is_master) WHERE is_master;

COMMENT ON COLUMN network_routers.api_password_ref IS
  'NAMA environment variable, contoh "MIKROTIK_CORE_PASSWORD". Bukan plaintext.';
COMMENT ON COLUMN network_routers.max_concurrent_jobs IS
  'Satu job BullMQ = satu sesi RouterOS API. Jangan >2 untuk router enterprise.';


CREATE TABLE IF NOT EXISTS payment_channels (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                 VARCHAR(32)    NOT NULL,
    nama                 VARCHAR(120)   NOT NULL,
    provider             VARCHAR(32)    NOT NULL,
    channel_kind         VARCHAR(24)    NOT NULL,
    admin_fee_idr        BIGINT         NOT NULL DEFAULT 0,
    is_active            BOOLEAN        NOT NULL DEFAULT TRUE,
    provider_config_json JSONB          NOT NULL DEFAULT '{}'::jsonb,
    sort_order           SMALLINT       NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT payment_channels_kode_format_chk CHECK (kode ~ '^[A-Za-z0-9_-]{2,32}$'),
    CONSTRAINT payment_channels_provider_chk
        CHECK (provider IN ('midtrans', 'moota', 'cekmutasi',
                            'manual_cash', 'manual_bank', 'agent_wallet')),
    CONSTRAINT payment_channels_kind_chk
        CHECK (channel_kind IN ('virtual_account', 'bank_transfer', 'ewallet',
                                'qris', 'cash', 'wallet')),
    CONSTRAINT payment_channels_fee_chk CHECK (admin_fee_idr >= 0),
    CONSTRAINT payment_channels_config_object_chk
        CHECK (jsonb_typeof(provider_config_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_channels_kode ON payment_channels (kode);
CREATE INDEX IF NOT EXISTS ix_payment_channels_provider_active
    ON payment_channels (provider) WHERE is_active;

COMMENT ON COLUMN payment_channels.provider_config_json IS
  'Config non-rahasia (merchant id, kode bank). API key/secret HANYA di env/secret store.';


CREATE TABLE IF NOT EXISTS isolation_methods (
    id                         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                       VARCHAR(32)   NOT NULL,
    nama                       VARCHAR(120)  NOT NULL,
    mekanisme                  VARCHAR(24)   NOT NULL,
    isolir_profile_name        VARCHAR(48),
    isolir_ip_pool_name        VARCHAR(48),
    isolir_walled_garden_json  JSONB         NOT NULL DEFAULT '[]'::jsonb,
    walled_garden_duration_sec INTEGER       NOT NULL DEFAULT 86400,
    is_active                  BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at                 TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT isolation_methods_kode_format_chk CHECK (kode ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$'),
    CONSTRAINT isolation_methods_mekanisme_chk
        CHECK (mekanisme IN ('pppoe_profile', 'thread_tarpit', 'nic', 'firewall_redirect')),
    CONSTRAINT isolation_methods_walled_garden_array_chk
        CHECK (jsonb_typeof(isolir_walled_garden_json) = 'array'),
    CONSTRAINT isolation_methods_profile_chk
        CHECK (mekanisme <> 'pppoe_profile' OR isolir_profile_name IS NOT NULL),
    CONSTRAINT isolation_methods_duration_chk
        CHECK (walled_garden_duration_sec BETWEEN 60 AND 604800)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_isolation_methods_kode ON isolation_methods (kode);


-- ============================================================================
-- 4. CRM : agents, customers
-- ============================================================================

CREATE TABLE IF NOT EXISTS agents (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id             UUID          NOT NULL DEFAULT gen_random_uuid(),
    user_id               BIGINT        NOT NULL,
    kode_agen             VARCHAR(24)   NOT NULL,
    agent_type            VARCHAR(16)   NOT NULL DEFAULT 'reseller',
    nama_usaha            VARCHAR(160)  NOT NULL,
    nama_pemilik          VARCHAR(160)  NOT NULL,
    nik                   VARCHAR(24),
    npwp                  VARCHAR(24),
    alamat                TEXT,
    komisi_tipe           VARCHAR(16)   NOT NULL DEFAULT 'hybrid',
    komisi_onetime_idr    BIGINT        NOT NULL DEFAULT 0,
    komisi_recurring_idr  BIGINT        NOT NULL DEFAULT 0,
    commission_hold_days  SMALLINT      NOT NULL DEFAULT 7,
    status                VARCHAR(16)   NOT NULL DEFAULT 'active',
    parent_agent_id       BIGINT,
    owner_staff_user_id   BIGINT,
    is_active             BOOLEAN       NOT NULL DEFAULT TRUE,
    record_version        BIGINT        NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    deleted_at            TIMESTAMPTZ,

    CONSTRAINT agents_fk_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT agents_fk_parent
        FOREIGN KEY (parent_agent_id) REFERENCES agents (id) ON DELETE SET NULL,
    CONSTRAINT agents_fk_owner_staff
        FOREIGN KEY (owner_staff_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT agents_kode_format_chk CHECK (kode_agen ~ '^[A-Z0-9]{3,24}$'),
    CONSTRAINT agents_type_chk CHECK (agent_type IN ('reseller', 'rw_net', 'internal')),
    CONSTRAINT agents_komisi_tipe_chk
        CHECK (komisi_tipe IN ('one_time_only', 'recurring_only', 'hybrid')),
    CONSTRAINT agents_komisi_amount_chk
        CHECK (komisi_onetime_idr >= 0 AND komisi_recurring_idr >= 0),
    CONSTRAINT agents_hold_chk CHECK (commission_hold_days BETWEEN 0 AND 90),
    CONSTRAINT agents_status_chk CHECK (status IN ('active', 'suspended', 'terminated')),
    CONSTRAINT agents_no_self_parent_chk CHECK (parent_agent_id IS NULL OR parent_agent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_agents_kode_agen ON agents (kode_agen);
CREATE UNIQUE INDEX IF NOT EXISTS ux_agents_user_id ON agents (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_agents_public_id ON agents (public_id);
CREATE INDEX IF NOT EXISTS ix_agents_active ON agents (status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_agents_parent
    ON agents (parent_agent_id) WHERE parent_agent_id IS NOT NULL;

COMMENT ON COLUMN agents.kode_agen IS
  'Kode agen unik huruf besar/angka; dipakai pada self-registration.';
COMMENT ON COLUMN agents.commission_hold_days IS
  'Hari saldo komisi berada di held_balance_idr sebelum pindah ke available.';


CREATE TABLE IF NOT EXISTS customers (
    id                         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id                  UUID          NOT NULL DEFAULT gen_random_uuid(),
    customer_code              VARCHAR(20)   NOT NULL,
    user_id                    BIGINT,
    agent_id                   BIGINT,
    full_name                  VARCHAR(160)  NOT NULL,
    nik                        VARCHAR(24),
    phone                      VARCHAR(32)   NOT NULL,
    email                      VARCHAR(255),
    pppoe_username             VARCHAR(64),
    pppoe_password_encrypted   TEXT,
    hotspot_username           VARCHAR(64),
    service_type               VARCHAR(16)   NOT NULL DEFAULT 'pppoe',
    network_router_id          BIGINT,
    mac_address_locked         MACADDR,
    mac_address_last_seen      MACADDR,
    mac_locked_at              TIMESTAMPTZ,
    remote_address             INET,
    plan_id                    BIGINT,
    plan_monthly_price_idr     BIGINT        NOT NULL DEFAULT 0,
    subscription_start_date    DATE,
    subscription_end_date      DATE,
    billing_anchor_date        DATE,
    billing_cycle_day          SMALLINT,
    customer_status            VARCHAR(24)   NOT NULL DEFAULT 'pending',
    isolate_status             VARCHAR(24)   NOT NULL DEFAULT 'normal',
    isolated_at                TIMESTAMPTZ,
    isolation_method           VARCHAR(24),
    promise_to_pay_date        DATE,
    promise_to_pay_until       TIMESTAMPTZ,
    promise_to_pay_count       SMALLINT      NOT NULL DEFAULT 0,
    balance_idr                BIGINT        NOT NULL DEFAULT 0,
    last_rx_power_dbm          NUMERIC(6,2),
    last_tx_power_dbm          NUMERIC(6,2),
    last_optical_status        VARCHAR(24)   NOT NULL DEFAULT 'unknown',
    last_optical_polled_at     TIMESTAMPTZ,
    fup_status                 VARCHAR(16)   NOT NULL DEFAULT 'normal',
    fup_applied_at             TIMESTAMPTZ,
    boost_profile_name         VARCHAR(48),
    boost_until                TIMESTAMPTZ,
    address                    TEXT,
    kelurahan                  VARCHAR(120),
    kecamatan                  VARCHAR(120),
    kota                       VARCHAR(120),
    kode_pos                   VARCHAR(8),
    latitude                   NUMERIC(9,6),
    longitude                  NUMERIC(10,6),
    installed_by_technician_id BIGINT,
    install_date               DATE,
    router_serial_no           VARCHAR(64),
    notes                      TEXT,
    record_version             BIGINT        NOT NULL DEFAULT 0,
    created_at                 TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ   NOT NULL DEFAULT now(),
    deleted_at                 TIMESTAMPTZ,

    CONSTRAINT customers_fk_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT customers_fk_agent
        FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE SET NULL,
    CONSTRAINT customers_fk_plan
        FOREIGN KEY (plan_id) REFERENCES service_plans (id) ON DELETE RESTRICT,
    CONSTRAINT customers_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE SET NULL,
    CONSTRAINT customers_fk_technician
        FOREIGN KEY (installed_by_technician_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT customers_code_format_chk CHECK (customer_code ~ '^[A-Z0-9]{4,20}$'),
    CONSTRAINT customers_service_type_chk CHECK (service_type IN ('pppoe', 'hotspot', 'static')),
    CONSTRAINT customers_status_chk CHECK (customer_status IN
        ('pending', 'prospect', 'active', 'suspended', 'terminated', 'dismantled')),
    CONSTRAINT customers_isolate_status_chk
        CHECK (isolate_status IN ('normal', 'walled_garden', 'pppoe_profile', 'suspended')),
    CONSTRAINT customers_isolation_method_chk
        CHECK (isolation_method IS NULL OR isolation_method IN
        ('pppoe_profile', 'thread_tarpit', 'nic', 'firewall_redirect')),
    CONSTRAINT customers_fup_status_chk
        CHECK (fup_status IN ('normal', 'throttled', 'over_quota', 'suspended')),
    CONSTRAINT customers_optical_status_chk
        CHECK (last_optical_status IN ('unknown', 'ok', 'warning', 'critical', 'los', 'unreachable')),
    CONSTRAINT customers_cycle_day_chk
        CHECK (billing_cycle_day IS NULL OR billing_cycle_day BETWEEN 1 AND 31),
    CONSTRAINT customers_price_chk CHECK (plan_monthly_price_idr >= 0),
    CONSTRAINT customers_subscription_range_chk
        CHECK (subscription_end_date IS NULL OR subscription_start_date IS NULL
               OR subscription_end_date >= subscription_start_date),
    CONSTRAINT customers_promise_count_chk CHECK (promise_to_pay_count BETWEEN 0 AND 99),
    CONSTRAINT customers_promise_window_chk
        CHECK (promise_to_pay_until IS NULL OR promise_to_pay_date IS NOT NULL),
    CONSTRAINT customers_boost_window_chk
        CHECK (boost_until IS NULL OR boost_profile_name IS NOT NULL),
    CONSTRAINT customers_latlong_chk
        CHECK ((latitude IS NULL AND longitude IS NULL)
               OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)),
    CONSTRAINT customers_pppoe_username_required_chk
        CHECK (service_type <> 'pppoe' OR pppoe_username IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_customer_code ON customers (customer_code);
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_public_id ON customers (public_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_pppoe_username
    ON customers (lower(pppoe_username)) WHERE pppoe_username IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_hotspot_username
    ON customers (lower(hotspot_username)) WHERE hotspot_username IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_phone ON customers (phone) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_agent ON customers (agent_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_router_status
    ON customers (network_router_id, customer_status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_isolate
    ON customers (isolate_status, subscription_end_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_due_soon
    ON customers (subscription_end_date) WHERE customer_status = 'active' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_customers_promise
    ON customers (promise_to_pay_until)
    WHERE promise_to_pay_until IS NOT NULL AND customer_status = 'active';
CREATE INDEX IF NOT EXISTS ix_customers_boost ON customers (boost_until) WHERE boost_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_customers_rx_power
    ON customers (last_rx_power_dbm) WHERE last_optical_status IN ('warning', 'critical', 'los');
CREATE INDEX IF NOT EXISTS ix_customers_geo ON customers (latitude, longitude)
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND deleted_at IS NULL;

COMMENT ON COLUMN customers.mac_address_locked IS
  'MAC terikat sejak dial-up pertama (PPPoE MAC Binding).';
COMMENT ON COLUMN customers.balance_idr IS
  'Signed saldo: positif = deposit/overpay, negatif = tunggakan (carry-over).';
COMMENT ON COLUMN customers.billing_cycle_day IS
  'Tanggal tagih bulanan (1-31). NULL = ikut subscription_start_date.';


-- ============================================================================
-- 5. TOPOLOGI JARINGAN FISIK : POP -> ODC -> ODP (kapasitas port) -> ONT
--    "optical_points" pada requirement = ODP (optical distribution point).
-- ============================================================================

CREATE TABLE IF NOT EXISTS pops (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode             VARCHAR(32)  NOT NULL,
    nama             VARCHAR(120) NOT NULL,
    alamat           TEXT,
    latitude         NUMERIC(9,6),
    longitude        NUMERIC(10,6),
    uplink_capacity_gbps NUMERIC(6,2),
    is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT pops_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT pops_latlong_chk
        CHECK ((latitude IS NULL AND longitude IS NULL)
               OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)),
    CONSTRAINT pops_capacity_chk CHECK (uplink_capacity_gbps IS NULL OR uplink_capacity_gbps > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_pops_kode ON pops (kode);

COMMENT ON COLUMN pops.uplink_capacity_gbps IS
  'Kapasitas uplink POP ke core (CCR2004). NULL = tidak diketahui.';


CREATE TABLE IF NOT EXISTS odcs (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    pop_id               BIGINT        NOT NULL,
    kode                 VARCHAR(32)   NOT NULL,
    nama                 VARCHAR(120)  NOT NULL,
    odc_type             VARCHAR(24)   NOT NULL DEFAULT 'passive',
    splitter_ratio       VARCHAR(16),
    splitter_qty         SMALLINT      NOT NULL DEFAULT 1,
    total_ports          SMALLINT      NOT NULL,
    used_ports           SMALLINT      NOT NULL DEFAULT 0,
    latitude             NUMERIC(9,6),
    longitude            NUMERIC(10,6),
    -- kabel feeder: jarak ke POP (meter)
    feeder_distance_m    NUMERIC(10,2),
    fiber_cores          SMALLINT,
    olt_id               BIGINT,
    is_active            BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT odcs_fk_pop
        FOREIGN KEY (pop_id) REFERENCES pops (id) ON DELETE RESTRICT,
    CONSTRAINT odcs_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT odcs_type_chk CHECK (odc_type IN ('passive', 'active')),
    CONSTRAINT odcs_splitter_ratio_chk
        CHECK (splitter_ratio IS NULL OR splitter_ratio ~ '^[0-9]{1,3}:[0-9]{1,3}$'),
    CONSTRAINT odcs_ports_chk
        CHECK (total_ports BETWEEN 1 AND 512 AND used_ports BETWEEN 0 AND total_ports),
    CONSTRAINT odcs_splitter_qty_chk CHECK (splitter_qty BETWEEN 1 AND 64),
    CONSTRAINT odcs_distance_chk
        CHECK (feeder_distance_m IS NULL OR feeder_distance_m >= 0),
    CONSTRAINT odcs_latlong_chk
        CHECK ((latitude IS NULL AND longitude IS NULL)
               OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_odcs_kode ON odcs (kode);
CREATE INDEX IF NOT EXISTS ix_odcs_pop ON odcs (pop_id) WHERE is_active;

COMMENT ON COLUMN odcs.used_ports IS
  'Counter port terpakai. Di-update DALAM TRANSAKSI yang sama dengan aktivasi ODP (row lock).';


CREATE TABLE IF NOT EXISTS olts (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    pop_id               BIGINT         NOT NULL,
    kode                 VARCHAR(48)    NOT NULL,
    nama                 VARCHAR(120)   NOT NULL,
    vendor               VARCHAR(24)    NOT NULL,
    model                VARCHAR(64),
    mgmt_host            VARCHAR(160)   NOT NULL,
    snmp_port            INTEGER        NOT NULL DEFAULT 161,
    snmp_version         VARCHAR(8)     NOT NULL DEFAULT 'v2c',
    snmp_community_ref   VARCHAR(96),
    snmp_v3_username_ref VARCHAR(96),
    snmp_v3_auth_ref     VARCHAR(96),
    snmp_v3_priv_ref     VARCHAR(96),
    ssh_port             INTEGER        NOT NULL DEFAULT 22,
    ssh_username         VARCHAR(64),
    ssh_password_ref     VARCHAR(96),
    snmp_max_repetitions SMALLINT       NOT NULL DEFAULT 20,
    poll_interval_sec    INTEGER        NOT NULL DEFAULT 900,
    total_pon_ports      SMALLINT       NOT NULL,
    is_active            BOOLEAN        NOT NULL DEFAULT TRUE,
    last_polled_at       TIMESTAMPTZ,
    health_status        VARCHAR(16)    NOT NULL DEFAULT 'unknown',
    record_version       BIGINT         NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT olts_fk_pop
        FOREIGN KEY (pop_id) REFERENCES pops (id) ON DELETE RESTRICT,
    CONSTRAINT olts_kode_format_chk CHECK (kode ~ '^[a-z0-9][a-z0-9_-]{1,47}$'),
    CONSTRAINT olts_vendor_chk
        CHECK (vendor IN ('cdata', 'vsol', 'zte', 'huawei', 'fiberhome', 'other')),
    CONSTRAINT olts_snmp_port_chk CHECK (snmp_port BETWEEN 1 AND 65535),
    CONSTRAINT olts_ssh_port_chk CHECK (ssh_port BETWEEN 1 AND 65535),
    CONSTRAINT olts_snmp_version_chk CHECK (snmp_version IN ('v1', 'v2c', 'v3')),
    CONSTRAINT olts_snmp_target_chk
        CHECK (snmp_v3_username_ref IS NOT NULL OR snmp_community_ref IS NOT NULL),
    CONSTRAINT olts_snmp_v3_chk
        CHECK (snmp_version <> 'v3' OR (snmp_v3_username_ref IS NOT NULL AND snmp_v3_auth_ref IS NOT NULL)),
    CONSTRAINT olts_repeat_chk CHECK (snmp_max_repetitions BETWEEN 1 AND 100),
    CONSTRAINT olts_interval_chk CHECK (poll_interval_sec BETWEEN 60 AND 86400),
    CONSTRAINT olts_pon_chk CHECK (total_pon_ports BETWEEN 1 AND 256),
    CONSTRAINT olts_health_chk
        CHECK (health_status IN ('unknown', 'healthy', 'degraded', 'unreachable'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_olts_kode ON olts (kode);
CREATE INDEX IF NOT EXISTS ix_olts_pop_active ON olts (pop_id) WHERE is_active;

COMMENT ON COLUMN olts.snmp_community_ref IS
  'NAMA environment variable, bukan community string plaintext.';
COMMENT ON COLUMN olts.snmp_max_repetitions IS
  'GetBulk max-repetitions; turunkan bila OLT melambat saat polling.';


-- Port PON pada OLT (PON 0/1 .. PON 0/N). Satu port PON = feeder ke satu ODC.
CREATE TABLE IF NOT EXISTS olt_ports (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    olt_id           BIGINT        NOT NULL,
    pon_index        SMALLINT      NOT NULL,
    olt_port_name    VARCHAR(24)   NOT NULL,
    pon_type         VARCHAR(16)   NOT NULL DEFAULT 'gpon',
    max_ont_capacity SMALLINT      NOT NULL DEFAULT 128,
    is_active        BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT olt_ports_fk_olt
        FOREIGN KEY (olt_id) REFERENCES olts (id) ON DELETE CASCADE,
    CONSTRAINT olt_ports_index_chk CHECK (pon_index BETWEEN 0 AND 255),
    CONSTRAINT olt_ports_name_format_chk
        CHECK (olt_port_name ~ '^[A-Za-z0-9/:._-]{1,24}$'),
    CONSTRAINT olt_ports_type_chk CHECK (pon_type IN ('gpon', 'epon', 'xgpon')),
    CONSTRAINT olt_ports_capacity_chk CHECK (max_ont_capacity BETWEEN 1 AND 1024)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_olt_ports_olt_index ON olt_ports (olt_id, pon_index);
CREATE UNIQUE INDEX IF NOT EXISTS ux_olt_ports_olt_name ON olt_ports (olt_id, olt_port_name);


-- ODP (optical distribution point) = "optical_points" pada requirement.
-- KAPASITAS PORT adalah aturan bisnis kunci self-registration.
CREATE TABLE IF NOT EXISTS optical_points (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                  VARCHAR(32)   NOT NULL,
    nama                  VARCHAR(120)  NOT NULL,
    point_type            VARCHAR(16)   NOT NULL DEFAULT 'odp',
    odc_id                BIGINT,
    olt_id                BIGINT,
    olt_port_id           BIGINT,
    -- KAPASITAS: total port fisik & counter terpakai/reserved.
    port_capacity         SMALLINT      NOT NULL,
    port_used             SMALLINT      NOT NULL DEFAULT 0,
    port_reserved         SMALLINT      NOT NULL DEFAULT 0,
    splitter_type         VARCHAR(16),
    splitter_ratio        VARCHAR(16),
    status                VARCHAR(20)   NOT NULL DEFAULT 'active',
    latitude              NUMERIC(9,6),
    longitude             NUMERIC(10,6),
    alamat                TEXT,
    kelurahan             VARCHAR(120),
    kecamatan             VARCHAR(120),
    kota                  VARCHAR(120),
    -- kabel distribusi: jarak ODC -> ODP (meter)
    distribution_distance_m NUMERIC(10,2),
    allow_new_registration BOOLEAN      NOT NULL DEFAULT TRUE,
    notes                 TEXT,
    record_version        BIGINT        NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT optical_points_fk_odc
        FOREIGN KEY (odc_id) REFERENCES odcs (id) ON DELETE SET NULL,
    CONSTRAINT optical_points_fk_olt
        FOREIGN KEY (olt_id) REFERENCES olts (id) ON DELETE SET NULL,
    CONSTRAINT optical_points_fk_olt_port
        FOREIGN KEY (olt_port_id) REFERENCES olt_ports (id) ON DELETE SET NULL,
    CONSTRAINT optical_points_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT optical_points_type_chk CHECK (point_type IN ('odp', 'odc')),
    -- INVARIANT KAPASITAS: pemakaian + reservasi tidak boleh melebihi kapasitas.
    CONSTRAINT optical_points_capacity_chk
        CHECK (port_capacity BETWEEN 1 AND 128
               AND port_used >= 0 AND port_reserved >= 0
               AND port_used + port_reserved <= port_capacity),
    CONSTRAINT optical_points_splitter_type_chk
        CHECK (splitter_type IS NULL OR splitter_type IN ('1:2', '1:4', '1:8', '1:16', '1:32', '1:64')),
    CONSTRAINT optical_points_splitter_ratio_chk
        CHECK (splitter_ratio IS NULL OR splitter_ratio ~ '^[0-9]{1,3}:[0-9]{1,3}$'),
    CONSTRAINT optical_points_status_chk
        CHECK (status IN ('active', 'maintenance', 'full', 'planned', 'retired')),
    CONSTRAINT optical_points_distance_chk
        CHECK (distribution_distance_m IS NULL OR distribution_distance_m >= 0),
    CONSTRAINT optical_points_latlong_chk
        CHECK ((latitude IS NULL AND longitude IS NULL)
               OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_optical_points_kode ON optical_points (kode);
CREATE INDEX IF NOT EXISTS ix_optical_points_odc ON optical_points (odc_id);
CREATE INDEX IF NOT EXISTS ix_optical_points_olt_port ON optical_points (olt_port_id);
-- Query "ODP terdekat yang masih ada port" untuk self-registration.
CREATE INDEX IF NOT EXISTS ix_optical_points_geo_available
    ON optical_points (latitude, longitude)
    WHERE allow_new_registration AND status = 'active' AND port_used < port_capacity;
CREATE INDEX IF NOT EXISTS ix_optical_points_full ON optical_points (kode)
    WHERE port_used + port_reserved >= port_capacity;

COMMENT ON COLUMN optical_points.port_capacity IS
  'Jumlah port fisik ODP (2/4/8/16). Batas keras self-registration.';
COMMENT ON COLUMN optical_points.port_reserved IS
  'Port di-hold untuk lead yang masih menunggu instalasi; dilepas saat instalasi gagal/batal.';


-- ---------------------------------------------------------------------------
-- OPTIONAL: kolom geometri PostGIS (turunan). Sumber kebenaran tetap
-- latitude/longitude NUMERIC. Dibuat hanya bila PostGIS terpasang.
-- ---------------------------------------------------------------------------
DO $do_geom$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    BEGIN
      ALTER TABLE pops ADD COLUMN IF NOT EXISTS geom geometry(Point, 4326);
      ALTER TABLE odcs ADD COLUMN IF NOT EXISTS geom geometry(Point, 4326);
      ALTER TABLE optical_points ADD COLUMN IF NOT EXISTS geom geometry(Point, 4326);
      ALTER TABLE customers ADD COLUMN IF NOT EXISTS geom geometry(Point, 4326);

      EXECUTE 'CREATE INDEX IF NOT EXISTS ix_optical_points_geom ON optical_points USING gist (geom)';
      EXECUTE 'CREATE INDEX IF NOT EXISTS ix_customers_geom ON customers USING gist (geom)';

      RAISE NOTICE 'PostGIS geometry columns aktif (turunan; sumber kebenaran = lat/long numeric)';
    EXCEPTION
      WHEN duplicate_column OR feature_not_supported THEN
        RAISE NOTICE 'geom sudah ada atau tipe Point tidak didukung';
    END;
  ELSE
    RAISE NOTICE 'PostGIS tidak terpasang: skip kolom geom. Gunakan Haversine SQL.';
  END IF;
END
$do_geom$;


-- Zona coverage ODP untuk penugasan teknisi berbasis radius (multi-teknisi).
CREATE TABLE IF NOT EXISTS technician_zones (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode                   VARCHAR(32)   NOT NULL,
    nama                   VARCHAR(120)  NOT NULL,
    optical_point_id       BIGINT,
    radius_m               INTEGER,
    assigned_technician_id BIGINT,
    is_active              BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT technician_zones_fk_odp
        FOREIGN KEY (optical_point_id) REFERENCES optical_points (id) ON DELETE CASCADE,
    CONSTRAINT technician_zones_fk_technician
        FOREIGN KEY (assigned_technician_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT technician_zones_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT technician_zones_radius_chk
        CHECK (radius_m IS NULL OR radius_m BETWEEN 10 AND 50000)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_technician_zones_kode ON technician_zones (kode);
CREATE UNIQUE INDEX IF NOT EXISTS ux_technician_zones_odp_tech
    ON technician_zones (optical_point_id, assigned_technician_id)
    WHERE optical_point_id IS NOT NULL AND assigned_technician_id IS NOT NULL;


-- ============================================================================
-- 6. INVENTORY PERANGKAT & CONSUMABLE (LEDGER + MOVEMENT)
-- ============================================================================

CREATE TABLE IF NOT EXISTS inventory_action_types (
    id            SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode          VARCHAR(32)  NOT NULL,
    keterangan    VARCHAR(160) NOT NULL,
    affects_stock BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT inventory_action_types_kode_format_chk CHECK (kode ~ '^[A-Z_]{3,32}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_inventory_action_types_kode
    ON inventory_action_types (kode);


CREATE TABLE IF NOT EXISTS consumables (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode          VARCHAR(32)   NOT NULL,
    nama          VARCHAR(120)  NOT NULL,
    kategori      VARCHAR(24)   NOT NULL,
    satuan        VARCHAR(16)   NOT NULL,
    unit_cost_idr BIGINT        NOT NULL DEFAULT 0,
    stok_minimum  INTEGER       NOT NULL DEFAULT 0,
    is_active     BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT consumables_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
    CONSTRAINT consumables_kategori_chk
        CHECK (kategori IN ('kabel', 'fast_connector', 'splitter',
                            'patchcord', 'clamp', 'ont', 'router', 'lainnya')),
    CONSTRAINT consumables_unit_cost_chk CHECK (unit_cost_idr >= 0),
    CONSTRAINT consumables_min_stok_chk CHECK (stok_minimum >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_consumables_kode ON consumables (kode);
CREATE INDEX IF NOT EXISTS ix_consumables_kategori ON consumables (kategori) WHERE is_active;


CREATE TABLE IF NOT EXISTS device_categories (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode            VARCHAR(24)  NOT NULL,
    nama            VARCHAR(80)  NOT NULL,
    requires_serial BOOLEAN      NOT NULL DEFAULT FALSE,
    requires_mac    BOOLEAN      NOT NULL DEFAULT FALSE,
    is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT device_categories_kode_format_chk CHECK (kode ~ '^[A-Z_]{3,24}$'),
    CONSTRAINT device_categories_track_chk CHECK (requires_serial OR requires_mac)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_device_categories_kode ON device_categories (kode);


CREATE TABLE IF NOT EXISTS warehouses (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode        VARCHAR(24)  NOT NULL,
    nama        VARCHAR(120) NOT NULL,
    alamat      TEXT,
    pic_user_id BIGINT,
    is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT warehouses_fk_pic
        FOREIGN KEY (pic_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT warehouses_kode_format_chk CHECK (kode ~ '^[A-Z0-9][A-Z0-9_-]{1,23}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_warehouses_kode ON warehouses (kode);


CREATE TABLE IF NOT EXISTS device_inventory (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_category_id     BIGINT        NOT NULL,
    device_serial_number   VARCHAR(64)   NOT NULL,
    device_mac_address     MACADDR,
    device_label           VARCHAR(64),
    device_status          VARCHAR(24)   NOT NULL DEFAULT 'in_stock',
    warehouse_id           BIGINT,
    held_by_user_id        BIGINT,
    assigned_customer_id   BIGINT,
    optical_point_id       BIGINT,
    olt_id                 BIGINT,
    olt_port_id            BIGINT,
    ont_index              INTEGER,
    vendor                 VARCHAR(32),
    model                  VARCHAR(64),
    firmware_version       VARCHAR(48),
    last_rx_power_dbm      NUMERIC(6,2),
    last_tx_power_dbm      NUMERIC(6,2),
    last_optical_status    VARCHAR(24)   NOT NULL DEFAULT 'unknown',
    last_optical_polled_at TIMESTAMPTZ,
    condition_status       VARCHAR(16)   NOT NULL DEFAULT 'good',
    is_faulty              BOOLEAN       NOT NULL DEFAULT FALSE,
    warranty_expires_on    DATE,
    purchase_date          DATE,
    purchase_price_idr     BIGINT        NOT NULL DEFAULT 0,
    notes                  TEXT,
    record_version         BIGINT        NOT NULL DEFAULT 0,
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
    deleted_at             TIMESTAMPTZ,

    CONSTRAINT device_inventory_fk_category
        FOREIGN KEY (device_category_id) REFERENCES device_categories (id) ON DELETE RESTRICT,
    CONSTRAINT device_inventory_fk_warehouse
        FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_fk_user
        FOREIGN KEY (held_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_fk_customer
        FOREIGN KEY (assigned_customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_fk_odp
        FOREIGN KEY (optical_point_id) REFERENCES optical_points (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_fk_olt
        FOREIGN KEY (olt_id) REFERENCES olts (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_fk_olt_port
        FOREIGN KEY (olt_port_id) REFERENCES olt_ports (id) ON DELETE SET NULL,
    CONSTRAINT device_inventory_serial_chk CHECK (btrim(device_serial_number) <> ''),
    CONSTRAINT device_inventory_status_chk CHECK (device_status IN
        ('in_stock', 'in_transit', 'with_technician', 'installed', 'returned',
         'retired', 'lost')),
    CONSTRAINT device_inventory_condition_chk
        CHECK (condition_status IN ('good', 'damaged', 'must_repair', 'dead')),
    CONSTRAINT device_inventory_optical_status_chk
        CHECK (last_optical_status IN ('unknown', 'ok', 'warning', 'critical', 'los', 'unreachable')),
    CONSTRAINT device_inventory_ont_index_chk
        CHECK (ont_index IS NULL OR ont_index BETWEEN 0 AND 255),
    CONSTRAINT device_inventory_price_chk CHECK (purchase_price_idr >= 0),
    CONSTRAINT device_inventory_assignment_chk
        CHECK (device_status <> 'installed' OR assigned_customer_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_device_inventory_serial
    ON device_inventory (upper(device_serial_number)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_device_inventory_mac
    ON device_inventory (device_mac_address)
    WHERE device_mac_address IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_device_inventory_pon_slot
    ON device_inventory (olt_port_id, ont_index)
    WHERE olt_port_id IS NOT NULL AND ont_index IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_device_inventory_status
    ON device_inventory (device_status, warehouse_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_device_inventory_customer
    ON device_inventory (assigned_customer_id) WHERE assigned_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_device_inventory_held
    ON device_inventory (held_by_user_id) WHERE held_by_user_id IS NOT NULL;

COMMENT ON COLUMN device_inventory.device_status IS
  'Lifecycle: in_stock(gudang) -> in_transit -> with_technician -> installed -> returned -> retired.';
COMMENT ON COLUMN device_inventory.held_by_user_id IS
  'Teknisi/gudang yang sedang memegang perangkat (transfer custody).';


-- Ledger pergerakan perangkat: SIAPA -> KE SIAPA, kapan, kenapa.
-- Append-only: tidak ada UPDATE/DELETE (lihat .clinerules).
CREATE TABLE IF NOT EXISTS device_movements (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id         BIGINT         NOT NULL,
    action_type_id    SMALLINT       NOT NULL,
    from_status       VARCHAR(24),
    to_status         VARCHAR(24)    NOT NULL,
    from_warehouse_id BIGINT,
    to_warehouse_id   BIGINT,
    from_user_id      BIGINT,
    to_user_id        BIGINT,
    ticket_id         BIGINT,
    reference_no      VARCHAR(64),
    notes             TEXT,
    performed_by      BIGINT,
    occurred_at       TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT device_movements_fk_device
        FOREIGN KEY (device_id) REFERENCES device_inventory (id) ON DELETE CASCADE,
    CONSTRAINT device_movements_fk_action
        FOREIGN KEY (action_type_id) REFERENCES inventory_action_types (id) ON DELETE RESTRICT,
    CONSTRAINT device_movements_fk_from_wh
        FOREIGN KEY (from_warehouse_id) REFERENCES warehouses (id) ON DELETE SET NULL,
    CONSTRAINT device_movements_fk_to_wh
        FOREIGN KEY (to_warehouse_id) REFERENCES warehouses (id) ON DELETE SET NULL,
    CONSTRAINT device_movements_fk_from_user
        FOREIGN KEY (from_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT device_movements_fk_to_user
        FOREIGN KEY (to_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT device_movements_fk_performed
        FOREIGN KEY (performed_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT device_movements_status_chk
        CHECK (from_status IS NULL OR from_status IN
        ('in_stock', 'in_transit', 'with_technician', 'installed', 'returned', 'retired', 'lost')),
    CONSTRAINT device_movements_to_status_chk
        CHECK (to_status IN
        ('in_stock', 'in_transit', 'with_technician', 'installed', 'returned', 'retired', 'lost'))
);

CREATE INDEX IF NOT EXISTS ix_device_movements_device
    ON device_movements (device_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_device_movements_occurred
    ON device_movements (occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_device_movements_to_user
    ON device_movements (to_user_id, occurred_at DESC) WHERE to_user_id IS NOT NULL;


-- Ledger consumable (kabel, fast connector, splitter). stock_after_qty = running balance.
CREATE TABLE IF NOT EXISTS consumable_inventory (
    id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    consumable_id      BIGINT          NOT NULL,
    warehouse_id       BIGINT          NOT NULL,
    movement_type      VARCHAR(16)     NOT NULL,
    qty_change         INTEGER         NOT NULL,
    stock_after_qty    INTEGER         NOT NULL,
    unit_cost_idr      BIGINT          NOT NULL DEFAULT 0,
    ticket_id          BIGINT,
    reference_no       VARCHAR(64),
    notes              TEXT,
    performed_by       BIGINT,
    occurred_at        TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT consumable_inventory_fk_consumable
        FOREIGN KEY (consumable_id) REFERENCES consumables (id) ON DELETE RESTRICT,
    CONSTRAINT consumable_inventory_fk_warehouse
        FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) ON DELETE RESTRICT,
    CONSTRAINT consumable_inventory_fk_performed
        FOREIGN KEY (performed_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT consumable_inventory_type_chk
        CHECK (movement_type IN ('in', 'out', 'adjustment', 'transfer', 'damage')),
    CONSTRAINT consumable_inventory_qty_chk CHECK (qty_change <> 0),
    CONSTRAINT consumable_inventory_stock_chk CHECK (stock_after_qty >= 0),
    CONSTRAINT consumable_inventory_cost_chk CHECK (unit_cost_idr >= 0),
    -- 'in' menambah, 'out' mengurangi: mencegah ledger tidak konsisten.
    CONSTRAINT consumable_inventory_direction_chk
        CHECK ((movement_type = 'in' AND qty_change > 0)
            OR (movement_type = 'out' AND qty_change < 0)
            OR movement_type IN ('adjustment', 'transfer', 'damage'))
);

CREATE INDEX IF NOT EXISTS ix_consumable_inventory_item_wh_time
    ON consumable_inventory (consumable_id, warehouse_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_consumable_inventory_occurred
    ON consumable_inventory (occurred_at DESC);

COMMENT ON COLUMN consumable_inventory.stock_after_qty IS
  'Running balance SETELAH mutasi ini. Dihitung dalam transaksi yang sama (SELECT ... FOR UPDATE).';


-- ============================================================================
-- 7. BILLING : invoices, payments
--    invoices.parent_invoice_id = relasi komisi -> invoice target (1:1).
--    CHECK mencegah relasi self-reference yang salah.
-- ============================================================================

CREATE TABLE IF NOT EXISTS invoices (
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    invoice_number          VARCHAR(32)    NOT NULL,
    customer_id             BIGINT,
    customer_code           VARCHAR(20)    NOT NULL,
    customer_name_snapshot  VARCHAR(160)   NOT NULL,
    invoice_type            VARCHAR(24)    NOT NULL DEFAULT 'monthly',
    plan_id                 BIGINT,
    billing_period_start    DATE,
    billing_period_end      DATE,
    issue_date              DATE           NOT NULL,
    due_date                DATE           NOT NULL,
    plan_price_snapshot_idr BIGINT         NOT NULL DEFAULT 0,
    subtotal_idr            BIGINT         NOT NULL DEFAULT 0,
    discount_idr            BIGINT         NOT NULL DEFAULT 0,
    adjustment_idr          BIGINT         NOT NULL DEFAULT 0,
    ppn_rate_percent        NUMERIC(5,2)   NOT NULL DEFAULT 11.00,
    ppn_idr                 BIGINT         NOT NULL DEFAULT 0,
    total_idr               BIGINT         NOT NULL DEFAULT 0,
    paid_amount_idr         BIGINT         NOT NULL DEFAULT 0,
    prorated_days           SMALLINT,
    proration_factor        NUMERIC(8,5),
    is_prorated             BOOLEAN        NOT NULL DEFAULT FALSE,
    payment_method          VARCHAR(24),
    payment_channel_id      BIGINT,
    unique_code             SMALLINT,
    unique_code_active      BOOLEAN        NOT NULL DEFAULT FALSE,
    payment_reference       VARCHAR(64),
    va_number               VARCHAR(32),
    invoice_status          VARCHAR(20)    NOT NULL DEFAULT 'draft',
    is_renewal              BOOLEAN        NOT NULL DEFAULT FALSE,
    renewal_applied         BOOLEAN        NOT NULL DEFAULT FALSE,
    paid_at                 TIMESTAMPTZ,
    cancelled_at            TIMESTAMPTZ,
    cancel_reason           VARCHAR(160),
    parent_invoice_id       BIGINT,
    commission_pass         VARCHAR(16),
    notes                   TEXT,
    record_version          BIGINT         NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT invoices_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT,
    CONSTRAINT invoices_fk_plan
        FOREIGN KEY (plan_id) REFERENCES service_plans (id) ON DELETE SET NULL,
    CONSTRAINT invoices_fk_channel
        FOREIGN KEY (payment_channel_id) REFERENCES payment_channels (id) ON DELETE SET NULL,
    CONSTRAINT invoices_fk_parent
        FOREIGN KEY (parent_invoice_id) REFERENCES invoices (id) ON DELETE RESTRICT,
    CONSTRAINT invoices_number_format_chk CHECK (invoice_number ~ '^INV-[A-Z0-9-]{6,28}$'),
    CONSTRAINT invoices_type_chk CHECK (invoice_type IN
        ('monthly', 'installation', 'prorate', 'topup', 'commission',
         'adjustment', 'late_fee')),
    CONSTRAINT invoices_status_chk CHECK (invoice_status IN
        ('draft', 'issued', 'pending', 'partial', 'paid', 'overpaid',
         'cancelled', 'void', 'expired', 'written_off')),
    CONSTRAINT invoices_period_chk
        CHECK (billing_period_end IS NULL OR billing_period_start IS NULL
               OR billing_period_end >= billing_period_start),
    CONSTRAINT invoices_due_chk CHECK (due_date >= issue_date),
    CONSTRAINT invoices_money_chk
        CHECK (subtotal_idr >= 0 AND discount_idr >= 0 AND adjustment_idr >= 0
               AND ppn_idr >= 0 AND total_idr >= 0 AND plan_price_snapshot_idr >= 0),
    CONSTRAINT invoices_paid_chk CHECK (paid_amount_idr >= 0),
    CONSTRAINT invoices_ppn_chk CHECK (ppn_rate_percent BETWEEN 0 AND 100),
    CONSTRAINT invoices_discount_chk CHECK (discount_idr <= subtotal_idr + adjustment_idr),
    CONSTRAINT invoices_payment_method_chk
        CHECK (payment_method IS NULL OR payment_method IN
        ('va_midtrans', 'bank_transfer', 'ewallet', 'qris', 'cash', 'agent_wallet')),
    CONSTRAINT invoices_unique_code_chk
        CHECK (unique_code IS NULL OR unique_code BETWEEN 100 AND 999),
    CONSTRAINT invoices_proration_chk
        CHECK ((is_prorated = FALSE)
            OR (prorated_days IS NOT NULL AND prorated_days BETWEEN 0 AND 31
                AND proration_factor IS NOT NULL AND proration_factor >= 0)),
    CONSTRAINT invoices_commission_chk
        CHECK ((invoice_type = 'commission') = (parent_invoice_id IS NOT NULL)),
    CONSTRAINT invoices_commission_pass_chk
        CHECK ((invoice_type <> 'commission' AND commission_pass IS NULL)
            OR (invoice_type = 'commission' AND commission_pass IN ('onetime', 'recurring')))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_invoice_number ON invoices (invoice_number);
CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_parent_single_pass
    ON invoices (parent_invoice_id) WHERE parent_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_invoices_customer_status
    ON invoices (customer_id, invoice_status);
CREATE INDEX IF NOT EXISTS ix_invoices_due_open
    ON invoices (due_date) WHERE invoice_status IN ('issued', 'pending', 'partial');
CREATE INDEX IF NOT EXISTS ix_invoices_paid_at
    ON invoices (paid_at DESC) WHERE paid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_invoices_type_period
    ON invoices (invoice_type, billing_period_start);
CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_unique_code_active
    ON invoices (unique_code) WHERE unique_code_active AND unique_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_va_number
    ON invoices (va_number) WHERE va_number IS NOT NULL;

COMMENT ON COLUMN invoices.unique_code IS
  '3 digit unik (100-999) ditambahkan ke nominal transfer manual.';
COMMENT ON COLUMN invoices.parent_invoice_id IS
  'Hanya utk invoice_type=commission: invoice induk yang komisinya dibayar.';
COMMENT ON COLUMN invoices.renewal_applied IS
  'TRUE bila perpanjangan sudah diterapkan; mencegah perpanjangan ganda dari webhook duplikat.';
COMMENT ON COLUMN invoices.customer_name_snapshot IS
  'Snapshot nama: invoice historis tetap benar walau customer master berubah.';


-- Multi-item invoice untuk add-on / biaya instalasi.
CREATE TABLE IF NOT EXISTS invoice_items (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    invoice_id     BIGINT        NOT NULL,
    item_kind      VARCHAR(24)   NOT NULL,
    item_code      VARCHAR(32),
    description    VARCHAR(200)  NOT NULL,
    quantity       INTEGER       NOT NULL DEFAULT 1,
    unit_price_idr BIGINT        NOT NULL,
    line_total_idr BIGINT        NOT NULL,
    sort_order     SMALLINT      NOT NULL DEFAULT 0,
    metadata_json  JSONB         NOT NULL DEFAULT '{}'::jsonb,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT invoice_items_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE CASCADE,
    CONSTRAINT invoice_items_kind_chk CHECK (item_kind IN
        ('subscription', 'prorate', 'installation', 'addon', 'discount',
         'adjustment', 'late_fee', 'commission', 'consumable')),
    CONSTRAINT invoice_items_qty_chk CHECK (quantity BETWEEN 1 AND 100000),
    CONSTRAINT invoice_items_price_chk
        CHECK (unit_price_idr >= 0 AND line_total_idr >= 0),
    CONSTRAINT invoice_items_total_chk CHECK (line_total_idr = quantity * unit_price_idr),
    CONSTRAINT invoice_items_meta_object_chk CHECK (jsonb_typeof(metadata_json) = 'object')
);

CREATE INDEX IF NOT EXISTS ix_invoice_items_invoice ON invoice_items (invoice_id, sort_order);

COMMENT ON COLUMN invoice_items.line_total_idr IS
  'HARUS unit_price_idr * quantity. CHECK constraint menjaga konsistensi.';


-- ============================================================================
-- 8. PAYMENTS : transaksi masuk (webhook VA / mutasi bank / cash / wallet)
--    UNIQUE (provider, provider_transaction_id) = idempotency webhook.
-- ============================================================================

CREATE TABLE IF NOT EXISTS payments (
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_reference       VARCHAR(64)    NOT NULL,
    invoice_id              BIGINT,
    customer_id             BIGINT,
    channel_id              BIGINT,
    provider                VARCHAR(24)    NOT NULL,
    payment_method          VARCHAR(24)    NOT NULL,
    provider_transaction_id VARCHAR(96),
    external_ref            VARCHAR(96),
    amount_idr              BIGINT         NOT NULL,
    admin_fee_idr           BIGINT         NOT NULL DEFAULT 0,
    unique_code             SMALLINT,
    sender_bank             VARCHAR(48),
    sender_name             VARCHAR(160),
    sender_bank_ref         VARCHAR(96),
    payment_status          VARCHAR(20)    NOT NULL DEFAULT 'pending',
    raw_payload_json        JSONB          NOT NULL DEFAULT '{}'::jsonb,
    signature_valid         BOOLEAN        NOT NULL DEFAULT FALSE,
    received_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    settled_at              TIMESTAMPTZ,
    refunded_at             TIMESTAMPTZ,
    reconciled_at           TIMESTAMPTZ,
    notes                   TEXT,

    CONSTRAINT payments_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE SET NULL,
    CONSTRAINT payments_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT payments_fk_channel
        FOREIGN KEY (channel_id) REFERENCES payment_channels (id) ON DELETE SET NULL,
    CONSTRAINT payments_provider_chk
        CHECK (provider IN ('midtrans', 'moota', 'cekmutasi',
                            'manual_cash', 'manual_bank', 'agent_wallet')),
    CONSTRAINT payments_method_chk
        CHECK (payment_method IN ('va_midtrans', 'bank_transfer', 'ewallet',
                                  'qris', 'cash', 'agent_wallet')),
    CONSTRAINT payments_amount_chk CHECK (amount_idr > 0 AND admin_fee_idr >= 0),
    CONSTRAINT payments_unique_code_chk
        CHECK (unique_code IS NULL OR unique_code BETWEEN 100 AND 999),
    CONSTRAINT payments_status_chk
        CHECK (payment_status IN ('pending', 'settled', 'failed', 'expired',
                                  'refunded', 'void')),
    CONSTRAINT payments_payload_object_chk
        CHECK (jsonb_typeof(raw_payload_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_reference ON payments (payment_reference);
-- IDEMPOTENSI: webhook duplikat TIDAK boleh membuat baris kedua.
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_provider_txn
    ON payments (provider, provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_sender_bank_ref
    ON payments (sender_bank_ref) WHERE sender_bank_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_payments_invoice ON payments (invoice_id, payment_status);
CREATE INDEX IF NOT EXISTS ix_payments_status_time
    ON payments (payment_status, received_at DESC);
CREATE INDEX IF NOT EXISTS ix_payments_customer ON payments (customer_id, received_at DESC);
CREATE INDEX IF NOT EXISTS ix_payments_unreconciled
    ON payments (provider, received_at DESC)
    WHERE reconciled_at IS NULL AND payment_status = 'pending';

COMMENT ON COLUMN payments.sender_bank_ref IS
  'Nomor referensi transaksi unik dari provider (Moota/Cekmutasi/Midtrans).';
COMMENT ON COLUMN payments.signature_valid IS
  'Hasil verifikasi HMAC/signature di service layer.';


-- ============================================================================
-- 9. AGENT COMMISSION : wallet, ledger, commission logs
-- ============================================================================

CREATE TABLE IF NOT EXISTS agent_wallets (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    agent_id              BIGINT        NOT NULL,
    available_balance_idr BIGINT        NOT NULL DEFAULT 0,
    held_balance_idr      BIGINT        NOT NULL DEFAULT 0,
    withdrawn_total_idr   BIGINT        NOT NULL DEFAULT 0,
    lifetime_earned_idr   BIGINT        NOT NULL DEFAULT 0,
    currency_code         VARCHAR(8)    NOT NULL DEFAULT 'IDR',
    is_active             BOOLEAN       NOT NULL DEFAULT TRUE,
    last_activity_at      TIMESTAMPTZ,
    record_version        BIGINT        NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT agent_wallets_fk_agent
        FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE RESTRICT,
    CONSTRAINT agent_wallets_balance_chk
        CHECK (available_balance_idr >= 0 AND held_balance_idr >= 0
               AND withdrawn_total_idr >= 0 AND lifetime_earned_idr >= 0),
    CONSTRAINT agent_wallets_currency_chk CHECK (currency_code = 'IDR')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_wallets_agent ON agent_wallets (agent_id);

COMMENT ON COLUMN agent_wallets.available_balance_idr IS
  'Saldo siap withdraw / dipakai bayar tagihan. WAJIB satu transaksi dengan ledger.';
COMMENT ON COLUMN agent_wallets.held_balance_idr IS
  'Saldo komisi yang ditahan selama agents.commission_hold_days.';


CREATE TABLE IF NOT EXISTS wallet_transactions (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    wallet_id         BIGINT         NOT NULL,
    entry_type        VARCHAR(24)    NOT NULL,
    balance_effect    VARCHAR(8)     NOT NULL,
    amount_idr        BIGINT         NOT NULL,
    balance_after_idr BIGINT         NOT NULL,
    held_after_idr    BIGINT         NOT NULL,
    commission_log_id BIGINT,
    invoice_id        BIGINT,
    reference_no      VARCHAR(64)    NOT NULL,
    description       VARCHAR(200),
    performed_by      BIGINT,
    occurred_at       TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT wallet_transactions_fk_wallet
        FOREIGN KEY (wallet_id) REFERENCES agent_wallets (id) ON DELETE RESTRICT,
    CONSTRAINT wallet_transactions_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE SET NULL,
    CONSTRAINT wallet_transactions_fk_performed
        FOREIGN KEY (performed_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT wallet_transactions_type_chk CHECK (entry_type IN
        ('commission_earned', 'commission_released', 'commission_reversal',
         'withdrawal', 'withdrawal_refund', 'payment_applied', 'adjustment')),
    CONSTRAINT wallet_transactions_effect_chk
        CHECK (balance_effect IN ('credit', 'debit', 'none')),
    CONSTRAINT wallet_transactions_amount_chk CHECK (amount_idr > 0),
    CONSTRAINT wallet_transactions_after_chk
        CHECK (balance_after_idr >= 0 AND held_after_idr >= 0),
    CONSTRAINT wallet_transactions_ref_nonempty_chk CHECK (btrim(reference_no) <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_wallet_transactions_reference
    ON wallet_transactions (reference_no);
CREATE UNIQUE INDEX IF NOT EXISTS ux_wallet_transactions_commission
    ON wallet_transactions (commission_log_id) WHERE commission_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_wallet_transactions_wallet_time
    ON wallet_transactions (wallet_id, occurred_at DESC);


-- Log komisi: satu baris per (invoice, penerima, commission_type).
-- Penerima = agen ATAU pelanggan perujuk (referral customer).
CREATE TABLE IF NOT EXISTS commission_logs (
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    commission_ref          VARCHAR(64)    NOT NULL,
    beneficiary_type        VARCHAR(20)    NOT NULL,
    agent_id                BIGINT,
    beneficiary_customer_id BIGINT,
    invoice_id              BIGINT         NOT NULL,
    customer_id             BIGINT,
    plan_id                 BIGINT,
    commission_type         VARCHAR(16)    NOT NULL,
    base_amount_idr         BIGINT         NOT NULL DEFAULT 0,
    rate_percent            NUMERIC(5,2),
    amount_idr              BIGINT         NOT NULL,
    hold_until              TIMESTAMPTZ,
    commission_status       VARCHAR(16)    NOT NULL DEFAULT 'pending',
    approved_at             TIMESTAMPTZ,
    paid_at                 TIMESTAMPTZ,
    reversed_at             TIMESTAMPTZ,
    reversal_reason         VARCHAR(160),
    wallet_transaction_id   BIGINT,
    notes                   TEXT,
    created_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT commission_logs_fk_agent
        FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE RESTRICT,
    CONSTRAINT commission_logs_fk_beneficiary_customer
        FOREIGN KEY (beneficiary_customer_id) REFERENCES customers (id) ON DELETE RESTRICT,
    CONSTRAINT commission_logs_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE RESTRICT,
    CONSTRAINT commission_logs_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT commission_logs_fk_plan
        FOREIGN KEY (plan_id) REFERENCES service_plans (id) ON DELETE SET NULL,
    CONSTRAINT commission_logs_fk_wallet_txn
        FOREIGN KEY (wallet_transaction_id) REFERENCES wallet_transactions (id) ON DELETE SET NULL,
    CONSTRAINT commission_logs_beneficiary_chk CHECK
        ((beneficiary_type = 'agent' AND agent_id IS NOT NULL AND beneficiary_customer_id IS NULL)
      OR (beneficiary_type = 'referral_customer' AND beneficiary_customer_id IS NOT NULL
          AND agent_id IS NULL)),
    CONSTRAINT commission_logs_type_chk
        CHECK (commission_type IN ('one_time', 'recurring')),
    CONSTRAINT commission_logs_status_chk
        CHECK (commission_status IN ('pending', 'held', 'approved', 'paid',
                                     'reversed', 'cancelled')),
    CONSTRAINT commission_logs_amount_chk
        CHECK (amount_idr >= 0 AND base_amount_idr >= 0),
    CONSTRAINT commission_logs_rate_chk
        CHECK (rate_percent IS NULL OR rate_percent BETWEEN 0 AND 100)
);

-- IDEMPOTENSI: satu invoice -> satu komisi per (penerima, jenis komisi).
CREATE UNIQUE INDEX IF NOT EXISTS ux_commission_logs_invoice_beneficiary_type
    ON commission_logs (invoice_id, beneficiary_type,
                        COALESCE(agent_id, beneficiary_customer_id), commission_type);
CREATE UNIQUE INDEX IF NOT EXISTS ux_commission_logs_ref ON commission_logs (commission_ref);
CREATE INDEX IF NOT EXISTS ix_commission_logs_agent ON commission_logs (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_commission_logs_status
    ON commission_logs (commission_status, hold_until);
CREATE INDEX IF NOT EXISTS ix_commission_logs_beneficiary_customer
    ON commission_logs (beneficiary_customer_id) WHERE beneficiary_customer_id IS NOT NULL;


CREATE TABLE IF NOT EXISTS agent_withdrawals (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    withdrawal_number   VARCHAR(32)    NOT NULL,
    wallet_id           BIGINT         NOT NULL,
    amount_idr          BIGINT         NOT NULL,
    admin_fee_idr       BIGINT         NOT NULL DEFAULT 0,
    net_amount_idr      BIGINT         NOT NULL,
    bank_name           VARCHAR(64)    NOT NULL,
    bank_account_number VARCHAR(34)    NOT NULL,
    bank_account_name   VARCHAR(160)   NOT NULL,
    withdrawal_status   VARCHAR(16)    NOT NULL DEFAULT 'requested',
    requested_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
    approved_by         BIGINT,
    approved_at         TIMESTAMPTZ,
    transfer_ref        VARCHAR(96),
    paid_at             TIMESTAMPTZ,
    rejected_at         TIMESTAMPTZ,
    rejection_reason    VARCHAR(160),
    notes               TEXT,
    record_version      BIGINT         NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT agent_withdrawals_fk_wallet
        FOREIGN KEY (wallet_id) REFERENCES agent_wallets (id) ON DELETE RESTRICT,
    CONSTRAINT agent_withdrawals_fk_approver
        FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT agent_withdrawals_number_format_chk
        CHECK (withdrawal_number ~ '^WD-[A-Z0-9-]{6,28}$'),
    CONSTRAINT agent_withdrawals_amount_chk
        CHECK (amount_idr > 0 AND admin_fee_idr >= 0
               AND net_amount_idr = amount_idr - admin_fee_idr AND net_amount_idr > 0),
    CONSTRAINT agent_withdrawals_account_chk CHECK (bank_account_number ~ '^[0-9]{6,34}$'),
    CONSTRAINT agent_withdrawals_status_chk CHECK (withdrawal_status IN
        ('requested', 'approved', 'processing', 'paid', 'rejected', 'cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_withdrawals_number
    ON agent_withdrawals (withdrawal_number);
CREATE INDEX IF NOT EXISTS ix_agent_withdrawals_wallet
    ON agent_withdrawals (wallet_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS ix_agent_withdrawals_pending
    ON agent_withdrawals (requested_at) WHERE withdrawal_status IN ('requested', 'approved');


-- ============================================================================
-- 10. SELF-REGISTRATION / LEADS / WAITING LIST
-- ============================================================================

CREATE TABLE IF NOT EXISTS registrations_leads (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lead_number            VARCHAR(32)    NOT NULL,
    full_name              VARCHAR(160)   NOT NULL,
    phone                  VARCHAR(32)    NOT NULL,
    email                  VARCHAR(255),
    nik                    VARCHAR(24),
    address                TEXT,
    kelurahan              VARCHAR(120),
    kecamatan              VARCHAR(120),
    kota                   VARCHAR(120),
    latitude               NUMERIC(9,6),
    longitude              NUMERIC(10,6),
    plan_id                BIGINT,
    network_router_id      BIGINT,
    optical_point_id       BIGINT,
    distance_to_odp_m      NUMERIC(10,2),
    assign_status          VARCHAR(20)    NOT NULL DEFAULT 'new',
    agent_id               BIGINT,
    referral_code_used     VARCHAR(32),
    source                 VARCHAR(16)    NOT NULL DEFAULT 'web',
    priority_queue_no      INTEGER,
    waiting_since          TIMESTAMPTZ,
    scheduled_install_at   TIMESTAMPTZ,
    assigned_technician_id BIGINT,
    converted_customer_id  BIGINT,
    rejection_reason       VARCHAR(200),
    contact_attempts       SMALLINT       NOT NULL DEFAULT 0,
    metadata_json          JSONB          NOT NULL DEFAULT '{}'::jsonb,
    record_version         BIGINT         NOT NULL DEFAULT 0,
    created_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    deleted_at             TIMESTAMPTZ,

    CONSTRAINT registrations_leads_fk_plan
        FOREIGN KEY (plan_id) REFERENCES service_plans (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_fk_odp
        FOREIGN KEY (optical_point_id) REFERENCES optical_points (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_fk_agent
        FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_fk_technician
        FOREIGN KEY (assigned_technician_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_fk_customer
        FOREIGN KEY (converted_customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT registrations_leads_number_format_chk
        CHECK (lead_number ~ '^LEAD-[A-Z0-9-]{6,26}$'),
    CONSTRAINT registrations_leads_phone_format_chk CHECK (phone ~ '^\+?[0-9]{8,15}$'),
    CONSTRAINT registrations_leads_status_chk CHECK (assign_status IN
        ('new', 'contacted', 'odp_assigned', 'waiting_list', 'scheduled',
         'in_progress', 'installed', 'rejected', 'expired', 'cancelled')),
    CONSTRAINT registrations_leads_source_chk
        CHECK (source IN ('web', 'walk_in', 'agent', 'whatsapp', 'call_center', 'import')),
    CONSTRAINT registrations_leads_distance_chk
        CHECK (distance_to_odp_m IS NULL OR distance_to_odp_m >= 0),
    CONSTRAINT registrations_leads_priority_chk
        CHECK (priority_queue_no IS NULL OR priority_queue_no > 0),
    CONSTRAINT registrations_leads_attempts_chk CHECK (contact_attempts BETWEEN 0 AND 50),
    CONSTRAINT registrations_leads_latlong_chk
        CHECK ((latitude IS NULL AND longitude IS NULL)
               OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)),
    CONSTRAINT registrations_leads_waiting_chk
        CHECK (assign_status <> 'waiting_list' OR waiting_since IS NOT NULL),
    CONSTRAINT registrations_leads_converted_chk
        CHECK (assign_status <> 'installed' OR converted_customer_id IS NOT NULL),
    CONSTRAINT registrations_leads_meta_object_chk
        CHECK (jsonb_typeof(metadata_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_registrations_leads_number
    ON registrations_leads (lead_number);
CREATE INDEX IF NOT EXISTS ix_registrations_leads_status
    ON registrations_leads (assign_status, created_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_registrations_leads_odp
    ON registrations_leads (optical_point_id) WHERE optical_point_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_registrations_leads_waiting
    ON registrations_leads (priority_queue_no, waiting_since)
    WHERE assign_status = 'waiting_list';
CREATE INDEX IF NOT EXISTS ix_registrations_leads_phone
    ON registrations_leads (phone) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_registrations_leads_converted
    ON registrations_leads (converted_customer_id) WHERE converted_customer_id IS NOT NULL;


-- ============================================================================
-- 11. TICKETING & DISPATCH
-- ============================================================================

CREATE TABLE IF NOT EXISTS ticket_categories (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode              VARCHAR(32)  NOT NULL,
    nama              VARCHAR(120) NOT NULL,
    kategori          VARCHAR(24)  NOT NULL,
    sla_minutes       INTEGER      NOT NULL DEFAULT 240,
    default_priority  VARCHAR(12)  NOT NULL DEFAULT 'medium',
    auto_created_rule VARCHAR(24)  NOT NULL DEFAULT 'manual',
    consumables_json  JSONB        NOT NULL DEFAULT '[]'::jsonb,
    is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT ticket_categories_kode_format_chk CHECK (kode ~ '^[a-z0-9][a-z0-9_]{1,31}$'),
    CONSTRAINT ticket_categories_kategori_chk
        CHECK (kategori IN ('network', 'billing', 'device', 'installation', 'other')),
    CONSTRAINT ticket_categories_sla_chk CHECK (sla_minutes BETWEEN 15 AND 43200),
    CONSTRAINT ticket_categories_priority_chk
        CHECK (default_priority IN ('low', 'medium', 'high', 'critical')),
    CONSTRAINT ticket_categories_auto_chk
        CHECK (auto_created_rule IN ('manual', 'optical_los', 'optical_low_rx',
                                     'pppoe_offline', 'invoice_overdue', 'fup_exceeded')),
    CONSTRAINT ticket_categories_consumables_array_chk
        CHECK (jsonb_typeof(consumables_json) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_ticket_categories_kode ON ticket_categories (kode);
CREATE INDEX IF NOT EXISTS ix_ticket_categories_auto
    ON ticket_categories (auto_created_rule) WHERE is_active AND auto_created_rule <> 'manual';


CREATE TABLE IF NOT EXISTS trouble_tickets (
    id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_number          VARCHAR(32)    NOT NULL,
    category_id            BIGINT,
    reported_by_user_id    BIGINT,
    customer_id            BIGINT,
    device_id              BIGINT,
    optical_point_id       BIGINT,
    network_router_id      BIGINT,
    ticket_source          VARCHAR(16)    NOT NULL DEFAULT 'customer',
    auto_created_rule      VARCHAR(24),
    dedupe_key             VARCHAR(120),
    judul                  VARCHAR(200)   NOT NULL,
    deskripsi              TEXT,
    ticket_priority        VARCHAR(12)    NOT NULL DEFAULT 'medium',
    ticket_status          VARCHAR(16)    NOT NULL DEFAULT 'open',
    evidence_snapshot_json JSONB          NOT NULL DEFAULT '{}'::jsonb,
    assigned_technician_id BIGINT,
    sla_target_at          TIMESTAMPTZ,
    first_response_at      TIMESTAMPTZ,
    resolved_at            TIMESTAMPTZ,
    closed_at              TIMESTAMPTZ,
    resolution_note        TEXT,
    reopen_count           SMALLINT       NOT NULL DEFAULT 0,
    source_metric_ref      VARCHAR(96),
    record_version         BIGINT         NOT NULL DEFAULT 0,
    created_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    deleted_at             TIMESTAMPTZ,

    CONSTRAINT trouble_tickets_fk_category
        FOREIGN KEY (category_id) REFERENCES ticket_categories (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_reporter
        FOREIGN KEY (reported_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_device
        FOREIGN KEY (device_id) REFERENCES device_inventory (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_odp
        FOREIGN KEY (optical_point_id) REFERENCES optical_points (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_fk_technician
        FOREIGN KEY (assigned_technician_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT trouble_tickets_number_format_chk
        CHECK (ticket_number ~ '^TKT-[A-Z0-9-]{6,28}$'),
    CONSTRAINT trouble_tickets_source_chk
        CHECK (ticket_source IN ('customer', 'auto_monitoring', 'staff', 'agent', 'call_center')),
    CONSTRAINT trouble_tickets_priority_chk
        CHECK (ticket_priority IN ('low', 'medium', 'high', 'critical')),
    CONSTRAINT trouble_tickets_status_chk CHECK (ticket_status IN
        ('open', 'assigned', 'in_progress', 'waiting_parts', 'resolved',
         'closed', 'cancelled', 'reopened')),
    CONSTRAINT trouble_tickets_auto_chk
        CHECK (auto_created_rule IS NULL OR auto_created_rule IN
        ('optical_los', 'optical_low_rx', 'pppoe_offline', 'invoice_overdue', 'fup_exceeded')),
    CONSTRAINT trouble_tickets_reopen_chk CHECK (reopen_count BETWEEN 0 AND 99),
    CONSTRAINT trouble_tickets_evidence_object_chk
        CHECK (jsonb_typeof(evidence_snapshot_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_trouble_tickets_number ON trouble_tickets (ticket_number);
-- ANTI-DUPLIKAT AUTO-TICKET: satu dedupe_key aktif per source.
CREATE UNIQUE INDEX IF NOT EXISTS ux_trouble_tickets_dedupe_open
    ON trouble_tickets (dedupe_key)
    WHERE dedupe_key IS NOT NULL AND ticket_status NOT IN ('closed', 'cancelled', 'resolved');
CREATE INDEX IF NOT EXISTS ix_trouble_tickets_status_time
    ON trouble_tickets (ticket_status, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_trouble_tickets_customer
    ON trouble_tickets (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_trouble_tickets_technician
    ON trouble_tickets (assigned_technician_id, ticket_status)
    WHERE assigned_technician_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_trouble_tickets_sla
    ON trouble_tickets (sla_target_at) WHERE ticket_status IN ('open', 'assigned', 'in_progress');

COMMENT ON COLUMN trouble_tickets.dedupe_key IS
  'Contoh "optical_los:cmp-0042". Unique index parsial mencegah auto-ticket dobel.';


-- Work order = dispatch teknisi (bisa banyak per tiket).
CREATE TABLE IF NOT EXISTS work_orders (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_order_number    VARCHAR(32)    NOT NULL,
    ticket_id            BIGINT,
    lead_id              BIGINT,
    customer_id          BIGINT,
    order_kind           VARCHAR(20)    NOT NULL,
    technician_id        BIGINT,
    scheduled_at         TIMESTAMPTZ,
    started_at           TIMESTAMPTZ,
    finished_at          TIMESTAMPTZ,
    work_order_status    VARCHAR(16)    NOT NULL DEFAULT 'created',
    -- BUKTI: foto, tanda tangan, redaman hasil ukur ulang
    proof_json           JSONB          NOT NULL DEFAULT '{}'::jsonb,
    measured_rx_power_dbm NUMERIC(6,2),
    consumables_used_json JSONB         NOT NULL DEFAULT '[]'::jsonb,
    onsite_notes         TEXT,
    record_version       BIGINT         NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT work_orders_fk_ticket
        FOREIGN KEY (ticket_id) REFERENCES trouble_tickets (id) ON DELETE CASCADE,
    CONSTRAINT work_orders_fk_lead
        FOREIGN KEY (lead_id) REFERENCES registrations_leads (id) ON DELETE SET NULL,
    CONSTRAINT work_orders_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT work_orders_fk_technician
        FOREIGN KEY (technician_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT work_orders_number_format_chk
        CHECK (work_order_number ~ '^WO-[A-Z0-9-]{6,28}$'),
    CONSTRAINT work_orders_kind_chk CHECK (order_kind IN
        ('installation', 'repair', 'survey', 'maintenance', 'dismantle', 'relocation')),
    CONSTRAINT work_orders_status_chk CHECK (work_order_status IN
        ('created', 'assigned', 'dispatched', 'on_site', 'completed', 'cancelled')),
    CONSTRAINT work_orders_proof_object_chk CHECK (jsonb_typeof(proof_json) = 'object'),
    CONSTRAINT work_orders_consumables_array_chk
        CHECK (jsonb_typeof(consumables_used_json) = 'array'),
    CONSTRAINT work_orders_finished_chk
        CHECK (work_order_status <> 'completed' OR finished_at IS NOT NULL),
    CONSTRAINT work_orders_ref_chk
        CHECK (ticket_id IS NOT NULL OR lead_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_work_orders_number ON work_orders (work_order_number);
CREATE INDEX IF NOT EXISTS ix_work_orders_ticket ON work_orders (ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_work_orders_technician
    ON work_orders (technician_id, work_order_status) WHERE technician_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_work_orders_schedule
    ON work_orders (scheduled_at) WHERE work_order_status IN ('created', 'assigned', 'dispatched');

COMMENT ON COLUMN work_orders.consumables_used_json IS
  'Array [{consumable_kode, qty}] . Auto-potong stok dieksekusi service dalam transaksi yang sama.';


CREATE TABLE IF NOT EXISTS ticket_comments (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id   BIGINT        NOT NULL,
    author_user_id BIGINT,
    author_role VARCHAR(16)   NOT NULL DEFAULT 'staff',
    body        TEXT          NOT NULL,
    is_internal BOOLEAN       NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT ticket_comments_fk_ticket
        FOREIGN KEY (ticket_id) REFERENCES trouble_tickets (id) ON DELETE CASCADE,
    CONSTRAINT ticket_comments_fk_author
        FOREIGN KEY (author_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT ticket_comments_role_chk CHECK (author_role IN ('staff', 'customer', 'agent', 'system')),
    CONSTRAINT ticket_comments_body_chk CHECK (btrim(body) <> '')
);

CREATE INDEX IF NOT EXISTS ix_ticket_comments_ticket ON ticket_comments (ticket_id, created_at);


-- ============================================================================
-- 12. NOTIFIKASI (WhatsApp Gateway)
-- ============================================================================

CREATE TABLE IF NOT EXISTS whatsapp_devices (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode              VARCHAR(32)   NOT NULL,
    nama              VARCHAR(120)  NOT NULL,
    device_mode       VARCHAR(16)   NOT NULL DEFAULT 'baileys',
    session_status    VARCHAR(16)   NOT NULL DEFAULT 'disconnected',
    phone_number      VARCHAR(32),
    daily_limit       INTEGER       NOT NULL DEFAULT 500,
    daily_used        INTEGER       NOT NULL DEFAULT 0,
    rate_per_minute   SMALLINT      NOT NULL DEFAULT 20,
    is_default        BOOLEAN       NOT NULL DEFAULT FALSE,
    last_connected_at TIMESTAMPTZ,
    last_qr_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),

    CONSTRAINT whatsapp_devices_kode_format_chk CHECK (kode ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
    CONSTRAINT whatsapp_devices_mode_chk
        CHECK (device_mode IN ('baileys', 'wablas', 'custom_gateway')),
    CONSTRAINT whatsapp_devices_status_chk CHECK (session_status IN
        ('disconnected', 'connecting', 'connected', 'expired', 'error')),
    CONSTRAINT whatsapp_devices_limit_chk
        CHECK (daily_limit > 0 AND daily_used >= 0 AND daily_used <= daily_limit),
    CONSTRAINT whatsapp_devices_rate_chk CHECK (rate_per_minute BETWEEN 1 AND 120),
    CONSTRAINT whatsapp_devices_phone_chk
        CHECK (phone_number IS NULL OR phone_number ~ '^\+?[0-9]{8,15}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_whatsapp_devices_kode ON whatsapp_devices (kode);
CREATE UNIQUE INDEX IF NOT EXISTS ux_whatsapp_devices_single_default
    ON whatsapp_devices (is_default) WHERE is_default;


CREATE TABLE IF NOT EXISTS notification_templates (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kode           VARCHAR(48)  NOT NULL,
    channel        VARCHAR(16)  NOT NULL DEFAULT 'whatsapp',
    event_key      VARCHAR(48)  NOT NULL,
    bahasa         VARCHAR(8)   NOT NULL DEFAULT 'id',
    subject        VARCHAR(160),
    body           TEXT         NOT NULL,
    variables_json JSONB        NOT NULL DEFAULT '[]'::jsonb,
    is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),

    CONSTRAINT notification_templates_kode_format_chk CHECK (kode ~ '^[a-z0-9][a-z0-9_]{1,47}$'),
    CONSTRAINT notification_templates_channel_chk
        CHECK (channel IN ('whatsapp', 'sms', 'email', 'push')),
    CONSTRAINT notification_templates_event_chk CHECK (event_key IN
        ('invoice_due_h3', 'invoice_due_h1', 'invoice_paid', 'isolation_warning',
         'isolation_applied', 'isolation_restored', 'payment_reminder',
         'ticket_created', 'ticket_assigned', 'ticket_resolved',
         'install_scheduled', 'commission_paid', 'registration_received')),
    CONSTRAINT notification_templates_vars_array_chk
        CHECK (jsonb_typeof(variables_json) = 'array'),
    CONSTRAINT notification_templates_body_chk CHECK (btrim(body) <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_templates_kode_bahasa
    ON notification_templates (kode, channel, bahasa);
CREATE INDEX IF NOT EXISTS ix_notification_templates_event
    ON notification_templates (event_key) WHERE is_active;


CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    message_ref           VARCHAR(64)    NOT NULL,
    device_id             BIGINT,
    template_id           BIGINT,
    event_key             VARCHAR(48),
    recipient_user_id     BIGINT,
    recipient_customer_id BIGINT,
    recipient_agent_id    BIGINT,
    recipient_phone       VARCHAR(32)    NOT NULL,
    recipient_name        VARCHAR(160),
    message_type          VARCHAR(16)    NOT NULL DEFAULT 'text',
    body_preview          VARCHAR(400),
    template_vars_json    JSONB          NOT NULL DEFAULT '{}'::jsonb,
    invoice_id            BIGINT,
    ticket_id             BIGINT,
    batch_ref             VARCHAR(64),
    priority              VARCHAR(8)     NOT NULL DEFAULT 'normal',
    message_status        VARCHAR(16)    NOT NULL DEFAULT 'queued',
    provider_message_id   VARCHAR(96),
    provider              VARCHAR(16)    NOT NULL DEFAULT 'baileys',
    attempt_count         SMALLINT       NOT NULL DEFAULT 0,
    max_attempts          SMALLINT       NOT NULL DEFAULT 3,
    scheduled_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    sent_at               TIMESTAMPTZ,
    delivered_at          TIMESTAMPTZ,
    read_at               TIMESTAMPTZ,
    failed_at             TIMESTAMPTZ,
    failure_reason        VARCHAR(200),
    raw_response_json     JSONB          NOT NULL DEFAULT '{}'::jsonb,
    created_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT whatsapp_message_logs_fk_device
        FOREIGN KEY (device_id) REFERENCES whatsapp_devices (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_template
        FOREIGN KEY (template_id) REFERENCES notification_templates (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_user
        FOREIGN KEY (recipient_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_customer
        FOREIGN KEY (recipient_customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_agent
        FOREIGN KEY (recipient_agent_id) REFERENCES agents (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_fk_ticket
        FOREIGN KEY (ticket_id) REFERENCES trouble_tickets (id) ON DELETE SET NULL,
    CONSTRAINT whatsapp_message_logs_ref_nonempty_chk CHECK (btrim(message_ref) <> ''),
    CONSTRAINT whatsapp_message_logs_phone_format_chk
        CHECK (recipient_phone ~ '^\+?[0-9]{8,15}$'),
    CONSTRAINT whatsapp_message_logs_type_chk
        CHECK (message_type IN ('text', 'image', 'document', 'template')),
    CONSTRAINT whatsapp_message_logs_priority_chk
        CHECK (priority IN ('low', 'normal', 'high', 'critical')),
    CONSTRAINT whatsapp_message_logs_status_chk CHECK (message_status IN
        ('queued', 'processing', 'sent', 'delivered', 'read',
         'failed', 'retrying', 'cancelled', 'expired')),
    CONSTRAINT whatsapp_message_logs_provider_chk
        CHECK (provider IN ('baileys', 'wablas', 'custom_gateway')),
    CONSTRAINT whatsapp_message_logs_attempts_chk
        CHECK (attempt_count BETWEEN 0 AND max_attempts AND max_attempts BETWEEN 1 AND 10),
    CONSTRAINT whatsapp_message_logs_vars_object_chk
        CHECK (jsonb_typeof(template_vars_json) = 'object'),
    CONSTRAINT whatsapp_message_logs_response_object_chk
        CHECK (jsonb_typeof(raw_response_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_whatsapp_message_logs_ref
    ON whatsapp_message_logs (message_ref);
CREATE INDEX IF NOT EXISTS ix_whatsapp_message_logs_status_sched
    ON whatsapp_message_logs (message_status, priority, scheduled_at)
    WHERE message_status IN ('queued', 'retrying');
CREATE INDEX IF NOT EXISTS ix_whatsapp_message_logs_customer
    ON whatsapp_message_logs (recipient_customer_id, created_at DESC)
    WHERE recipient_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_whatsapp_message_logs_batch
    ON whatsapp_message_logs (batch_ref) WHERE batch_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_whatsapp_message_logs_provider_msg
    ON whatsapp_message_logs (provider, provider_message_id)
    WHERE provider_message_id IS NOT NULL;

COMMENT ON COLUMN whatsapp_message_logs.message_ref IS
  'Idempotency key per pesan; retry worker tidak boleh mengirim dua kali.';


-- ============================================================================
-- 13. NETWORK / OPERASIONAL : isolasi, speed boost, FUP, telemetri optik,
--     sesi PPPoE, dan OUTBOX transaksional (DB -> BullMQ).
-- ============================================================================

CREATE TABLE IF NOT EXISTS network_action_jobs (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_ref               VARCHAR(64)    NOT NULL,
    action_type           VARCHAR(24)    NOT NULL,
    customer_id           BIGINT,
    network_router_id     BIGINT,
    device_id             BIGINT,
    target_profile        VARCHAR(48),
    target_mac            MACADDR,
    previous_profile      VARCHAR(48),
    previous_status       VARCHAR(24),
    reason                VARCHAR(160),
    idempotency_key       VARCHAR(120),
    action_status         VARCHAR(16)    NOT NULL DEFAULT 'queued',
    bull_job_id           VARCHAR(64),
    payload_json          JSONB          NOT NULL DEFAULT '{}'::jsonb,
    requested_by          BIGINT,
    source                VARCHAR(24)    NOT NULL DEFAULT 'system',
    attempts              SMALLINT       NOT NULL DEFAULT 0,
    max_attempts          SMALLINT       NOT NULL DEFAULT 5,
    scheduled_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    started_at            TIMESTAMPTZ,
    finished_at           TIMESTAMPTZ,
    error_code            VARCHAR(64),
    error_message         VARCHAR(400),
    created_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT network_action_jobs_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT network_action_jobs_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE SET NULL,
    CONSTRAINT network_action_jobs_fk_device
        FOREIGN KEY (device_id) REFERENCES device_inventory (id) ON DELETE SET NULL,
    CONSTRAINT network_action_jobs_fk_requester
        FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT network_action_jobs_ref_nonempty_chk CHECK (btrim(job_ref) <> ''),
    CONSTRAINT network_action_jobs_type_chk CHECK (action_type IN
        ('isolate', 'unisolate', 'provision', 'deprovision', 'mac_bind',
         'profile_change', 'speed_boost', 'speed_boost_revert', 'fup_throttle',
         'fup_revert', 'ont_provision', 'kick_session', 'health_check')),
    CONSTRAINT network_action_jobs_status_chk CHECK (action_status IN
        ('queued', 'running', 'succeeded', 'failed', 'dead_letter',
         'cancelled', 'skipped')),
    CONSTRAINT network_action_jobs_attempts_chk
        CHECK (attempts BETWEEN 0 AND max_attempts AND max_attempts BETWEEN 1 AND 20),
    CONSTRAINT network_action_jobs_source_chk CHECK (source IN
        ('payment_webhook', 'cron_billing', 'cron_fup', 'staff', 'customer_portal',
         'snmp_poller', 'reconciler', 'system')),
    CONSTRAINT network_action_jobs_payload_object_chk
        CHECK (jsonb_typeof(payload_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_network_action_jobs_ref
    ON network_action_jobs (job_ref);
-- IDEMPOTENSI: satu aksi yang sama untuk customer tidak masuk antrean 2x.
CREATE UNIQUE INDEX IF NOT EXISTS ux_network_action_jobs_idempotency
    ON network_action_jobs (idempotency_key)
    WHERE idempotency_key IS NOT NULL AND action_status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS ix_network_action_jobs_status
    ON network_action_jobs (action_status, scheduled_at);
CREATE INDEX IF NOT EXISTS ix_network_action_jobs_customer
    ON network_action_jobs (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_network_action_jobs_router
    ON network_action_jobs (network_router_id, action_status)
    WHERE action_status IN ('queued', 'running');


-- Audit jejak isolasi/walled garden + janji bayar (grace period).
CREATE TABLE IF NOT EXISTS isolation_suspensions (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id         BIGINT         NOT NULL,
    invoice_id          BIGINT,
    suspension_kind     VARCHAR(16)    NOT NULL,
    method              VARCHAR(24)    NOT NULL,
    started_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    ends_at             TIMESTAMPTZ,
    ended_at            TIMESTAMPTZ,
    end_reason          VARCHAR(24),
    previous_profile    VARCHAR(48),
    applied_profile     VARCHAR(48),
    action_job_id       BIGINT,
    promise_to_pay_date DATE,
    promise_count       SMALLINT       NOT NULL DEFAULT 0,
    notes               TEXT,
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT isolation_suspensions_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT isolation_suspensions_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE SET NULL,
    CONSTRAINT isolation_suspensions_fk_job
        FOREIGN KEY (action_job_id) REFERENCES network_action_jobs (id) ON DELETE SET NULL,
    CONSTRAINT isolation_suspensions_kind_chk
        CHECK (suspension_kind IN ('isolation', 'promise_to_pay', 'manual_suspend')),
    CONSTRAINT isolation_suspensions_method_chk
        CHECK (method IN ('pppoe_profile', 'thread_tarpit', 'nic', 'firewall_redirect')),
    CONSTRAINT isolation_suspensions_window_chk
        CHECK (ends_at IS NULL OR ends_at > started_at),
    CONSTRAINT isolation_suspensions_end_reason_chk
        CHECK (end_reason IS NULL OR end_reason IN
        ('paid', 'manual', 'promise_expired', 'promise_paid', 'dismantled', 'system')),
    CONSTRAINT isolation_suspensions_promise_chk
        CHECK (suspension_kind <> 'promise_to_pay' OR promise_to_pay_date IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS ix_isolation_suspensions_customer
    ON isolation_suspensions (customer_id, started_at DESC);
CREATE INDEX IF NOT EXISTS ix_isolation_suspensions_open
    ON isolation_suspensions (ends_at) WHERE ended_at IS NULL;


-- Speed Boost: upgrade sementara lalu auto-revert (job terjadwal).
CREATE TABLE IF NOT EXISTS speed_boosts (
    id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id           BIGINT         NOT NULL,
    base_plan_id          BIGINT,
    boost_profile_name    VARCHAR(48)    NOT NULL,
    base_profile_name     VARCHAR(48)    NOT NULL,
    boost_type            VARCHAR(16)    NOT NULL DEFAULT 'manual',
    starts_at             TIMESTAMPTZ    NOT NULL DEFAULT now(),
    ends_at               TIMESTAMPTZ    NOT NULL,
    boost_status          VARCHAR(16)    NOT NULL DEFAULT 'scheduled',
    revert_action_job_id  BIGINT,
    requested_by          BIGINT,
    invoice_id            BIGINT,
    notes                 TEXT,
    created_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT speed_boosts_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT speed_boosts_fk_plan
        FOREIGN KEY (base_plan_id) REFERENCES service_plans (id) ON DELETE SET NULL,
    CONSTRAINT speed_boosts_fk_job
        FOREIGN KEY (revert_action_job_id) REFERENCES network_action_jobs (id) ON DELETE SET NULL,
    CONSTRAINT speed_boosts_fk_requester
        FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT speed_boosts_fk_invoice
        FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE SET NULL,
    CONSTRAINT speed_boosts_window_chk CHECK (ends_at > starts_at),
    CONSTRAINT speed_boosts_type_chk
        CHECK (boost_type IN ('manual', 'addon_purchase', 'promo', 'garansi')),
    CONSTRAINT speed_boosts_status_chk
        CHECK (boost_status IN ('scheduled', 'active', 'completed', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS ix_speed_boosts_active
    ON speed_boosts (ends_at) WHERE boost_status IN ('scheduled', 'active');
CREATE INDEX IF NOT EXISTS ix_speed_boosts_customer
    ON speed_boosts (customer_id, starts_at DESC);


-- FUP: agregat pemakaian harian per customer (basis evaluasi kuota bulanan).
CREATE TABLE IF NOT EXISTS data_usage_daily (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id     BIGINT         NOT NULL,
    usage_date      DATE           NOT NULL,
    bytes_down      BIGINT         NOT NULL DEFAULT 0,
    bytes_up        BIGINT         NOT NULL DEFAULT 0,
    total_bytes     BIGINT         NOT NULL DEFAULT 0,
    quota_gb_snapshot INTEGER,
    fup_triggered   BOOLEAN        NOT NULL DEFAULT FALSE,
    collected_at    TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT data_usage_daily_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT data_usage_daily_bytes_chk
        CHECK (bytes_down >= 0 AND bytes_up >= 0 AND total_bytes >= 0),
    CONSTRAINT data_usage_daily_total_chk
        CHECK (total_bytes = bytes_down + bytes_up),
    CONSTRAINT data_usage_daily_quota_chk
        CHECK (quota_gb_snapshot IS NULL OR quota_gb_snapshot > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_data_usage_daily_customer_date
    ON data_usage_daily (customer_id, usage_date);
CREATE INDEX IF NOT EXISTS ix_data_usage_daily_date ON data_usage_daily (usage_date DESC);

COMMENT ON COLUMN data_usage_daily.total_bytes IS
  'WAJIB bytes_down + bytes_up. UPSERT idempoten: ON CONFLICT (customer_id, usage_date).';


-- Telemetri optik OLT (Rx/Tx power per ONT). SERIES -> kandidat hypertable.
CREATE TABLE IF NOT EXISTS optical_power_readings (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recorded_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
    customer_id         BIGINT,
    device_id           BIGINT,
    optical_point_id    BIGINT,
    olt_id              BIGINT         NOT NULL,
    olt_port_id         BIGINT,
    ont_index           INTEGER,
    ont_serial_number   VARCHAR(64),
    rx_power_dbm        NUMERIC(6,2),
    tx_power_dbm        NUMERIC(6,2),
    optical_status      VARCHAR(24)    NOT NULL DEFAULT 'unknown',
    is_threshold_breach BOOLEAN        NOT NULL DEFAULT FALSE,
    poll_source         VARCHAR(16)    NOT NULL DEFAULT 'snmp',
    poll_batch_ref      VARCHAR(64),

    CONSTRAINT optical_power_readings_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT optical_power_readings_fk_device
        FOREIGN KEY (device_id) REFERENCES device_inventory (id) ON DELETE SET NULL,
    CONSTRAINT optical_power_readings_fk_odp
        FOREIGN KEY (optical_point_id) REFERENCES optical_points (id) ON DELETE SET NULL,
    CONSTRAINT optical_power_readings_fk_olt
        FOREIGN KEY (olt_id) REFERENCES olts (id) ON DELETE CASCADE,
    CONSTRAINT optical_power_readings_fk_olt_port
        FOREIGN KEY (olt_port_id) REFERENCES olt_ports (id) ON DELETE SET NULL,
    CONSTRAINT optical_power_readings_status_chk
        CHECK (optical_status IN ('unknown', 'ok', 'warning', 'critical', 'los', 'unreachable')),
    CONSTRAINT optical_power_readings_ont_chk
        CHECK (ont_index IS NULL OR ont_index BETWEEN 0 AND 255),
    CONSTRAINT optical_power_readings_source_chk
        CHECK (poll_source IN ('snmp', 'ssh', 'manual', 'tr069')),
    CONSTRAINT optical_power_readings_serial_chk
        CHECK (ont_serial_number IS NULL OR btrim(ont_serial_number) <> '')
);

CREATE INDEX IF NOT EXISTS ix_optical_power_readings_recorded
    ON optical_power_readings (recorded_at DESC);
CREATE INDEX IF NOT EXISTS ix_optical_power_readings_customer_time
    ON optical_power_readings (customer_id, recorded_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_optical_power_readings_breach
    ON optical_power_readings (recorded_at DESC, optical_status) WHERE is_threshold_breach;

COMMENT ON COLUMN optical_power_readings.is_threshold_breach IS
  'TRUE bila rx_power_dbm < -27.00 atau optical_status = los. Pemicu auto-ticket.';


-- Sesi PPPoE aktif hasil polling RouterOS (PPPoE MAC Binding & deteksi offline).
CREATE TABLE IF NOT EXISTS pppoe_sessions (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    network_router_id   BIGINT         NOT NULL,
    customer_id         BIGINT,
    username            VARCHAR(64)    NOT NULL,
    caller_mac_address  MACADDR,
    framed_ip_address   INET,
    uptime_seconds      INTEGER,
    bytes_in            BIGINT         NOT NULL DEFAULT 0,
    bytes_out           BIGINT         NOT NULL DEFAULT 0,
    session_state       VARCHAR(16)    NOT NULL DEFAULT 'active',
    started_at          TIMESTAMPTZ,
    last_seen_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
    poll_batch_ref      VARCHAR(64),

    CONSTRAINT pppoe_sessions_fk_router
        FOREIGN KEY (network_router_id) REFERENCES network_routers (id) ON DELETE CASCADE,
    CONSTRAINT pppoe_sessions_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT pppoe_sessions_username_nonempty_chk CHECK (btrim(username) <> ''),
    CONSTRAINT pppoe_sessions_uptime_chk
        CHECK (uptime_seconds IS NULL OR uptime_seconds >= 0),
    CONSTRAINT pppoe_sessions_bytes_chk
        CHECK (bytes_in >= 0 AND bytes_out >= 0),
    CONSTRAINT pppoe_sessions_state_chk
        CHECK (session_state IN ('active', 'disconnected', 'stale'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_pppoe_sessions_router_username
    ON pppoe_sessions (network_router_id, lower(username)) WHERE session_state = 'active';
CREATE INDEX IF NOT EXISTS ix_pppoe_sessions_customer
    ON pppoe_sessions (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_pppoe_sessions_seen ON pppoe_sessions (last_seen_at DESC);


-- Perintah OLT (ONT auto-provisioning via SSH/TR-069) — dijalankan worker.
CREATE TABLE IF NOT EXISTS ont_provisioning_requests (
    id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_ref        VARCHAR(64)    NOT NULL,
    customer_id        BIGINT,
    device_id          BIGINT,
    olt_id             BIGINT         NOT NULL,
    olt_port_id        BIGINT,
    ont_serial_number  VARCHAR(64)    NOT NULL,
    ont_index          INTEGER,
    pon_type           VARCHAR(16)    NOT NULL DEFAULT 'gpon',
    vlan_id            INTEGER,
    pppoe_username     VARCHAR(64),
    status             VARCHAR(16)    NOT NULL DEFAULT 'queued',
    action_job_id      BIGINT,
    olt_response_json  JSONB          NOT NULL DEFAULT '{}'::jsonb,
    attempts           SMALLINT       NOT NULL DEFAULT 0,
    max_attempts       SMALLINT       NOT NULL DEFAULT 3,
    requested_by       BIGINT,
    scheduled_at       TIMESTAMPTZ    NOT NULL DEFAULT now(),
    started_at         TIMESTAMPTZ,
    finished_at        TIMESTAMPTZ,
    error_message      VARCHAR(400),
    created_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT ont_provisioning_requests_fk_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL,
    CONSTRAINT ont_provisioning_requests_fk_device
        FOREIGN KEY (device_id) REFERENCES device_inventory (id) ON DELETE SET NULL,
    CONSTRAINT ont_provisioning_requests_fk_olt
        FOREIGN KEY (olt_id) REFERENCES olts (id) ON DELETE CASCADE,
    CONSTRAINT ont_provisioning_requests_fk_port
        FOREIGN KEY (olt_port_id) REFERENCES olt_ports (id) ON DELETE SET NULL,
    CONSTRAINT ont_provisioning_requests_fk_job
        FOREIGN KEY (action_job_id) REFERENCES network_action_jobs (id) ON DELETE SET NULL,
    CONSTRAINT ont_provisioning_requests_fk_requester
        FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT ont_provisioning_requests_ref_nonempty_chk CHECK (btrim(request_ref) <> ''),
    CONSTRAINT ont_provisioning_requests_serial_chk
        CHECK (btrim(ont_serial_number) <> ''),
    CONSTRAINT ont_provisioning_requests_vlan_chk
        CHECK (vlan_id IS NULL OR vlan_id BETWEEN 1 AND 4094),
    CONSTRAINT ont_provisioning_requests_index_chk
        CHECK (ont_index IS NULL OR ont_index BETWEEN 0 AND 255),
    CONSTRAINT ont_provisioning_requests_status_chk CHECK (status IN
        ('queued', 'running', 'succeeded', 'failed', 'dead_letter', 'cancelled')),
    CONSTRAINT ont_provisioning_requests_attempts_chk
        CHECK (attempts BETWEEN 0 AND max_attempts AND max_attempts BETWEEN 1 AND 10),
    CONSTRAINT ont_provisioning_requests_response_object_chk
        CHECK (jsonb_typeof(olt_response_json) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_ont_provisioning_requests_ref
    ON ont_provisioning_requests (request_ref);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ont_provisioning_requests_serial_active
    ON ont_provisioning_requests (olt_id, upper(ont_serial_number))
    WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS ix_ont_provisioning_requests_status
    ON ont_provisioning_requests (status, scheduled_at);


-- ============================================================================
-- 14. OUTBOX TRANSAKSIONAL (DB commit -> publisher BullMQ)
--     Webhook & cron menulis di sini DALAM transaksi yang sama; publisher
--     worker memindahkan ke BullMQ. Menjamin job tidak hilang bila Redis down.
-- ============================================================================

CREATE TABLE IF NOT EXISTS outbox_events (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id        UUID           NOT NULL DEFAULT gen_random_uuid(),
    aggregate_type  VARCHAR(48)    NOT NULL,
    aggregate_id    BIGINT         NOT NULL,
    event_type      VARCHAR(64)    NOT NULL,
    payload_json    JSONB          NOT NULL DEFAULT '{}'::jsonb,
    queue_name      VARCHAR(48),
    dedupe_key      VARCHAR(120),
    publish_state   VARCHAR(12)    NOT NULL DEFAULT 'pending',
    attempts        SMALLINT       NOT NULL DEFAULT 0,
    available_at    TIMESTAMPTZ    NOT NULL DEFAULT now(),
    published_at    TIMESTAMPTZ,
    last_error      VARCHAR(400),
    created_at      TIMESTAMPTZ    NOT NULL DEFAULT now(),

    CONSTRAINT outbox_events_aggregate_nonempty_chk CHECK (btrim(aggregate_type) <> ''),
    CONSTRAINT outbox_events_type_format_chk CHECK (event_type ~ '^[a-z][a-z0-9_.]{2,63}$'),
    CONSTRAINT outbox_events_payload_object_chk
        CHECK (jsonb_typeof(payload_json) = 'object'),
    CONSTRAINT outbox_events_state_chk
        CHECK (publish_state IN ('pending', 'processing', 'published', 'failed', 'skipped')),
    CONSTRAINT outbox_events_attempts_chk CHECK (attempts BETWEEN 0 AND 100)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_outbox_events_event_id ON outbox_events (event_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_outbox_events_dedupe
    ON outbox_events (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_outbox_events_pending
    ON outbox_events (available_at) WHERE publish_state IN ('pending', 'failed');
CREATE INDEX IF NOT EXISTS ix_outbox_events_aggregate
    ON outbox_events (aggregate_type, aggregate_id, id);


-- ============================================================================
-- 15. UTILITY FUNCTIONS (dipanggil dari raw query aplikasi)
-- ============================================================================

-- Auto-touch updated_at; trigger dipasang lewat DO-block agar file idempotent.
CREATE OR REPLACE FUNCTION fn_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END
$fn$;

COMMENT ON FUNCTION fn_touch_updated_at() IS
  'Trigger generik: set updated_at = now() pada UPDATE.';

-- Prorata (daily_actual): hari terpakai & faktor 0..1.
CREATE OR REPLACE FUNCTION fn_proration_factor(
    p_period_start DATE,
    p_period_end   DATE,
    p_min_days     SMALLINT DEFAULT 0
)
RETURNS TABLE (days_used SMALLINT, days_in_month SMALLINT, factor NUMERIC(8,5))
LANGUAGE sql
IMMUTABLE
AS $fn$
    SELECT d.days_used,
           d.days_in_month,
           CASE WHEN d.days_used < p_min_days THEN 0::numeric
                ELSE ROUND(LEAST(d.days_used::numeric / d.days_in_month::numeric, 1), 5)
           END AS factor
    FROM (
        SELECT LEAST(GREATEST(p_period_end - p_period_start + 1, 0), 31)::smallint AS days_used,
               EXTRACT(DAY FROM (date_trunc('month', p_period_start)
                                 + INTERVAL '1 month - 1 day'))::smallint AS days_in_month
    ) d
$fn$;

COMMENT ON FUNCTION fn_proration_factor(DATE, DATE, SMALLINT) IS
  'Faktor prorata 0..1 berbasis hari aktual pada bulan periode awal.';


-- Akhir masa aktif setelah perpanjangan +N bulan.
-- Basis = max(p_old_end, p_today), hasil = HARI TERAKHIR bulan tujuan.
--
-- Akhir masa aktif setelah perpanjangan +N bulan (= hari terakhir bulan tujuan).
-- Basis = max(p_old_end, p_today).
--
-- BENTUK YANG BENAR (diuji 7 kasus pada 2 instance PostgreSQL 16):
--     (date_trunc('month', base::timestamp) + ((N + 1) * INTERVAL '1 month'))::date - 1
--
-- MENGAPA bukan bentuk "alami"? PostgreSQL MENYUSUN ULANG dua operator interval
-- pada `+ INTERVAL '1 month' - INTERVAL '1 day'` saat ekspresi konstan, sehingga
-- hasilnya bisa meleset (31 Jan menjadi 31 Jan, bukan 28 Feb). Dengan membatasi
-- hanya SATU operator interval `+ (N+1) month` lalu mengurangi 1 sebagai
-- INTEGER pada DATE (bukan interval), hasilnya deterministik di semua timezone.
CREATE OR REPLACE FUNCTION fn_renewal_end_date(
    p_old_end DATE,
    p_months  INTEGER,
    p_today   DATE DEFAULT CURRENT_DATE
)
RETURNS DATE
LANGUAGE sql
IMMUTABLE
AS $fn$
    SELECT (date_trunc('month',
                       GREATEST(COALESCE(p_old_end, p_today), p_today)::timestamp)
            + ((p_months + 1) * INTERVAL '1 month'))::date - 1
$fn$;

COMMENT ON FUNCTION fn_renewal_end_date(DATE, INTEGER, DATE) IS
  'Hari terakhir bulan setelah +N bulan. 2026-01-31 + 1 = 2026-02-28.';


-- Pemasangan trigger updated_at secara idempotent (hanya tabel yang punya kolom).
DO $do_touch$
DECLARE
    t text;
    touched text := '';
BEGIN
    FOR t IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND a.attname = 'updated_at'
          AND NOT a.attisdropped
        ORDER BY c.relname
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.%I', t);
        EXECUTE format(
            'CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.%I
             FOR EACH ROW EXECUTE FUNCTION fn_touch_updated_at()', t);
        touched := touched || ' ' || t;
    END LOOP;
    RAISE NOTICE 'Trigger updated_at terpasang di:%', touched;
END
$do_touch$;


-- ============================================================================
-- 16. SEED DATA (idempotent)
-- ============================================================================

INSERT INTO roles (kode, nama, scope, permissions_json, is_system) VALUES
    ('owner',          'Owner / Direktur',      'staff',
     '["*"]'::jsonb, TRUE),
    ('admin_network',  'Admin Jaringan',        'staff',
     '["network:read","network:write","network:reload","olt:read","olt:write","ticket:read","ticket:write"]'::jsonb, TRUE),
    ('admin_billing',  'Admin Billing',         'staff',
     '["invoice:read","invoice:write","payment:read","payment:write","customer:read","customer:write","report:read"]'::jsonb, TRUE),
    ('staff_finance',  'Staff Keuangan',        'staff',
     '["invoice:read","payment:read","payment:write","report:read"]'::jsonb, TRUE),
    ('staff_cs',       'Staff Customer Service','staff',
     '["customer:read","customer:write","ticket:read","ticket:write","invoice:read"]'::jsonb, TRUE),
    ('technician',     'Teknisi Lapangan',      'staff',
     '["ticket:read","ticket:write","inventory:read","inventory:write","installation:write"]'::jsonb, TRUE),
    ('warehouse',      'Staff Gudang',          'staff',
     '["inventory:read","inventory:write"]'::jsonb, TRUE),
    ('agent',          'Mitra / Reseller',      'agent',
     '["customer:read","wallet:read","commission:read"]'::jsonb, TRUE),
    ('customer',       'Pelanggan',             'customer',
     '["self:read","self:pay"]'::jsonb, TRUE)
ON CONFLICT (kode) DO NOTHING;

INSERT INTO payment_channels (kode, nama, provider, channel_kind, admin_fee_idr, sort_order) VALUES
    ('VA_BCA',        'Virtual Account BCA',      'midtrans',      'virtual_account', 4000, 10),
    ('VA_BRI',        'Virtual Account BRI',      'midtrans',      'virtual_account', 4000, 20),
    ('VA_MANDIRI',    'Virtual Account Mandiri',  'midtrans',      'virtual_account', 4000, 30),
    ('QRIS',          'QRIS Midtrans',            'midtrans',      'qris',            1200, 40),
    ('BANK_BCA_MUTASI','Transfer BCA (mutasi)',   'moota',         'bank_transfer',   0,    50),
    ('BANK_MANDIRI_MUTASI','Transfer Mandiri (mutasi)','cekmutasi', 'bank_transfer',   0,    60),
    ('CASH_KASIR',    'Bayar Tunai Kasir',        'manual_cash',   'cash',            0,    70),
    ('AGENT_WALLET',  'Saldo Dompet Agen',        'agent_wallet',  'wallet',          0,    80)
ON CONFLICT (kode) DO NOTHING;

INSERT INTO isolation_methods
    (kode, nama, mekanisme, isolir_profile_name, isolir_walled_garden_json, walled_garden_duration_sec)
VALUES
    ('PPP_PROFILE_ISOLIR', 'Isolir via profile PPPoE',
     'pppoe_profile', 'ISOLIR', '[]'::jsonb, 172800),
    ('WALLED_GARDEN_24H', 'Walled garden 24 jam',
     'thread_tarpit', 'ISOLIR', '["pay.royalnet.id","wa.me","google.com"]'::jsonb, 86400)
ON CONFLICT (kode) DO NOTHING;

INSERT INTO inventory_action_types (kode, keterangan, affects_stock) VALUES
    ('INBOUND_PURCHASE',  'Barang masuk dari pembelian',            TRUE),
    ('STOCK_ASSIGN_TECH','Ambil perangkat ke teknisi',              TRUE),
    ('INSTALL_CUSTOMER',  'Dipasang di rumah pelanggan',            TRUE),
    ('RETURN_TECH',       'Dikembalikan teknisi ke gudang',         TRUE),
    ('RETURN_CUSTOMER',   'Ditarik dari pelanggan (dismantle)',     TRUE),
    ('SENT_REPAIR',       'Dikirim ke vendor untuk perbaikan',      TRUE),
    ('REPAIR_BACK',       'Kembali dari perbaikan',                 TRUE),
    ('WRITE_OFF',         'Hilang / rusak berat (write-off)',       TRUE)
ON CONFLICT (kode) DO NOTHING;

INSERT INTO device_categories (kode, nama, requires_serial, requires_mac) VALUES
    ('ONT',        'Optical Network Terminal (modem)',     TRUE,  FALSE),
    ('ROUTER',     'Router pelanggan',                     TRUE,  TRUE),
    ('SWITCH',     'Switch access',                        TRUE,  TRUE),
    ('OLT',        'Optical Line Terminal',                TRUE,  TRUE),
    ('SPAREPART',  'Sparepart perangkat',                  TRUE,  FALSE)
ON CONFLICT (kode) DO NOTHING;

INSERT INTO ticket_categories
    (kode, nama, kategori, sla_minutes, default_priority, auto_created_rule, consumables_json)
VALUES
    ('optical_los',      'Redaman LOS (kabel putus)', 'network',      240, 'high',     'optical_los',
     '[]'::jsonb),
    ('optical_low_rx',   'Rx Power rendah (< -27 dBm)', 'network',    480, 'medium',   'optical_low_rx',
     '[]'::jsonb),
    ('pppoe_offline',    'PPPoE tidak online',        'network',      240, 'high',     'pppoe_offline',
     '[]'::jsonb),
    ('manual_installation','Instalasi baru',          'installation', 1440, 'medium',  'manual',
     '[{"consumable_kode":"KABEL_DROP_100","qty":1}]'::jsonb),
    ('manual_billing',   'Keluhan billing',           'billing',      720, 'low',      'manual',
     '[]'::jsonb)
ON CONFLICT (kode) DO NOTHING;

-- Template WhatsApp: variabel memakai placeholder {{nama}} {{invoice_number}} dst.
INSERT INTO notification_templates (kode, channel, event_key, bahasa, subject, body, variables_json)
VALUES
    ('invoice_due_h3', 'whatsapp', 'invoice_due_h3', 'id',
     'Pengingat tagihan H-3',
     'Halo {{nama}}, tagihan internet Anda {{invoice_number}} sebesar Rp {{amount}} jatuh tempo {{due_date}}. Bayar: {{payment_link}}',
     '["nama","invoice_number","amount","due_date","payment_link"]'::jsonb),
    ('invoice_due_h1', 'whatsapp', 'invoice_due_h1', 'id',
     'Pengingat tagihan H-1',
     'Halo {{nama}}, besok tagihan {{invoice_number}} (Rp {{amount}}) jatuh tempo. Segera bayar agar layanan tidak terisolir. {{payment_link}}',
     '["nama","invoice_number","amount","payment_link"]'::jsonb),
    ('invoice_paid',   'whatsapp', 'invoice_paid', 'id',
     'Resi pembayaran',
     'Terima kasih {{nama}}! Pembayaran {{invoice_number}} sebesar Rp {{amount}} sudah kami terima. Layanan aktif s/d {{subscription_end_date}}.',
     '["nama","invoice_number","amount","subscription_end_date"]'::jsonb),
    ('isolation_warning', 'whatsapp', 'isolation_warning', 'id',
     'Peringatan isolir',
     'Halo {{nama}}, layanan Anda akan diisolir karena tagihan {{invoice_number}} belum dibayar. Gunakan menu "Janji Bayar" di dashboard untuk perpanjangan sementara.',
     '["nama","invoice_number"]'::jsonb),
    ('ticket_resolved', 'whatsapp', 'ticket_resolved', 'id',
     'Tiket selesai',
     'Tiket {{ticket_number}} sudah selesai ditangani. Terima kasih atas kesabarannya. {{resolution_note}}',
     '["ticket_number","resolution_note"]'::jsonb)
ON CONFLICT (kode, channel, bahasa) DO NOTHING;

INSERT INTO whatsapp_devices (kode, nama, device_mode, session_status, daily_limit, rate_per_minute, is_default)
VALUES ('wa_main', 'Gateway Utama', 'baileys', 'disconnected', 500, 20, TRUE)
ON CONFLICT (kode) DO NOTHING;


-- ============================================================================
-- 17. OPERATIONAL VIEWS (read-only; dipakai dashboard/worker)
-- ============================================================================

-- Kandidat isolir: aktif, sudah jatuh tempo, bukan sedang janji bayar.
CREATE OR REPLACE VIEW v_isolate_candidates AS
SELECT c.id                AS customer_id,
       c.customer_code,
       c.full_name,
       c.phone,
       c.network_router_id,
       c.pppoe_username,
       c.subscription_end_date,
       i.id                AS invoice_id,
       i.invoice_number,
       i.total_idr,
       i.due_date,
       (CURRENT_DATE - i.due_date) AS days_overdue
FROM customers c
JOIN LATERAL (
    SELECT inv.id, inv.invoice_number, inv.total_idr, inv.due_date
    FROM invoices inv
    WHERE inv.customer_id = c.id
      AND inv.invoice_status IN ('issued', 'pending', 'partial')
    ORDER BY inv.due_date ASC
    LIMIT 1
) i ON TRUE
WHERE c.customer_status = 'active'
  AND c.isolate_status = 'normal'
  AND c.deleted_at IS NULL
  AND c.subscription_end_date < CURRENT_DATE
  AND (c.promise_to_pay_until IS NULL OR c.promise_to_pay_until < now());

COMMENT ON VIEW v_isolate_candidates IS
  'Sumber job isolasi cron. WAJIB dibaca per-batch (LIMIT) + idempotency_key.';


-- Kandidat un-isolir: terisolir tapi tidak lagi punya tagihan jatuh tempo.
CREATE OR REPLACE VIEW v_unisolate_candidates AS
SELECT c.id AS customer_id,
       c.customer_code,
       c.network_router_id,
       c.pppoe_username,
       c.plan_id
FROM customers c
WHERE c.isolate_status <> 'normal'
  AND c.customer_status = 'active'
  AND c.deleted_at IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM invoices inv
      WHERE inv.customer_id = c.id
        AND inv.invoice_status IN ('issued', 'pending', 'partial')
        AND inv.due_date < CURRENT_DATE
  );


-- Port ODP tersedia untuk self-registration (dengan jarak haversine).
-- Panggil: SELECT * FROM fn_nearest_available_odp(-6.9, 107.6, 500);
CREATE OR REPLACE FUNCTION fn_nearest_available_odp(
    p_lat        NUMERIC,
    p_long       NUMERIC,
    p_radius_m   INTEGER DEFAULT 1000,
    p_limit      INTEGER DEFAULT 5
)
RETURNS TABLE (
    optical_point_id BIGINT,
    kode             VARCHAR(32),
    nama             VARCHAR(120),
    port_capacity    SMALLINT,
    port_used        SMALLINT,
    port_free        SMALLINT,
    distance_m       NUMERIC
)
LANGUAGE sql
STABLE
AS $fn$
    SELECT op.id,
           op.kode,
           op.nama,
           op.port_capacity,
           op.port_used,
           (op.port_capacity - op.port_used - op.port_reserved)::smallint AS port_free,
           ROUND((6371000 * acos(
               LEAST(1, GREATEST(-1,
                   cos(radians(p_lat)) * cos(radians(op.latitude))
                   * cos(radians(op.longitude) - radians(p_long))
                   + sin(radians(p_lat)) * sin(radians(op.latitude))
               ))
           ))::numeric, 2) AS distance_m
    FROM optical_points op
    WHERE op.status = 'active'
      AND op.allow_new_registration
      AND op.latitude IS NOT NULL
      AND op.longitude IS NOT NULL
      AND op.port_capacity > op.port_used + op.port_reserved
    ORDER BY distance_m ASC
    LIMIT p_limit
$fn$;

COMMENT ON FUNCTION fn_nearest_available_odp(NUMERIC, NUMERIC, INTEGER, INTEGER) IS
  'ODP terdekat dengan port tersedia. p_radius_m didokumentasikan; filter jarak dilakukan pemanggil.';


-- Inventaris ringkas (dipakai dashboard gudang & pengujian).
CREATE OR REPLACE VIEW v_device_stock_summary AS
SELECT dc.kode                                   AS device_category,
       di.device_status,
       w.kode                                    AS warehouse_code,
       count(*)                                  AS device_count,
       count(*) FILTER (WHERE di.is_faulty)      AS faulty_count
FROM device_inventory di
JOIN device_categories dc ON dc.id = di.device_category_id
LEFT JOIN warehouses w ON w.id = di.warehouse_id
WHERE di.deleted_at IS NULL
GROUP BY dc.kode, di.device_status, w.kode;


-- Saldo consumable terkini per gudang (dari ledger terakhir).
CREATE OR REPLACE VIEW v_consumable_stock AS
SELECT c.id           AS consumable_id,
       c.kode,
       c.nama,
       c.kategori,
       c.satuan,
       w.id           AS warehouse_id,
       w.kode         AS warehouse_code,
       COALESCE((
           SELECT ci.stock_after_qty
           FROM consumable_inventory ci
           WHERE ci.consumable_id = c.id
             AND ci.warehouse_id = w.id
           ORDER BY ci.occurred_at DESC, ci.id DESC
           LIMIT 1
       ), 0)          AS stock_qty,
       c.stok_minimum
FROM consumables c
CROSS JOIN warehouses w
WHERE c.is_active AND w.is_active;


-- Menandai lead "menunggu instalasi" yang sudah masuk waiting list (dashboard).
CREATE OR REPLACE VIEW v_registration_pipeline AS
SELECT rl.assign_status,
       count(*)                                         AS total_leads,
       count(*) FILTER (WHERE rl.optical_point_id IS NOT NULL) AS with_odp,
       min(rl.created_at)                               AS oldest_created_at,
       max(rl.created_at)                               AS newest_created_at
FROM registrations_leads rl
WHERE rl.deleted_at IS NULL
GROUP BY rl.assign_status;


-- ============================================================================
-- 18. COMPATIBILITY / OPTIONAL: TimescaleDB hypertable (di-gate).
--     DDL inti tidak bergantung padanya. Community edition (Apache-2.0);
--     fitur lanjutan (compression/retention policy) berlisensi TSL.
-- ============================================================================
DO $do_ts$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    PERFORM create_hypertable(
        'optical_power_readings', 'recorded_at',
        chunk_time_interval => INTERVAL '7 days',
        if_not_exists => TRUE, migrate_data => TRUE);
    RAISE NOTICE 'optical_power_readings diubah menjadi hypertable';
  ELSE
    RAISE NOTICE 'TimescaleDB tidak terpasang: optical_power_readings tetap tabel biasa';
  END IF;
EXCEPTION
  WHEN undefined_function OR insufficient_privilege THEN
    RAISE NOTICE 'create_hypertable tidak tersedia; lewati';
END
$do_ts$;


-- ============================================================================
-- 19. INVENTORY OBJEK (untuk smoke-test & dokumentasi arsitektur)
-- ============================================================================

CREATE OR REPLACE VIEW v_schema_inventory AS
SELECT 'table' AS object_kind, count(*) AS object_count
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
UNION ALL
SELECT 'view', count(*)
FROM information_schema.views WHERE table_schema = 'public'
UNION ALL
SELECT 'index', count(*)
FROM pg_indexes WHERE schemaname = 'public'
UNION ALL
SELECT 'constraint', count(*)
FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
WHERE n.nspname = 'public'
UNION ALL
SELECT 'function', count(*)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
UNION ALL
SELECT 'trigger', count(*)
FROM information_schema.triggers WHERE trigger_schema = 'public';

COMMENT ON VIEW v_schema_inventory IS
  'Ringkasan jumlah objek. Dipakai smoke-test pasca-migrasi.';

COMMIT;
