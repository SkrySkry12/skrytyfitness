import pg from "pg";
const { Pool } = pg;

// Return DATE columns as plain "YYYY-MM-DD" strings (avoids timezone shifts in JS Date).
pg.types.setTypeParser(1082, v => v);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    "Brak DATABASE_URL. Skonfiguruj PostgreSQL w Coolify i ustaw DATABASE_URL na adres bazy (host kontenera/usługi, nie localhost), np. postgresql://fitness:HASLO@postgres:5432/fitness."
  );
}

export const pool = new Pool({
  connectionString: databaseUrl,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000
});

// An idle client error must never crash the whole process.
pool.on("error", err => console.error("[DB POOL ERROR]", err.message));

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS entries (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entry_date DATE NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('weight','waist','water','food','workout','note')),
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS entries_user_date_idx ON entries(user_id, entry_date DESC);
    CREATE INDEX IF NOT EXISTS entries_user_kind_date ON entries(user_id, kind, entry_date DESC);
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      subscription JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS push_reminders_sent (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reminder_date DATE NOT NULL,
      reminder_time TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id, reminder_date, reminder_time)
    );
    -- 2.5.0: registration, e-mail verification, roles
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_token VARCHAR(128);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';
    -- 2.5.1: e-mail change awaiting confirmation
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (LOWER(email)) WHERE email IS NOT NULL;
    -- 2.5.0: user-defined workout plans
    CREATE TABLE IF NOT EXISTS user_plans (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_plans_user_idx ON user_plans(user_id);
    -- 2.6.0: share codes + profile
    CREATE TABLE IF NOT EXISTS share_codes (
      id SERIAL PRIMARY KEY,
      code VARCHAR(8) UNIQUE NOT NULL,
      creator_id INT REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(10) NOT NULL CHECK (type IN ('workout','plan','meal')),
      payload JSONB NOT NULL,
      uses_left INT,
      uses_total INT NOT NULL DEFAULT 0,
      label TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS share_codes_creator_idx ON share_codes(creator_id);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name VARCHAR(50);
    -- 2.7.0: premium themes
    ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_themes BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_food_share BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE share_codes DROP CONSTRAINT IF EXISTS share_codes_type_check;
    ALTER TABLE share_codes ADD CONSTRAINT share_codes_type_check CHECK (type IN ('workout','plan','meal'));
    CREATE TABLE IF NOT EXISTS supplements (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      dose TEXT,
      unit TEXT DEFAULT 'g',
      reminder_times TEXT[],
      notes TEXT,
      active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS supplements_user_idx ON supplements(user_id);
    CREATE TABLE IF NOT EXISTS supplement_reminders_sent (
      supplement_id INTEGER NOT NULL REFERENCES supplements(id) ON DELETE CASCADE,
      reminder_date DATE NOT NULL,
      reminder_time TEXT NOT NULL,
      PRIMARY KEY (supplement_id, reminder_date, reminder_time)
    );
    CREATE TABLE IF NOT EXISTS supplement_taken_log (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      supplement_id INTEGER REFERENCES supplements(id) ON DELETE CASCADE,
      taken_date DATE NOT NULL DEFAULT CURRENT_DATE,
      taken_time TEXT,
      UNIQUE(user_id, supplement_id, taken_date, taken_time)
    );
    CREATE TABLE IF NOT EXISTS user_foods (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kcal_per_100g NUMERIC,
      protein_per_100g NUMERIC,
      carbs_per_100g NUMERIC,
      fat_per_100g NUMERIC,
      default_portion INTEGER DEFAULT 100,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_foods_user_idx ON user_foods(user_id);
    ALTER TABLE user_foods ADD COLUMN IF NOT EXISTS ean TEXT;
    CREATE TABLE IF NOT EXISTS recipes (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      servings INTEGER DEFAULT 1,
      kcal_per_serving NUMERIC,
      protein_per_serving NUMERIC,
      carbs_per_serving NUMERIC,
      fat_per_serving NUMERIC,
      ingredients TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS recipes_user_idx ON recipes(user_id);
  `);
}
