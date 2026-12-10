// supabase/functions/sicredi-webhook/index.ts
//
// Recebe o aviso de pagamento (webhook) da API de Cobrança do Sicredi e dá baixa na cobrança.
// Deploy com "Verify JWT" DESLIGADO (o Sicredi chama sem login; o manual diz que, por enquanto, o webhook não tem autenticação).
//
// SEGURANÇA: como qualquer pessoa poderia chamar esta URL, NÃO confiamos no conteúdo do aviso. Ele só serve de gatilho:
// confirmamos de verdade no Sicredi (consulta de boletos liquidados do dia, com as credenciais da empresa) e só então
// damos baixa, e só na cobrança que tem exatamente esse nosso número. O valor gravado é o que o Sicredi confirma.
//
// Resposta: sempre 200 (o Sicredi só espera 200 em até 10 s); o resultado de cada aviso fica em sicredi_eventos.
// Avisos tratados: LIQUIDACAO_PIX / _REDE / _COMPE_H5 / _H6 / _H8 / _CARTORIO  e  ESTORNO_LIQUIDACAO_REDE.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import {
  ErroSicredi, type ConfigSicredi, garantirToken, salvarTokens, liquidadosDoDia, baixarCobrancasPagas,
} from '../_shared/sicredi.ts';

const ok = (body: unknown = { ok: true }) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const somaDias = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// "dataEvento":[2024,3,20,11,40,39,24000000] -> 2024-03-20
function dataDoEvento(v: unknown): string | null {
  if (Array.isArray(v) && v.length >= 3) {
    const [a, m, d] = v.map((x) => Number(x));
    if (a > 2000 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return ok({ ok: true });
  const svc = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
  let empresaId: string | null = null;
  let evento: any = null;
  let resultado = 'ignorado';
  try {
    evento = await req.json().catch(() => null);
    if (!evento || typeof evento !== 'object') return ok({ ok: true, skipped: 'sem corpo' });

    const agencia = soDigitos(evento.agencia), posto = soDigitos(evento.posto), benef = soDigitos(evento.beneficiario);
    const nossoNumero = soDigitos(evento.nossoNumero);
    const movimento = String(evento.movimento ?? '').toUpperCase().slice(0, 40);
    const idEvento = evento.idEventoWebhook ? String(evento.idEventoWebhook).slice(0, 80) : null;
    if (agencia.length !== 4 || posto.length !== 2 || benef.length !== 5 || nossoNumero.length !== 9) {
      return ok({ ok: true, skipped: 'aviso incompleto' });
    }

    // empresa dona desse beneficiário (produção; o teste não recebe webhook)
    const { data: cfg } = await svc.from('sicredi_config').select('*')
      .eq('cooperativa', agencia).eq('posto', posto).eq('codigo_beneficiario', benef).eq('ambiente', 'producao').maybeSingle();
    if (!cfg) return ok({ ok: true, skipped: 'beneficiário não cadastrado' });
    empresaId = cfg.empresa_id;

    // o mesmo aviso reenviado não é processado duas vezes
    if (idEvento) {
      const { error: dupErr } = await svc.from('sicredi_eventos').insert({
        empresa_id: empresaId, id_evento: idEvento, nosso_numero: nossoNumero, movimento, resultado: 'recebido', payload: evento,
      });
      if (dupErr) {
        if (String((dupErr as any).code) === '23505') return ok({ ok: true, skipped: 'aviso repetido' });
        console.error('[sicredi-webhook] log:', (dupErr as any).code);
      }
    }

    const { data: cob } = await svc.from('cobrancas').select('id, status, valor')
      .eq('empresa_id', empresaId).eq('provedor', 'sicredi').eq('provedor_ambiente', 'producao').eq('provedor_id', nossoNumero).maybeSingle();
    if (!cob) { resultado = 'boleto sem cobrança'; return ok({ ok: true, skipped: resultado }); }

    const config = cfg as ConfigSicredi;
    const salvar = salvarTokens(svc, empresaId as string);

    if (movimento.startsWith('LIQUIDACAO')) {
      if (cob.status !== 'aberto') { resultado = `cobrança já ${cob.status}`; return ok({ ok: true, skipped: resultado }); }
      const dia = dataDoEvento(evento.dataEvento) ?? new Date().toISOString().slice(0, 10);
      const token = await garantirToken(config, salvar);
      // pagamento por Pix em fim de semana aparece com a data do próximo dia útil: olha o dia do aviso e os 3 seguintes
      let confirmado = false;
      for (let i = 0; i < 4 && !confirmado; i++) {
        const liq = await liquidadosDoDia(config, token, somaDias(dia, i));
        const dele = liq.filter((l) => l.nossoNumero === nossoNumero);
        if (dele.length) {
          const r = await baixarCobrancasPagas(svc, empresaId as string, 'producao', dele);
          confirmado = true;
          resultado = r.baixadas > 0 ? 'baixada' : 'já estava baixada';
        }
      }
      if (!confirmado) resultado = 'não confirmado no Sicredi';
    } else if (movimento === 'ESTORNO_LIQUIDACAO_REDE') {
      // só reabre se o Sicredi realmente não mostra mais o boleto como liquidado
      if (cob.status !== 'pago') { resultado = `cobrança ${cob.status}`; return ok({ ok: true, skipped: resultado }); }
      const dia = dataDoEvento(evento.dataEvento) ?? new Date().toISOString().slice(0, 10);
      const token = await garantirToken(config, salvar);
      const liq = await liquidadosDoDia(config, token, dia);
      if (liq.some((l) => l.nossoNumero === nossoNumero)) { resultado = 'estorno não confirmado'; }
      else {
        await svc.from('cobrancas').update({ status: 'aberto', pago_em: null, valor_pago: null, forma_recebimento: null, updated_at: new Date().toISOString() })
          .eq('id', cob.id).eq('empresa_id', empresaId).eq('status', 'pago');
        resultado = 'reaberta (estorno)';
      }
    } else {
      resultado = `movimento ${movimento || '?'} ignorado`;
    }
    return ok({ ok: true, resultado });
  } catch (e) {
    resultado = e instanceof ErroSicredi ? `erro: ${e.message.slice(0, 120)}` : 'erro inesperado';
    console.error('[sicredi-webhook]', resultado);
    return ok({ ok: false, resultado });
  } finally {
    // registra o resultado (sem o segredo: o payload é só o aviso do Sicredi)
    try {
      const idEvento = evento?.idEventoWebhook ? String(evento.idEventoWebhook).slice(0, 80) : null;
      if (idEvento && empresaId) {
        await svc.from('sicredi_eventos').update({ resultado }).eq('id_evento', idEvento);
      } else if (empresaId) {
        await svc.from('sicredi_eventos').insert({ empresa_id: empresaId, nosso_numero: soDigitos(evento?.nossoNumero) || null, movimento: String(evento?.movimento ?? '').slice(0, 40), resultado, payload: evento });
      }
    } catch { /* o log não pode derrubar a resposta */ }
  }
});
