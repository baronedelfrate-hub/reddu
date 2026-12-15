// Regras de "a loja está aberta?" compartilhadas entre o painel (botão do cabeçalho) e o cardápio público.
//
// O botão Abrir/Fechar do cabeçalho grava cardapio_config.loja_status_manual ('fechada' | 'aberta') junto com
// loja_status_manual_em (o dia, AAAA-MM-DD, em que o ajuste foi feito). O ajuste vale só até o fim desse dia:
// no dia seguinte a loja volta a seguir os horários sozinha. Ajustes antigos, sem a data, continuam valendo.

export const hojeLocalISO = (agora = new Date()) =>
  `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}`;

/** Devolve 'fechada' | 'aberta' | null: o ajuste manual que ainda vale hoje. */
export function ajusteManualVigente(config, agora = new Date()) {
  const manual = config?.loja_status_manual || null;
  if (!manual) return null;
  const em = config?.loja_status_manual_em;
  return !em || em === hojeLocalISO(agora) ? manual : null;
}

/** Pelo horário de funcionamento cadastrado, a loja estaria aberta agora? (sem horários = não restringe) */
export function abertaPeloHorario(config, agora = new Date()) {
  const horarios = config?.horarios;
  if (!horarios) return true;
  const h = horarios[agora.getDay()];
  if (!h || !h.ativo) return false;
  const hhmm = agora.toTimeString().slice(0, 5);
  return hhmm >= h.abertura && hhmm <= h.fechamento;
}

/** Status real: ajuste manual do dia, senão o horário. */
export function lojaAbertaAgora(config, agora = new Date()) {
  const manual = ajusteManualVigente(config, agora);
  if (manual === 'fechada') return false;
  if (manual === 'aberta') return true;
  return abertaPeloHorario(config, agora);
}
