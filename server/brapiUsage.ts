/**
 * Contador mensal de requisições à brapi.dev + política de degradação.
 *
 * O plano gratuito tem 1.000 req/mês compartilhadas por TODOS os usuários
 * (cache no servidor). Sem contador, a cota acaba em silêncio no meio do
 * beta — foi o alerta do follow-up 5 da validação com o Claude:
 * - alerta em log ao cruzar 600 req (60%): gatilho para assinar o Startup
 *   (R$ 99,99/mês) antes de ativar o primeiro Premium pago;
 * - a partir de 80% (800), degradação graciosa: servir cache vencido com
 *   carimbo "atualizado em" em vez de gastar o resto da cota;
 * - fundamentos/proventos com TTL diário (ver server/brapi.ts).
 *
 * Persistência: arquivo JSON local (BRAPI_USAGE_FILE ou
 * ./.brapi-usage.json). Sobrevive a restart do processo na mesma
 * instância; NÃO sobrevive a redeploy nem soma entre instâncias do Cloud
 * Run — com maxInstances baixo no beta isso é aceitável e documentado.
 * Contador compartilhado de verdade pediria Firestore via Admin (ADC no
 * Cloud Run), fica para quando houver credencial em produção.
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export const BRAPI_MONTHLY_LIMIT = Number(process.env.BRAPI_MONTHLY_LIMIT || 1000);
export const BRAPI_ALERT_RATIO = 0.6;
export const BRAPI_DEGRADE_RATIO = 0.8;

export interface BrapiUsage {
  month: string; // YYYY-MM (America/Sao_Paulo)
  count: number;
  limit: number;
  ratio: number;
  alert: boolean; // >= 60%
  degraded: boolean; // >= 80%: servir cache vencido
}

function currentMonth(now: Date): string {
  // Mês no fuso do usuário brasileiro, sem depender do TZ do servidor.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).format(now);
  return parts; // YYYY-MM
}

export class BrapiUsageCounter {
  private month: string;
  private count: number;
  private alerted: boolean;
  private readonly file: string | null;
  private readonly limit: number;
  private readonly now: () => Date;

  constructor(options: { file?: string | null; limit?: number; now?: () => Date } = {}) {
    this.file = options.file === undefined ? process.env.BRAPI_USAGE_FILE || './.brapi-usage.json' : options.file;
    this.limit = options.limit ?? BRAPI_MONTHLY_LIMIT;
    this.now = options.now ?? (() => new Date());
    this.month = currentMonth(this.now());
    this.count = 0;
    this.alerted = false;
    this.load();
  }

  private load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as {
        month?: string;
        count?: number;
        alerted?: boolean;
      };
      if (raw.month === this.month && typeof raw.count === 'number') {
        this.count = raw.count;
        this.alerted = raw.alerted === true;
      }
    } catch {
      // Sem arquivo (primeiro boot) ou ilegível: começa do zero em memória.
    }
  }

  private persist() {
    if (!this.file) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ month: this.month, count: this.count, alerted: this.alerted }));
      renameSync(tmp, this.file);
    } catch (e) {
      console.warn('brapi: não foi possível persistir o contador de uso:', e);
    }
  }

  private rollMonthIfNeeded() {
    const month = currentMonth(this.now());
    if (month !== this.month) {
      this.month = month;
      this.count = 0;
      this.alerted = false;
      this.persist();
    }
  }

  /** Registra uma requisição real à brapi (tentativa conta: conservador). */
  record(): BrapiUsage {
    this.rollMonthIfNeeded();
    this.count += 1;
    const usage = this.usage();
    if (usage.alert && !this.alerted) {
      this.alerted = true;
      console.warn(
        `[brapi] ALERTA DE COTA: ${this.count}/${this.limit} requisições em ${this.month} ` +
          `(${(usage.ratio * 100).toFixed(0)}%). Gatilho do plano Startup (R$ 99,99/mês) ` +
          `antes de ativar o primeiro Premium pago — ver docs/decisoes.md.`,
      );
    }
    if (usage.degraded && this.count % 50 === 0) {
      console.warn(
        `[brapi] Degradação ativa: ${this.count}/${this.limit} em ${this.month} — ` +
          `servindo cache vencido com carimbo de atualização.`,
      );
    }
    this.persist();
    return usage;
  }

  usage(): BrapiUsage {
    this.rollMonthIfNeeded();
    const ratio = this.limit > 0 ? this.count / this.limit : 1;
    return {
      month: this.month,
      count: this.count,
      limit: this.limit,
      ratio,
      alert: ratio >= BRAPI_ALERT_RATIO,
      degraded: ratio >= BRAPI_DEGRADE_RATIO,
    };
  }
}

let singleton: BrapiUsageCounter | null = null;

export function brapiUsageCounter(): BrapiUsageCounter {
  if (!singleton) singleton = new BrapiUsageCounter();
  return singleton;
}

export function getBrapiUsage(): BrapiUsage {
  return brapiUsageCounter().usage();
}
