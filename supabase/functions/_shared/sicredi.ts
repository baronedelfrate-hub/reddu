// Código compartilhado da integração Sicredi (API de Cobrança, manual v4.0).
// Usado por sicredi-cobranca (telas) e sicredi-webhook (aviso de pagamento).
//
// Segurança:
//   - Só fala com api-parceiro.sicredi.com.br (host fixo; teste usa o prefixo /sb).
//   - A chave da API, o código de acesso e os tokens ficam em sicredi_config (só service role lê);
//     nada disso é devolvido ao navegador nem escrito em log.

export const HOST_SICREDI = 'api-parceiro.sicredi.com.br';
const TEMPO_CHAMADA_MS = 15000;
const MARGEM_MS = 20000;

export class ErroSicredi extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

export type ConfigSicredi = {
  empresa_id: string;
  ambiente: 'sandbox' | 'producao';
  cooperativa: string;
  posto: string;
  codigo_beneficiario: string;
  x_api_key: string | null;
  codigo_acesso: string | null;
  tipo_cobranca: 'NORMAL' | 'HIBRIDO';
  especie_documento: string;
  multa_percentual?: number | null;
  juros_mensal_percentual?: number | null;
  access_token: string | null;
  access_expira_em: string | null;
  refresh_token: string | null;
  refresh_expira_em: string | null;
};

type Fetcher = typeof fetch;

export const baseUrl = (amb: string) => `https://${HOST_SICREDI}${amb === 'sandbox' ? '/sb' : ''}`;

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

// Mensagem da resposta de erro do Sicredi, sem repassar nada além de um texto curto.
async function mensagemDoErro(r: Response): Promise<string> {
  const t = await r.text().catch(() => '');
  try {
    const j = JSON.parse(t);
    const m = j?.message ?? j?.mensagem ?? j?.error_description ?? j?.error ?? j?.erro;
    if (typeof m === 'string' && m) return m.slice(0, 300);
    if (Array.isArray(j?.violacoes) || Array.isArray(j?.errors)) {
      return JSON.stringify(j.violacoes ?? j.errors).slice(0, 400);
    }
  } catch { /* texto puro */ }
  return t.replace(/\s+/g, ' ').slice(0, 300);
}

async function chamar(f: Fetcher, url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== HOST_SICREDI) throw new ErroSicredi(500, 'Endereço fora do Sicredi.');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TEMPO_CHAMADA_MS);
  try {
    return await f(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new ErroSicredi(504, 'O Sicredi demorou para responder. Tente de novo.');
    throw new ErroSicredi(502, 'Não foi possível falar com o Sicredi agora.');
  } finally {
    clearTimeout(t);
  }
}

type Salvar = (campos: Record<string, unknown>) => Promise<void>;

// Devolve um access_token válido: reaproveita o guardado, senão renova com o refresh_token, senão faz o login com
// usuário (código do beneficiário + cooperativa) e senha (código de acesso do Internet Banking).
export async function garantirToken(cfg: ConfigSicredi, salvar: Salvar, f: Fetcher = fetch, agora = Date.now()): Promise<string> {
  if (!cfg.x_api_key) throw new ErroSicredi(400, 'Falta a chave da API (token do portal do desenvolvedor Sicredi).');

  const valido = (iso: string | null) => !!iso && new Date(iso).getTime() - agora > MARGEM_MS;
  if (cfg.access_token && valido(cfg.access_expira_em)) return cfg.access_token;

  const cabecalho = { 'x-api-key': cfg.x_api_key, context: 'COBRANCA', 'Content-Type': 'application/x-www-form-urlencoded' };
  const url = `${baseUrl(cfg.ambiente)}/auth/openapi/token`;

  const pedir = async (corpo: URLSearchParams) => {
    const r = await chamar(f, url, { method: 'POST', headers: cabecalho, body: corpo.toString() });
    return r;
  };

  let r: Response | null = null;
  if (cfg.refresh_token && valido(cfg.refresh_expira_em)) {
    r = await pedir(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: cfg.refresh_token }));
    if (!r.ok) r = null; // refresh recusado: cai no login normal
  }
  if (!r) {
    if (!cfg.codigo_acesso) throw new ErroSicredi(400, 'Falta o código de acesso (gerado no Internet Banking: Cobrança > Código de Acesso).');
    r = await pedir(new URLSearchParams({
      grant_type: 'password',
      username: `${cfg.codigo_beneficiario}${cfg.cooperativa}`,
      password: cfg.codigo_acesso,
      scope: 'cobranca',
    }));
  }
  if (!r.ok) {
    const detalhe = await mensagemDoErro(r);
    if (r.status === 401 || r.status === 403) {
      throw new ErroSicredi(400, `O Sicredi recusou o login. Confira a chave da API, o código de acesso e se o ambiente (${cfg.ambiente === 'sandbox' ? 'teste' : 'produção'}) está certo. (${detalhe})`);
    }
    throw new ErroSicredi(502, `Falha no login do Sicredi (${r.status}): ${detalhe}`);
  }
  const d = await r.json().catch(() => null);
  if (!d?.access_token) throw new ErroSicredi(502, 'O Sicredi não devolveu o token de acesso.');

  const exp = Number(d.expires_in) > 0 ? Number(d.expires_in) : 300;
  const rexp = Number(d.refresh_expires_in) > 0 ? Number(d.refresh_expires_in) : 0;
  const campos = {
    access_token: String(d.access_token),
    access_expira_em: new Date(agora + exp * 1000).toISOString(),
    refresh_token: d.refresh_token ? String(d.refresh_token) : null,
    refresh_expira_em: d.refresh_token && rexp ? new Date(agora + rexp * 1000).toISOString() : null,
  };
  await salvar(campos);
  return campos.access_token;
}

