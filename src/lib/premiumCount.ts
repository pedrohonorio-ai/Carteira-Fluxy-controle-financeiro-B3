/**
 * Contagem de usuários Premium para o painel admin.
 *
 * Premium tem duas fontes (leitura dupla da migração — docs/
 * entitlements.md): o flag legado `premium` no perfil e o direito novo
 * em `entitlements/{uid}` (status active e não expirado; vitalício
 * fundador não expira). Contar só o flag subcontava quem comprou pelo
 * fluxo novo. Função pura para teste sem Firestore.
 */

export interface PremiumUserLike {
  uid?: string;
  premium?: boolean;
}

export interface EntitlementLike {
  uid: string;
  product?: string;
  status?: string;
  /** ISO string, Date ou Timestamp do Firestore ({ toDate() }). */
  expiresAt?: unknown;
}

function expiresAtMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  if (value instanceof Date) return value.getTime();
  const toDate = (value as { toDate?: unknown }).toDate;
  if (typeof toDate === 'function') {
    const d = (toDate as () => Date).call(value);
    return d instanceof Date ? d.getTime() : null;
  }
  return null;
}

export function isEntitlementActive(
  e: EntitlementLike,
  now: Date = new Date(),
): boolean {
  if (e.status !== 'active') return false;
  if (e.product === 'founder-lifetime') return true; // vitalício não expira
  const exp = expiresAtMs(e.expiresAt);
  return exp === null || exp > now.getTime();
}

export function countPremiumUsers(
  users: PremiumUserLike[],
  entitlements: EntitlementLike[],
  now: Date = new Date(),
): number {
  const activeUids = new Set(
    entitlements.filter((e) => isEntitlementActive(e, now)).map((e) => e.uid),
  );
  return users.filter((u) => u.premium === true || (u.uid && activeUids.has(u.uid)))
    .length;
}
