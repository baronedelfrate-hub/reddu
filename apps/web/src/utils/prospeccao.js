// Prospecção comercial: etapas do funil, telefone, importação de lista, horário comercial e mensagens.

export const ETAPAS = [
  { chave: 'novo', rotulo: 'Novo', cls: 'bg-gray-100 text-gray-700' },
  { chave: 'abordado', rotulo: 'Abordado', cls: 'bg-sky-100 text-sky-700' },
  { chave: 'respondeu', rotulo: 'Respondeu', cls: 'bg-indigo-100 text-indigo-700' },
  { chave: 'interessado', rotulo: 'Interessado', cls: 'bg-amber-100 text-amber-800' },
  { chave: 'catalogo_enviado', rotulo: 'Catálogo enviado', cls: 'bg-orange-100 text-orange-700' },
  { chave: 'negociacao', rotulo: 'Em negociação', cls: 'bg-purple-100 text-purple-700' },
  { chave: 'cliente', rotulo: 'Cliente', cls: 'bg-emerald-100 text-emerald-700' },
  { chave: 'sem_interesse', rotulo: 'Sem interesse', cls: 'bg-red-100 text-red-700' },
  { chave: 'nao_contatar', rotulo: 'Não contatar', cls: 'bg-rose-200 text-rose-800' },
];
export const ETAPA_POR_CHAVE = Object.fromEntries(ETAPAS.map((e) => [e.chave, e]));
const ORDEM = ['novo', 'abordado', 'respondeu', 'interessado', 'catalogo_enviado', 'negociacao', 'cliente'];
export const ETAPAS_TERMINAIS = ['sem_interesse', 'nao_contatar'];

export const TIPOS = [
  { chave: 'mercadinho', rotulo: 'Mercadinho de bairro' },
  { chave: 'mercado_condominio', rotulo: 'Mercado de condomínio' },
  { chave: 'mercado_autonomo', rotulo: 'Mercado autônomo' },
  { chave: 'minimercado', rotulo: 'Minimercado / pequeno comércio' },
  { chave: 'outro', rotulo: 'Outro' },
];

// A etapa só avança (o histórico não "volta"); saídas (sem interesse / não contatar) valem sempre.
export const etapaAvanca = (atual, nova) => {
  if (!nova || nova === atual) return atual;
  if (ETAPAS_TERMINAIS.includes(nova)) return nova;
  if (ETAPAS_TERMINAIS.includes(atual)) return atual;
  return ORDEM.indexOf(nova) > ORDEM.indexOf(atual) ? nova : atual;
};

const DDDS = new Set('11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99'.split(' '));

export const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');

// Devolve o telefone no formato 55 + DDD + número (12 ou 13 dígitos) ou null se não der para usar.
export const normalizarTelefone = (v) => {
  let d = soDigitos(v).replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (!/^55\d{10,11}$/.test(d)) return null;
  if (!DDDS.has(d.slice(2, 4))) return null;
  if (d.length === 13 && d[4] !== '9') return null; // celular com 9 dígitos começa com 9
  return d;
};