function cabecalhosApi(cfg: ConfigSicredi, token: string, extra: Record<string, string> = {}) {
  return {
    'x-api-key': cfg.x_api_key as string,
    Authorization: `Bearer ${token}`,
    cooperativa: cfg.cooperativa,
    posto: cfg.posto,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function tratar(r: Response, acao: string): Promise<Response> {
  if (r.ok) return r;
  const detalhe = await mensagemDoErro(r);
  if (r.status === 401) throw new ErroSicredi(400, `O Sicredi recusou o acesso (${acao}). Confira a chave da API e o ambiente. (${detalhe})`);
  if (r.status === 429) throw new ErroSicredi(429, 'Muitas chamadas ao Sicredi em pouco tempo. Aguarde um instante.');
  if (r.status === 404 || r.status === 422 || r.status === 400) throw new ErroSicredi(422, `${detalhe || `O Sicredi não aceitou o pedido (${acao}).`}`);
  throw new ErroSicredi(502, `Falha do Sicredi (${acao}, ${r.status}): ${detalhe}`);
}

export type PagadorBoleto = {
  tipoPessoa: 'PESSOA_FISICA' | 'PESSOA_JURIDICA';
  documento: string; nome: string; endereco?: string; cidade?: string; uf?: string; cep?: string; email?: string; telefone?: string;
};

export type DadosBoleto = {
  seuNumero: string; valor: number; dataVencimento: string; pagador: PagadorBoleto; informativos?: string[]; mensagens?: string[];
};

export function montarBoleto(cfg: ConfigSicredi, d: DadosBoleto) {
  const p = d.pagador;
  const doc = soDigitos(p.documento);
  if (doc.length !== 11 && doc.length !== 14) throw new ErroSicredi(422, 'O CPF/CNPJ do cliente é inválido.');
  if (!(d.valor > 0)) throw new ErroSicredi(422, 'O valor do boleto precisa ser maior que zero.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.dataVencimento)) throw new ErroSicredi(422, 'Vencimento inválido.');
  const corta = (s: unknown, n: number) => String(s ?? '').trim().slice(0, n);
  const cep = soDigitos(p.cep);
  const pagador: Record<string, unknown> = {
    tipoPessoa: doc.length === 14 ? 'PESSOA_JURIDICA' : 'PESSOA_FISICA',
    documento: doc,
    nome: corta(p.nome, 200),
  };
  if (corta(p.endereco, 40)) pagador.endereco = corta(p.endereco, 40);
  if (corta(p.cidade, 40)) pagador.cidade = corta(p.cidade, 40);
  if (/^[A-Za-z]{2}$/.test(String(p.uf ?? ''))) pagador.uf = String(p.uf).toUpperCase();
  if (cep.length === 8) pagador.cep = cep;
  if (p.email && String(p.email).length <= 40) pagador.email = String(p.email);
  const tel = soDigitos(p.telefone);
  if (tel.length >= 10 && tel.length <= 11) pagador.telefone = tel;

  const corpo: Record<string, unknown> = {
    codigoBeneficiario: cfg.codigo_beneficiario,
    dataVencimento: d.dataVencimento,
    especieDocumento: cfg.especie_documento,
    pagador,
    tipoCobranca: cfg.tipo_cobranca,
    seuNumero: corta(d.seuNumero, 10),
    valor: Math.round(d.valor * 100) / 100,
  };
  const inf = (d.informativos ?? []).map((s) => corta(s, 80)).filter(Boolean).slice(0, 5);
  const men = (d.mensagens ?? []).map((s) => corta(s, 80)).filter(Boolean).slice(0, 4);
  // multa e juros padrão da empresa (sem data de início: o Sicredi começa a cobrar depois do vencimento e o boleto híbrido continua valendo)
  const multa = Number(cfg.multa_percentual);
  if (multa > 0) { corpo.tipoMulta = 'PERCENTUAL'; corpo.multa = Math.round(multa * 100) / 100; }
  const juros = Number(cfg.juros_mensal_percentual);
  if (juros > 0) { corpo.tipoJuros = 'PERCENTUAL'; corpo.tipoJurosPercentual = 'MENSAL'; corpo.juros = Math.round(juros * 100) / 100; }
  if (inf.length) corpo.informativos = inf;
  if (men.length) corpo.mensagens = men;
  return corpo;
}

export async function criarBoleto(cfg: ConfigSicredi, token: string, corpo: Record<string, unknown>, f: Fetcher = fetch) {
  const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/boletos`, {
    method: 'POST', headers: cabecalhosApi(cfg, token), body: JSON.stringify(corpo),
  }), 'emitir boleto');
  const d = await r.json().catch(() => null);
  if (!d?.nossoNumero || !d?.linhaDigitavel) throw new ErroSicredi(502, 'O Sicredi respondeu sem o número do boleto.');
  return {
    nossoNumero: String(d.nossoNumero), linhaDigitavel: String(d.linhaDigitavel),
    codigoBarras: d.codigoBarras ? String(d.codigoBarras) : null,
    qrCode: d.qrCode ? String(d.qrCode) : null, txid: d.txid ? String(d.txid) : null,
  };
}

export async function pdfBoleto(cfg: ConfigSicredi, token: string, linhaDigitavel: string, f: Fetcher = fetch): Promise<Uint8Array> {
  const linha = soDigitos(linhaDigitavel);
  if (linha.length !== 47) throw new ErroSicredi(422, 'A linha digitável deve ter 47 dígitos.');
  const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/boletos/pdf?linhaDigitavel=${linha}`, {
    method: 'GET', headers: cabecalhosApi(cfg, token),
  }), 'segunda via');
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length < 100) throw new ErroSicredi(502, 'O PDF do boleto veio vazio.');
  return buf;
}

