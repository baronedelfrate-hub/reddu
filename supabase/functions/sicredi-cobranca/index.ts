// supabase/functions/sicredi-cobranca/index.ts
//
// Integração com a API de Cobrança do Sicredi (boletos), chamada pela tela de Cobranças.
// A chave da API, o código de acesso e os tokens ficam só no servidor (tabela sicredi_config, sem acesso do navegador).
//
// Segurança:
//   - Exige usuário logado e usa a empresa DELE; só mexe em cobranças dessa empresa.
//   - Salvar a configuração é só para administrador; segredos nunca voltam na resposta (só "tem/não tem").
//   - Só chama api-parceiro.sicredi.com.br (teste = prefixo /sb).
//
// Ações (body: { action, ... }):
//   status                                   -> { configurado, ambiente, cooperativa, posto, codigo_beneficiario, tem_chave, tem_codigo_acesso, tipo_cobranca, especie_documento }
//   salvar_config { ambiente, cooperativa, posto, codigo_beneficiario, x_api_key?, codigo_acesso?, tipo_cobranca?, especie_documento? }  (admin)
//   testar_conexao                           -> { ok, ambiente }
//   emitir_boleto { cobranca_id }            -> { nosso_numero, linha_digitavel }
//   segunda_via { cobranca_id }              -> { nome, base64 }  (PDF)
//   consultar { cobranca_id }                -> { situacao, ... }
//   baixar_boleto { cobranca_id }            cancela o boleto no Sicredi e a cobrança -> { ok }
//   sincronizar_pagamentos { dias? }         busca boletos pagos e dá baixa nas cobranças -> { baixadas }
//
// Deploy: precisa de "Verify JWT" LIGADO (padrão).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import {
  ErroSicredi, type ConfigSicredi, garantirToken, carregarConfig, salvarTokens, montarBoleto, criarBoleto, pdfBoleto,
  consultarBoleto, baixarBoleto, liquidadosDoDia, baixarCobrancasPagas, consultarContratoWebhook, criarContratoWebhook,
} from '../_shared/sicredi.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const ESPECIES = [
  'DUPLICATA_MERCANTIL_INDICACAO', 'DUPLICATA_SERVICO_INDICACAO', 'RECIBO', 'NOTA_DEBITO', 'NOTA_PROMISSORIA', 'OUTROS',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Data de hoje no Brasil (AAAA-MM-DD).
