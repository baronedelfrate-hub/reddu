import { invocarFuncao } from '@/lib/invocarFuncao';

// Integração de boletos com o Sicredi (Edge Function `sicredi-cobranca`).
const chamar = (corpo) => invocarFuncao('sicredi-cobranca', corpo);

export const sicredi = {
  status: () => chamar({ action: 'status' }),
  salvarConfig: (dados) => chamar({ action: 'salvar_config', ...dados }),
  testarConexao: () => chamar({ action: 'testar_conexao' }),
  emitirBoleto: (cobrancaId) => chamar({ action: 'emitir_boleto', cobranca_id: cobrancaId }),
  segundaVia: (cobrancaId) => chamar({ action: 'segunda_via', cobranca_id: cobrancaId }),
  consultar: (cobrancaId) => chamar({ action: 'consultar', cobranca_id: cobrancaId }),
  cancelarBoleto: (cobrancaId) => chamar({ action: 'baixar_boleto', cobranca_id: cobrancaId }),
  webhookStatus: () => chamar({ action: 'webhook_status' }),
  registrarWebhook: () => chamar({ action: 'registrar_webhook' }),
  sincronizarPagamentos: (dias = 3) => chamar({ action: 'sincronizar_pagamentos', dias }),
};

// Abre o PDF (base64) numa nova aba.
export function abrirPdfBase64(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const w = window.open(url, '_blank', 'noopener');
  if (!w) { const a = document.createElement('a'); a.href = url; a.download = 'boleto.pdf'; document.body.appendChild(a); a.click(); a.remove(); }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