export async function consultarBoleto(cfg: ConfigSicredi, token: string, nossoNumero: string, f: Fetcher = fetch) {
  const nn = soDigitos(nossoNumero);
  if (nn.length !== 9) throw new ErroSicredi(422, 'O nosso número deve ter 9 dígitos.');
  const q = new URLSearchParams({ codigoBeneficiario: cfg.codigo_beneficiario, nossoNumero: nn });
  const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/boletos?${q}`, {
    method: 'GET', headers: cabecalhosApi(cfg, token),
  }), 'consultar boleto');
  return await r.json().catch(() => null);
}

export async function baixarBoleto(cfg: ConfigSicredi, token: string, nossoNumero: string, f: Fetcher = fetch) {
  const nn = soDigitos(nossoNumero);
  if (nn.length !== 9) throw new ErroSicredi(422, 'O nosso número deve ter 9 dígitos.');
  await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/boletos/${nn}/baixa`, {
    method: 'PATCH', headers: cabecalhosApi(cfg, token, { codigoBeneficiario: cfg.codigo_beneficiario }), body: '{}',
  }), 'cancelar boleto');
}

// ----- contrato do webhook (aviso automático de pagamento) -----
export type ContratoWebhook = { idContrato: string | null; url: string | null; urlStatus: string | null; contratoStatus: string | null; eventos: string[] };

const lerContrato = (j: any): ContratoWebhook | null => {
  const c = Array.isArray(j) ? j[0] : (Array.isArray(j?.items) ? j.items[0] : j);
  if (!c || typeof c !== 'object' || !(c.idContrato || c.url)) return null;
  return {
    idContrato: c.idContrato ? String(c.idContrato) : null, url: c.url ? String(c.url) : null,
    urlStatus: c.urlStatus ? String(c.urlStatus) : null, contratoStatus: c.contratoStatus ? String(c.contratoStatus) : null,
    eventos: Array.isArray(c.eventos) ? c.eventos.map(String) : [],
  };
};