export const formatarTelefone = (t) => {
  const d = soDigitos(t).replace(/^55/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return String(t ?? '');
};

const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export const tipoDe = (texto) => {
  const t = semAcento(texto);
  if (!t) return 'mercadinho';
  if (t.includes('condominio')) return 'mercado_condominio';
  if (t.includes('autonomo')) return 'mercado_autonomo';
  if (t.includes('minimercado') || t.includes('mini') || t.includes('comercio')) return 'minimercado';
  if (t.includes('mercadinho') || t.includes('bairro')) return 'mercadinho';
  return TIPOS.some((x) => x.chave === t) ? t : 'outro';
};

const CABECALHOS = {
  nome: ['nome', 'estabelecimento', 'empresa', 'razao social', 'mercado'],
  telefone: ['telefone', 'whatsapp', 'celular', 'fone', 'contato'],
  tipo: ['tipo', 'categoria', 'segmento'],
  responsavel: ['responsavel', 'comprador', 'contato nome'],
  cidade: ['cidade', 'municipio'],
  bairro: ['bairro'],
};

const dividirLinha = (linha, sep) => {
  const out = []; let atual = ''; let aspas = false;
  for (let i = 0; i < linha.length; i += 1) {
    const ch = linha[i];
    if (ch === '"') { if (aspas && linha[i + 1] === '"') { atual += '"'; i += 1; } else aspas = !aspas; } else if (ch === sep && !aspas) { out.push(atual); atual = ''; } else atual += ch;
  }
  out.push(atual);
  return out.map((c) => c.trim());
};

// Lê uma lista colada ou de planilha (CSV com ; , ou tab). A primeira linha pode ser cabeçalho.
// Sem cabeçalho a ordem é: nome; telefone; tipo; responsável; cidade; bairro.
export function lerLista(texto, limite = 500) {
  const linhas = String(texto ?? '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (linhas.length === 0) return { validos: [], invalidos: [], repetidos: 0, truncado: false };
  const amostra = linhas[0];
  const sep = [';', '\t', ','].map((s) => [s, amostra.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const primeira = dividirLinha(linhas[0], sep).map(semAcento);
  const temCab = primeira.some((c) => Object.values(CABECALHOS).flat().includes(c));
  const ordem = ['nome', 'telefone', 'tipo', 'responsavel', 'cidade', 'bairro'];
  let idx = Object.fromEntries(ordem.map((c, i) => [c, i]));
  if (temCab) {
    idx = {};
    for (const [campo, nomes] of Object.entries(CABECALHOS)) {
      const i = primeira.findIndex((c) => nomes.includes(c));
      if (i >= 0) idx[campo] = i;
    }
  }
  const corpo = temCab ? linhas.slice(1) : linhas;
  const validos = []; const invalidos = []; const vistos = new Set(); let repetidos = 0;
  corpo.slice(0, limite).forEach((l, n) => {
    const c = dividirLinha(l, sep);
    const pega = (campo) => (idx[campo] !== undefined ? (c[idx[campo]] || '') : '');
    const nome = pega('nome').slice(0, 160);
    const telefone = normalizarTelefone(pega('telefone'));
    const linhaN = n + (temCab ? 2 : 1);
    if (!nome) { invalidos.push({ linha: linhaN, motivo: 'sem nome', texto: l }); return; }
    if (!telefone) { invalidos.push({ linha: linhaN, motivo: 'telefone inválido', texto: l }); return; }
    if (vistos.has(telefone)) { repetidos += 1; return; }
    vistos.add(telefone);
    validos.push({
      nome, telefone, tipo: tipoDe(pega('tipo')),
      responsavel: pega('responsavel').slice(0, 120) || null, cidade: pega('cidade').slice(0, 80) || null, bairro: pega('bairro').slice(0, 80) || null,
    });
  });
  return { validos, invalidos, repetidos, truncado: corpo.length > limite };
}

// Horário comercial no fuso de Brasília. config: { dias_semana: [1..5], hora_inicio: '09:00', hora_fim: '17:30' }
export function dentroDoHorario(config, agora = new Date()) {
  const dias = Array.isArray(config?.dias_semana) ? config.dias_semana : [1, 2, 3, 4, 5];
  const ini = String(config?.hora_inicio || '09:00').slice(0, 5);
  const fim = String(config?.hora_fim || '17:30').slice(0, 5);
  const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(agora);
  const get = (t) => partes.find((p) => p.type === t)?.value;
  const dia = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[get('weekday')];
  const hora = `${String(get('hour')).replace('24', '00').padStart(2, '0')}:${get('minute')}`;
  const ok = dias.includes(dia) && hora >= ini && hora <= fim;
  return { ok, dia, hora, janela: `${ini} às ${fim}` };
}

export const PRIMEIRA_MENSAGEM_PADRAO = `Olá, tudo bem?

Sou da Tô Coxinha e gostaria de apresentar uma novidade que pode ser interessante para o seu estabelecimento!

Estamos expandindo nossa linha de salgados congelados, desenvolvida especialmente para revenda em mercadinhos, mercados de condomínios e mercados autônomos.

Gostaria de conversar com o responsável pelas compras para apresentar uma oportunidade de parceria.

Quem seria a pessoa indicada para esse contato?

Se não for o momento, é só avisar que não entramos mais em contato.`;

export const CONDICOES_REVENDA_PADRAO = 'Bandejas de 300g de salgados pré-fritos e pré-assados, que o consumidor finaliza no forno ou na Air Fryer. Revenda para estabelecimentos que já possuem freezer.';
export const CONDICOES_PARCEIRO_PADRAO = 'Programa Parceiro Tô Coxinha: disponibilizamos um freezer em comodato mediante compra inicial mínima de R$ 1.800,00.';

export const montarPrimeiraMensagem = (config, prospecto) => {
  const base = (config?.primeira_mensagem || PRIMEIRA_MENSAGEM_PADRAO).trim();
  return base.replaceAll('{estabelecimento}', prospecto?.nome || 'seu estabelecimento').replaceAll('{responsavel}', (prospecto?.responsavel || '').split(' ')[0] || '');
};

export const linkWhatsApp = (telefone, texto) => `https://wa.me/${soDigitos(telefone)}${texto ? `?text=${encodeURIComponent(texto)}` : ''}`;

// Números do funil. Cada etapa conta quem a alcançou (quem está em negociação já recebeu o catálogo, por exemplo).
export function resumoFunil(prospectos) {
  const alcancou = (p, etapa) => ORDEM.indexOf(p.etapa) >= ORDEM.indexOf(etapa);
  const abordado = (p) => p.etapa !== 'novo' || !!p.ultimo_contato_em;
  return {
    total: prospectos.length,
    novos: prospectos.filter((p) => p.etapa === 'novo' && !p.ultimo_contato_em).length,
    prospectados: prospectos.filter(abordado).length,
    responderam: prospectos.filter((p) => !!p.ultima_resposta_em || alcancou(p, 'respondeu')).length,
    interessados: prospectos.filter((p) => alcancou(p, 'interessado')).length,
    catalogo: prospectos.filter((p) => alcancou(p, 'catalogo_enviado')).length,
    negociacao: prospectos.filter((p) => p.etapa === 'negociacao').length,
    clientes: prospectos.filter((p) => p.etapa === 'cliente').length,
    semInteresse: prospectos.filter((p) => p.etapa === 'sem_interesse').length,
    naoContatar: prospectos.filter((p) => p.etapa === 'nao_contatar' || p.opt_out).length,
    precisamRetorno: prospectos.filter((p) => p.precisa_retorno && !ETAPAS_TERMINAIS.includes(p.etapa) && p.etapa !== 'cliente').length,
  };
}