const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const somaDias = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const auth = req.headers.get('Authorization') ?? '';
    const jwt = auth.replace(/^Bearer\s+/i, '');
    if (!jwt) return jsonResponse({ error: 'Não autenticado.' }, 401);

    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', { global: { headers: { Authorization: auth } } });
    const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
    if (userError || !userData?.user) return jsonResponse({ error: 'Sessão inválida.' }, 401);
    const { data: usuario } = await userClient.from('usuarios').select('empresa_id, perfil').eq('id', userData.user.id).maybeSingle();
    if (!usuario?.empresa_id) return jsonResponse({ error: 'Usuário sem empresa.' }, 403);
    const empresaId: string = usuario.empresa_id;
    const ehAdmin = usuario.perfil === 'admin';

    const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '');

    // ----- status (sem segredos) -----
    if (action === 'status') {
      const cfg = await carregarConfig(svc, empresaId);
      if (!cfg) return jsonResponse({ configurado: false });
      return jsonResponse({
        configurado: true, ambiente: cfg.ambiente, cooperativa: cfg.cooperativa, posto: cfg.posto,
        codigo_beneficiario: cfg.codigo_beneficiario, tem_chave: !!cfg.x_api_key, tem_codigo_acesso: !!cfg.codigo_acesso,
        tipo_cobranca: cfg.tipo_cobranca, especie_documento: cfg.especie_documento,
        multa_percentual: cfg.multa_percentual ?? null, juros_mensal_percentual: cfg.juros_mensal_percentual ?? null,
        pronto: !!cfg.x_api_key && !!cfg.codigo_acesso,
      });
    }

    // ----- salvar configuração (só administrador) -----
    if (action === 'salvar_config') {
      if (!ehAdmin) return jsonResponse({ error: 'Só o administrador pode configurar o Sicredi.' }, 403);
      const ambiente = String(body.ambiente ?? '');
      const cooperativa = String(body.cooperativa ?? '').replace(/\D/g, '');
      const posto = String(body.posto ?? '').replace(/\D/g, '');
      const beneficiario = String(body.codigo_beneficiario ?? '').replace(/\D/g, '');
      if (!['sandbox', 'producao'].includes(ambiente)) return jsonResponse({ error: 'Escolha o ambiente (teste ou produção).' }, 400);
      if (!/^\d{4}$/.test(cooperativa)) return jsonResponse({ error: 'A cooperativa tem 4 dígitos.' }, 400);
      if (!/^\d{2}$/.test(posto)) return jsonResponse({ error: 'O posto (agência) tem 2 dígitos.' }, 400);
      if (!/^\d{5}$/.test(beneficiario)) return jsonResponse({ error: 'O código do beneficiário tem 5 dígitos.' }, 400);
      const tipo = String(body.tipo_cobranca ?? 'NORMAL');
      if (!['NORMAL', 'HIBRIDO'].includes(tipo)) return jsonResponse({ error: 'Tipo de cobrança inválido.' }, 400);
      const especie = String(body.especie_documento ?? 'DUPLICATA_MERCANTIL_INDICACAO');
      if (!ESPECIES.includes(especie)) return jsonResponse({ error: 'Espécie de documento inválida.' }, 400);

      // multa/juros: vazio = não cobra; senão número entre 0,01 e 20 (percentual)
      const percentual = (v: unknown): number | null | 'invalido' => {
        if (v === null || v === undefined || String(v).trim() === '') return null;
        const n = Number(String(v).replace(',', '.'));
        if (!Number.isFinite(n) || n < 0 || n > 20) return 'invalido';
        return n === 0 ? null : Math.round(n * 100) / 100;
      };
      const multaPct = percentual(body.multa_percentual);
      const jurosPct = percentual(body.juros_mensal_percentual);
      if (multaPct === 'invalido') return jsonResponse({ error: 'A multa deve ser um percentual entre 0 e 20.' }, 400);
      if (jurosPct === 'invalido') return jsonResponse({ error: 'Os juros devem ser um percentual ao mês entre 0 e 20.' }, 400);

      const atual = await carregarConfig(svc, empresaId);
      const chave = typeof body.x_api_key === 'string' ? body.x_api_key.trim() : '';
      const acesso = typeof body.codigo_acesso === 'string' ? body.codigo_acesso.trim() : '';
      if (chave && !/^[0-9a-fA-F-]{30,40}$/.test(chave)) return jsonResponse({ error: 'A chave da API parece inválida (é o token do portal, um código com letras, números e hifens).' }, 400);
      if (acesso.length > 64) return jsonResponse({ error: 'Código de acesso grande demais.' }, 400);

      const mudouLogin = !atual || atual.ambiente !== ambiente || atual.cooperativa !== cooperativa
        || atual.codigo_beneficiario !== beneficiario || !!chave || !!acesso;
      const linha: Record<string, unknown> = {
        empresa_id: empresaId, ambiente, cooperativa, posto, codigo_beneficiario: beneficiario,
        tipo_cobranca: tipo, especie_documento: especie, multa_percentual: multaPct, juros_mensal_percentual: jurosPct, updated_at: new Date().toISOString(),
      };
      if (chave) linha.x_api_key = chave;
      if (acesso) linha.codigo_acesso = acesso;
      if (mudouLogin) Object.assign(linha, { access_token: null, access_expira_em: null, refresh_token: null, refresh_expira_em: null });

      const { error } = await svc.from('sicredi_config').upsert(linha, { onConflict: 'empresa_id' });
      if (error) {
        if (String((error as any).code) === '23505') return jsonResponse({ error: 'Esse beneficiário já está configurado em outra empresa.' }, 409);
        console.error('[sicredi-cobranca] salvar_config:', (error as any).code);
        return jsonResponse({ error: 'Não foi possível salvar a configuração.' }, 500);
      }
      return jsonResponse({ ok: true });
    }

    // As demais ações precisam da configuração pronta.
    const cfg: ConfigSicredi | null = await carregarConfig(svc, empresaId);
    if (!cfg) return jsonResponse({ error: 'O Sicredi ainda não foi configurado. Peça ao administrador para preencher a configuração.' }, 400);
    const salvar = salvarTokens(svc, empresaId);

    if (action === 'testar_conexao') {
      await garantirToken(cfg, salvar);
      return jsonResponse({ ok: true, ambiente: cfg.ambiente });
    }

    // ----- aviso automático de pagamento (webhook): só existe em produção -----
    if (action === 'webhook_status' || action === 'registrar_webhook') {
      if (cfg.ambiente !== 'producao') return jsonResponse({ error: 'O aviso automático de pagamento só existe no ambiente de produção. No teste, use "Atualizar pagamentos".' }, 400);
      if (action === 'registrar_webhook' && !ehAdmin) return jsonResponse({ error: 'Só o administrador pode ativar o aviso automático.' }, 403);
      const token = await garantirToken(cfg, salvar);
      const urlAviso = `${url}/functions/v1/sicredi-webhook`; // montada aqui no servidor; nunca vem da tela
      let contrato = await consultarContratoWebhook(cfg, token);
      let criado = false;
      if (!contrato && action === 'registrar_webhook') {
        try { contrato = await criarContratoWebhook(cfg, token, urlAviso); criado = true; }
        catch (e) {
          if (e instanceof ErroSicredi && /já existe|existente/i.test(e.message)) contrato = await consultarContratoWebhook(cfg, token);
          else throw e;
        }
      }
      return jsonResponse({
        registrado: !!contrato, criado, url_correta: !!contrato && contrato.url === urlAviso,
        contrato_status: contrato?.contratoStatus ?? null, url_status: contrato?.urlStatus ?? null,
      });
    }

    if (action === 'sincronizar_pagamentos') {
      const dias = Math.min(Math.max(Number(body.dias) || 3, 1), 10);
      const { count } = await svc.from('cobrancas').select('id', { count: 'exact', head: true })
        .eq('empresa_id', empresaId).eq('provedor', 'sicredi').eq('provedor_ambiente', cfg.ambiente).eq('status', 'aberto');
      if (!count) return jsonResponse({ baixadas: 0, abertas: 0 });
      const token = await garantirToken(cfg, salvar);
      const hoje = hojeBR();
      let baixadas = 0;
      for (let i = 0; i < dias; i++) {
        const liq = await liquidadosDoDia(cfg, token, somaDias(hoje, -i));
        baixadas += (await baixarCobrancasPagas(svc, empresaId, cfg.ambiente, liq)).baixadas;
      }
      return jsonResponse({ baixadas, abertas: count });
    }

    // ----- ações sobre uma cobrança -----
    const cobrancaId = String(body.cobranca_id ?? '');
    if (!UUID.test(cobrancaId)) return jsonResponse({ error: 'Cobrança inválida.' }, 400);
    const { data: cob } = await svc.from('cobrancas').select('*').eq('id', cobrancaId).eq('empresa_id', empresaId).maybeSingle();
    if (!cob) return jsonResponse({ error: 'Cobrança não encontrada.' }, 404);

    if (action === 'emitir_boleto') {
      if (cob.status !== 'aberto') return jsonResponse({ error: 'Só dá para emitir boleto de uma cobrança em aberto.' }, 400);
      if (cob.provedor_id) return jsonResponse({ error: 'Essa cobrança já tem boleto emitido.' }, 409);
      if (String(cob.vencimento) < hojeBR()) return jsonResponse({ error: 'O vencimento já passou. Edite a cobrança com uma data de hoje em diante.' }, 400);
      const { data: cli } = await svc.from('clientes_cobranca').select('*').eq('id', cob.cliente_id).eq('empresa_id', empresaId).maybeSingle();
      if (!cli) return jsonResponse({ error: 'Cliente da cobrança não encontrado.' }, 404);

      const corpo = montarBoleto(cfg, {
        seuNumero: String(cob.numero), valor: Number(cob.valor), dataVencimento: String(cob.vencimento),
        mensagens: cob.descricao ? [String(cob.descricao)] : [],
        pagador: {
          tipoPessoa: String(cli.documento).length === 14 ? 'PESSOA_JURIDICA' : 'PESSOA_FISICA',
          documento: cli.documento, nome: cli.razao_social,
          endereco: [cli.logradouro, cli.numero].filter(Boolean).join(', '), cidade: cli.municipio, uf: cli.uf, cep: cli.cep,
          email: cli.email, telefone: cli.telefone,
        },
      });
      const token = await garantirToken(cfg, salvar);
      const b = await criarBoleto(cfg, token, corpo);

      const { error: upErr } = await svc.from('cobrancas').update({
        provedor: 'sicredi', provedor_ambiente: cfg.ambiente, provedor_id: b.nossoNumero, numero_documento: b.nossoNumero,
        linha_digitavel: b.linhaDigitavel, codigo_barras: b.codigoBarras, pix_copia_cola: b.qrCode, updated_at: new Date().toISOString(),
      }).eq('id', cob.id).eq('empresa_id', empresaId).is('provedor_id', null);
      if (upErr) {
        // O boleto foi criado no Sicredi mas não conseguimos gravar: cancela lá para não sobrar boleto "solto".
        console.error('[sicredi-cobranca] falha ao gravar boleto:', (upErr as any).code);
        let desfeito = false;
        try { await baixarBoleto(cfg, token, b.nossoNumero); desfeito = true; } catch { /* informado abaixo */ }
        return jsonResponse({ error: desfeito
          ? 'O boleto foi criado, mas não conseguimos gravar aqui; ele foi cancelado no Sicredi. Tente emitir de novo.'
          : `O boleto ${b.nossoNumero} foi criado no Sicredi, mas não conseguimos gravar aqui nem cancelá-lo. Anote o número e cancele no Sicredi.` }, 500);
      }
      return jsonResponse({ nosso_numero: b.nossoNumero, linha_digitavel: b.linhaDigitavel });
    }

    // as ações abaixo exigem boleto do Sicredi no mesmo ambiente configurado
    if (cob.provedor !== 'sicredi' || !cob.provedor_id) return jsonResponse({ error: 'Essa cobrança não tem boleto do Sicredi.' }, 400);
    if (cob.provedor_ambiente !== cfg.ambiente) {
      return jsonResponse({ error: `Esse boleto foi emitido no ambiente de ${cob.provedor_ambiente === 'sandbox' ? 'teste' : 'produção'}, mas a configuração atual é de ${cfg.ambiente === 'sandbox' ? 'teste' : 'produção'}.` }, 409);
    }

    if (action === 'segunda_via') {
      if (!cob.linha_digitavel) return jsonResponse({ error: 'Cobrança sem linha digitável.' }, 400);
      const token = await garantirToken(cfg, salvar);
      const pdf = await pdfBoleto(cfg, token, cob.linha_digitavel);
      let bin = '';
      for (let i = 0; i < pdf.length; i += 0x8000) bin += String.fromCharCode(...pdf.subarray(i, i + 0x8000));
      return jsonResponse({ nome: `boleto-${cob.provedor_id}.pdf`, base64: btoa(bin) });
    }

    if (action === 'consultar') {
      const token = await garantirToken(cfg, salvar);
      const d = await consultarBoleto(cfg, token, cob.provedor_id);
      return jsonResponse({
        situacao: d?.situacao ?? null, valor_nominal: d?.valorNominal ?? null, vencimento: d?.dataVencimento ?? null,
        nosso_numero: d?.nossoNumero ?? cob.provedor_id,
      });
    }

    if (action === 'baixar_boleto') {
      if (cob.status !== 'aberto') return jsonResponse({ error: 'Só dá para cancelar o boleto de uma cobrança em aberto.' }, 400);
      const token = await garantirToken(cfg, salvar);
      await baixarBoleto(cfg, token, cob.provedor_id);
      const { error } = await svc.from('cobrancas').update({ status: 'cancelado', updated_at: new Date().toISOString() })
        .eq('id', cob.id).eq('empresa_id', empresaId);
      if (error) return jsonResponse({ error: 'O boleto foi cancelado no Sicredi, mas não conseguimos cancelar a cobrança aqui. Cancele-a manualmente.' }, 500);
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: 'Ação inválida.' }, 400);
  } catch (e) {
    if (e instanceof ErroSicredi) return jsonResponse({ error: e.message }, e.status >= 500 && e.status !== 502 && e.status !== 504 ? 500 : e.status);
    console.error('[sicredi-cobranca] erro inesperado:', (e as Error)?.message);
    return jsonResponse({ error: 'Erro inesperado na integração com o Sicredi.' }, 500);
  }
});