export async function consultarContratoWebhook(cfg: ConfigSicredi, token: string, f: Fetcher = fetch): Promise<ContratoWebhook | null> {
  const q = new URLSearchParams({ cooperativa: cfg.cooperativa, posto: cfg.posto, beneficiario: cfg.codigo_beneficiario });
  try {
    const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/webhook/contratos/?${q}`, {
      method: 'GET', headers: cabecalhosApi(cfg, token),
    }), 'consultar webhook');
    return lerContrato(await r.json().catch(() => null));
  } catch (e) {
    // ainda não existe: o Sicredi responde "Nenhum contrato encontrado" ou "Contrato não encontrado" (422 ou 404)
    if (e instanceof ErroSicredi && (e.status === 422 || e.status === 404) && /contrato.*(n[ãa]o )?(foi )?encontrad|n[ãa]o (foi )?encontrad|nenhum contrato|n[ãa]o existe/i.test(e.message)) return null;
    throw e;
  }
}

export async function criarContratoWebhook(cfg: ConfigSicredi, token: string, url: string, f: Fetcher = fetch): Promise<ContratoWebhook | null> {
  if (!/^https:\/\/[^\s]{4,250}$/.test(url)) throw new ErroSicredi(500, 'Endereço do aviso inválido (precisa ser https).');
  const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/webhook/contrato/`, {
    method: 'POST', headers: cabecalhosApi(cfg, token),
    body: JSON.stringify({
      cooperativa: cfg.cooperativa, posto: cfg.posto, codBeneficiario: cfg.codigo_beneficiario,
      eventos: ['LIQUIDACAO'], url, urlStatus: 'ATIVO', contratoStatus: 'ATIVO',
    }),
  }), 'registrar webhook');
  return lerContrato(await r.json().catch(() => null));
}

export type Liquidacao = { nossoNumero: string; valorLiquidado: number; dataPagamento: string; tipoLiquidacao: string };

// Boletos liquidados em um dia (todas as páginas). `dia` em AAAA-MM-DD.
export async function liquidadosDoDia(cfg: ConfigSicredi, token: string, dia: string, f: Fetcher = fetch): Promise<Liquidacao[]> {
  const [a, m, d] = dia.split('-');
  if (!a || !m || !d) throw new ErroSicredi(422, 'Data inválida.');
  const saida: Liquidacao[] = [];
  for (let pagina = 0; pagina < 50; pagina++) {
    const q = new URLSearchParams({ codigoBeneficiario: cfg.codigo_beneficiario, dia: `${d}/${m}/${a}`, pagina: String(pagina) });
    const r = await tratar(await chamar(f, `${baseUrl(cfg.ambiente)}/cobranca/boleto/v1/boletos/liquidados/dia?${q}`, {
      method: 'GET', headers: cabecalhosApi(cfg, token),
    }), 'consultar pagamentos');
    const j = await r.json().catch(() => null);
    for (const it of j?.items ?? []) {
      saida.push({
        nossoNumero: String(it.nossoNumero ?? ''), valorLiquidado: Number(it.valorLiquidado ?? it.valor ?? 0),
        dataPagamento: String(it.dataPagamento ?? dia), tipoLiquidacao: String(it.tipoLiquidacao ?? ''),
      });
    }
    if (!j?.hasNext) break;
  }
  return saida;
}

// Dá baixa nas cobranças abertas cujo boleto aparece como liquidado. Devolve quantas foram baixadas.
export async function baixarCobrancasPagas(
  svc: any, empresaId: string, ambiente: string, liquidacoes: Liquidacao[],
): Promise<{ baixadas: number; ids: string[] }> {
  const ids: string[] = [];
  for (const l of liquidacoes) {
    if (!/^\d{9}$/.test(l.nossoNumero) || !(l.valorLiquidado > 0)) continue;
    const forma = /PIX/i.test(l.tipoLiquidacao) ? 'pix' : 'boleto';
    const { data, error } = await svc.from('cobrancas').update({
      status: 'pago', pago_em: /^\d{4}-\d{2}-\d{2}$/.test(l.dataPagamento) ? l.dataPagamento : new Date().toISOString().slice(0, 10),
      valor_pago: Math.round(l.valorLiquidado * 100) / 100, forma_recebimento: forma, updated_at: new Date().toISOString(),
    }).eq('empresa_id', empresaId).eq('provedor', 'sicredi').eq('provedor_ambiente', ambiente)
      .eq('provedor_id', l.nossoNumero).eq('status', 'aberto').select('id');
    if (error) throw new ErroSicredi(500, 'Não foi possível gravar o pagamento.');
    for (const row of data ?? []) ids.push(row.id);
  }
  return { baixadas: ids.length, ids };
}

export async function carregarConfig(svc: any, empresaId: string): Promise<ConfigSicredi | null> {
  const { data } = await svc.from('sicredi_config').select('*').eq('empresa_id', empresaId).maybeSingle();
  return (data as ConfigSicredi) ?? null;
}

export const salvarTokens = (svc: any, empresaId: string): Salvar => async (campos) => {
  await svc.from('sicredi_config').update({ ...campos, updated_at: new Date().toISOString() }).eq('empresa_id', empresaId);
};
