/**
 * Eventos de ativação + feedback (Onda A, rodada 6). Funções puras,
 * sem Firebase/React.
 *
 * Ativação = os 4 marcos que mostram que o usuário chegou ao valor do
 * Fluxy: importou a carteira, conferiu os números, viu os proventos e
 * recebeu o resumo mensal. Só registra COM consentimento explícito
 * (`consent === true`) e só a PRIMEIRA vez de cada evento (data ISO) —
 * é métrica de funil, não rastreamento de uso contínuo. O estado vive
 * no doc do próprio usuário; sem consentimento, nada é gravado.
 */

export type ActivationEvent =
  | 'importou'
  | 'conferiu'
  | 'viu_proventos'
  | 'recebeu_resumo';

export const ACTIVATION_EVENTS: ActivationEvent[] = [
  'importou',
  'conferiu',
  'viu_proventos',
  'recebeu_resumo',
];

/** Evento → ISO da primeira vez que aconteceu. */
export type ActivationState = Partial<Record<ActivationEvent, string>>;

/** Só registra com consentimento dado e evento ainda não registrado. */
export function shouldRecordActivation(
  state: ActivationState | null | undefined,
  event: ActivationEvent,
  consent: boolean | null | undefined,
): boolean {
  return consent === true && !state?.[event];
}

/**
 * Novo estado com o evento registrado em `atIso`. Não sobrescreve a
 * primeira vez: evento já registrado volta como estava (cópia nova).
 */
export function recordActivation(
  state: ActivationState | null | undefined,
  event: ActivationEvent,
  atIso: string,
): ActivationState {
  const current: ActivationState = { ...(state ?? {}) };
  if (!current[event]) current[event] = atIso;
  return current;
}

export function activationProgress(state: ActivationState | null | undefined): {
  feitos: ActivationEvent[];
  faltam: ActivationEvent[];
  completo: boolean;
} {
  const feitos = ACTIVATION_EVENTS.filter((e) => Boolean(state?.[e]));
  const faltam = ACTIVATION_EVENTS.filter((e) => !state?.[e]);
  return { feitos, faltam, completo: faltam.length === 0 };
}

// ---------------------------------------------------------------------------
// Feedback do usuário
// ---------------------------------------------------------------------------

export type FeedbackTipo = 'duvida' | 'sugestao' | 'problema' | 'outro';

const FEEDBACK_TIPOS: FeedbackTipo[] = ['duvida', 'sugestao', 'problema', 'outro'];

/**
 * Valida o feedback antes de gravar: mensagem com trim entre 3 e 2000
 * caracteres (senão null — não grava lixo nem texto gigante); tipo
 * fora da lista vira 'outro' em vez de derrubar o envio.
 */
export function sanitizeFeedback(input: {
  tipo?: unknown;
  mensagem?: unknown;
}): { tipo: FeedbackTipo; mensagem: string } | null {
  if (!input || typeof input.mensagem !== 'string') return null;
  const mensagem = input.mensagem.trim();
  if (mensagem.length < 3 || mensagem.length > 2000) return null;
  const tipo = FEEDBACK_TIPOS.includes(input.tipo as FeedbackTipo)
    ? (input.tipo as FeedbackTipo)
    : 'outro';
  return { tipo, mensagem };
}
