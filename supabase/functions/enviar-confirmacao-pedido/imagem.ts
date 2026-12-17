// Desenha a imagem do pedido (cartão com logo, itens, entrega e total) que vai pelo WhatsApp.
// satori converte o layout em SVG e resvg-wasm transforma o SVG em PNG.

import satori from 'npm:satori@0.10.14';
import { initWasm, Resvg } from 'npm:@resvg/resvg-wasm@2.6.2';

const FUSO = 'America/Sao_Paulo';
const LARGURA = 720;
const WASM_URLS = [
  ...(Deno.env.get('RESVG_WASM_URL') ? [Deno.env.get('RESVG_WASM_URL') as string] : []), // só para teste local
  'https://unpkg.com/@resvg/resvg-wasm@2.6.2/index_bg.wasm',
  'https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@2.6.2/index_bg.wasm',
];

const COR = {
  marca: '#c22a1f', marcaEscura: '#8f1d15', sol: '#f5b324', papel: '#fffdfa', tinta: '#2a1d1a',
  suave: '#7a6a65', linha: '#e6d9d2', ok: '#1f7a4a', destaque: '#fbeee9',
};

const brl = (v: unknown) => Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let wasmPronto: Promise<void> | null = null;
function iniciarWasm() {
  wasmPronto ??= (async () => {
    let ultimoErro: unknown;
    for (const url of WASM_URLS) {
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        await initWasm(await r.arrayBuffer());
        return;
      } catch (e) { ultimoErro = e; }
    }
    wasmPronto = null;
    throw new Error(`não carregou o resvg-wasm: ${ultimoErro}`);
  })();
  return wasmPronto;
}

// Fontes Barlow / Barlow Condensed (SIL OFL), baixadas uma vez por instância da função (pacotes @fontsource).
const FONTES_BASES = [
  ...(Deno.env.get('FONTES_BASE_URL') ? [Deno.env.get('FONTES_BASE_URL') as string] : []), // só para teste local
  'https://cdn.jsdelivr.net/npm',
  'https://unpkg.com',
];
const FONTES = [
  { name: 'Barlow', pacote: '@fontsource/barlow@5.3.1', arquivo: 'barlow-latin-400-normal.woff', weight: 400 as const },
  { name: 'Barlow', pacote: '@fontsource/barlow@5.3.1', arquivo: 'barlow-latin-600-normal.woff', weight: 600 as const },
  { name: 'Barlow Condensed', pacote: '@fontsource/barlow-condensed@5.3.1', arquivo: 'barlow-condensed-latin-600-normal.woff', weight: 600 as const },
  { name: 'Barlow Condensed', pacote: '@fontsource/barlow-condensed@5.3.1', arquivo: 'barlow-condensed-latin-700-normal.woff', weight: 700 as const },
];

let fontesProntas: Promise<{ name: string; data: ArrayBuffer; weight: 400 | 600 | 700; style: 'normal' }[]> | null = null;
function carregarFontes() {
  fontesProntas ??= Promise.all(FONTES.map(async (f) => {
    let ultimoErro: unknown;
    for (const base of FONTES_BASES) {
      try {
        const r = await fetch(`${base}/${f.pacote}/files/${f.arquivo}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return { name: f.name, data: await r.arrayBuffer(), weight: f.weight, style: 'normal' as const };
      } catch (e) { ultimoErro = e; }
    }
    throw new Error(`não carregou a fonte ${f.arquivo}: ${ultimoErro}`);
  })).catch((e) => { fontesProntas = null; throw e; });
  return fontesProntas;
}

// deno-lint-ignore no-explicit-any
const h = (type: string, style: Record<string, any>, children?: any, extra: Record<string, any> = {}) => ({
  type,
  props: { style: { display: 'flex', ...style }, ...extra, children },
});
const txt = (t: string, style: Record<string, unknown> = {}) => h('div', style, t);

function dataExtenso(iso: string) {
  const d = new Date(iso);
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: FUSO });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: FUSO });
  return `${data} às ${hora}`;
}

// Mesma regra de endereço da mensagem de texto: o número da casa logo depois da rua.
export function ajustarEndereco(endereco: unknown) {
  const e = String(endereco ?? '').trim();
  const m = e.match(/^(.*),\s*(\d{1,5}[A-Za-z]?|s\/?n)(?:\s+-\s+(.+))?$/i);
  if (!m) return e;
  const [, bruto, numero, complemento] = m;
  const esc = numero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const principal = bruto.replace(new RegExp(`,\\s*${esc}$`, 'i'), '');
  let corpoEnd: string;
  if (new RegExp(`^[^,]+,\\s*${esc}(?!\\d)`, 'i').test(principal)) {
    corpoEnd = principal;
  } else {
    const i = principal.search(/\s?-\s|,/);
    corpoEnd = i > 0 ? `${principal.slice(0, i)}, ${numero}${principal.slice(i)}` : `${principal}, ${numero}`;
  }
  return complemento ? `${corpoEnd} - ${complemento}` : corpoEnd;
}

// deno-lint-ignore no-explicit-any
function agruparItens(itens: any[]) {
  const nome = (i: any) => String(i.nome_item ?? '').toUpperCase();
  const grupos: Record<string, { header: any; sabores: any[] }> = {};
  const linhas: { qtd: number; nome: string; total: number; sabores: string[] }[] = [];
  for (const item of itens) {
    if (item.combo_grupo_id) {
      const g = (grupos[item.combo_grupo_id] ??= { header: null, sabores: [] });
      if (item.produto_id === null) g.header = item; else g.sabores.push(item);
    } else {
      linhas.push({ qtd: item.quantidade, nome: nome(item), total: Number(item.subtotal ?? 0), sabores: [] });
    }
  }
  for (const g of Object.values(grupos)) {
    if (!g.header) continue;
    linhas.push({
      qtd: g.header.quantidade,
      nome: nome(g.header),
      total: Number(g.header.subtotal ?? 0) + g.sabores.reduce((a, x) => a + Number(x.subtotal ?? 0), 0),
      sabores: g.sabores.map((x) => `${x.quantidade} - ${nome(x)}`),
    });
  }
  return linhas;
}

export type DadosImagem = {
  tipo: 'recebido' | 'confirmado';
  empresaNome: string;
  logoDataUri: string | null;
  // deno-lint-ignore no-explicit-any
  pedido: any;
  // deno-lint-ignore no-explicit-any
  itens: any[];
};

function montarCartao(d: DadosImagem) {
  const { pedido, itens } = d;
  const confirmado = d.tipo === 'confirmado';
  const entrega = pedido.tipo_entrega === 'entrega';
  const taxa = Number(pedido.taxa_entrega ?? 0);
  const desconto = Number(pedido.desconto_aplicado ?? 0);
  const total = Number(pedido.total ?? 0);
  const subtotal = total + desconto - (entrega ? taxa : 0);
  const pagoOnline = !!pedido.forma_pagamento_online && pedido.status_pagamento === 'pago';
  const endereco = ajustarEndereco(pedido.endereco_entrega);
  const linhas = agruparItens(itens);

  const rotulo = (t: string) => txt(t, { fontSize: 18, letterSpacing: 1.6, textTransform: 'uppercase', color: COR.suave, fontWeight: 600, marginBottom: 6 });

  const cabecalho = h('div', {
    alignItems: 'center', gap: 20, padding: '26px 32px 24px', background: COR.marca, borderBottom: `7px solid ${COR.sol}`,
  }, [
    d.logoDataUri
      ? h('img', { width: 96, height: 96, borderRadius: 48, border: '4px solid #fff' }, undefined, { src: d.logoDataUri, width: 96, height: 96 })
      : h('div', { width: 96, height: 96, borderRadius: 48, background: COR.sol }),
    h('div', { flexDirection: 'column', flexGrow: 1 }, [
      txt(`${d.empresaNome} · ${confirmado ? 'Confirmado' : 'Recebido'}`, { fontSize: 20, letterSpacing: 2, textTransform: 'uppercase', color: '#ffe2dc', fontWeight: 600 }),
      txt(`Pedido #${pedido.numero_pedido}`, { fontFamily: 'Barlow Condensed', fontWeight: 700, fontSize: 56, color: '#fff', lineHeight: 1.05 }),
    ]),
    h('div', { background: '#fff', color: confirmado ? COR.ok : COR.marcaEscura, padding: '8px 18px', borderRadius: 30, fontSize: 20, fontWeight: 600, letterSpacing: 1.4, textTransform: 'uppercase' }, confirmado ? 'Confirmado' : 'Recebido'),
  ]);

  const blocos = [];
  if (pedido.cliente_nome) {
    blocos.push(h('div', { alignItems: 'baseline', gap: 12 }, [
      txt('Cliente', { fontSize: 18, letterSpacing: 1.6, textTransform: 'uppercase', color: COR.suave, fontWeight: 600 }),
      txt(String(pedido.cliente_nome), { fontSize: 30, fontWeight: 600 }),
    ]));
  }
  if (pedido.data_agendamento) {
    blocos.push(h('div', { flexDirection: 'column', background: COR.destaque, borderRadius: 14, padding: '16px 22px' }, [
      txt(entrega ? 'Entrega' : 'Retirada', { fontSize: 18, letterSpacing: 1.6, textTransform: 'uppercase', color: COR.marcaEscura, fontWeight: 600 }),
      txt(dataExtenso(pedido.data_agendamento), { fontFamily: 'Barlow Condensed', fontWeight: 700, fontSize: 42 }),
    ]));
  }
  blocos.push(h('div', { flexDirection: 'column' }, [
    rotulo('Itens'),
    ...linhas.map((l) => h('div', { flexDirection: 'column', padding: '10px 0', borderBottom: `2px dashed ${COR.linha}` }, [
      h('div', { alignItems: 'baseline', gap: 12 }, [
        txt(`${l.qtd}x`, { fontFamily: 'Barlow Condensed', fontWeight: 700, fontSize: 34, color: COR.marca, width: 64 }),
        txt(l.nome, { fontSize: 28, flexGrow: 1, flexShrink: 1 }),
        txt(brl(l.total), { fontSize: 28, fontWeight: 600 }),
      ]),
      ...(l.sabores.length ? [h('div', { flexDirection: 'column', marginLeft: 76, marginTop: 4 }, l.sabores.map((s) => txt(s, { fontSize: 24, color: COR.suave, lineHeight: 1.35 })))] : []),
    ])),
  ]));
  blocos.push(entrega
    ? h('div', { flexDirection: 'column', gap: 4 }, [
      rotulo('Delivery'),
      txt(taxa > 0 ? `Taxa de ${brl(taxa)}` : 'Taxa grátis', { fontSize: 28 }),
      ...(endereco ? [txt(endereco, { fontSize: 25, color: COR.suave, lineHeight: 1.35 })] : []),
    ])
    : h('div', { flexDirection: 'column' }, [rotulo('Retirada'), txt('Retirada na loja', { fontSize: 28 })]));

  const linhaTotal = (rot: string, val: string, estilo: Record<string, unknown> = {}) =>
    h('div', { justifyContent: 'space-between', fontSize: 26, ...estilo }, [txt(rot), txt(val)]);
  const totais = [linhaTotal('Subtotal', brl(subtotal))];
  if (entrega) totais.push(linhaTotal('Entrega', taxa > 0 ? brl(taxa) : 'Grátis'));
  if (desconto > 0) totais.push(linhaTotal('Desconto', `- ${brl(desconto)}`, { color: COR.ok, fontWeight: 600 }));
  totais.push(h('div', { justifyContent: 'space-between', alignItems: 'baseline', marginTop: 6 }, [
    txt(pagoOnline ? 'Pago online' : 'Valor a pagar', { fontFamily: 'Barlow Condensed', fontWeight: 700, fontSize: 44, color: pagoOnline ? COR.ok : COR.tinta }),
    txt(brl(total), { fontFamily: 'Barlow Condensed', fontWeight: 700, fontSize: 52, color: pagoOnline ? COR.ok : COR.marca }),
  ]));
  if (!pagoOnline && pedido.pagamento_entrega_tipo === 'dinheiro' && Number(pedido.troco_para) > 0) {
    totais.push(linhaTotal('Troco para', brl(pedido.troco_para), { color: COR.suave }));
  }
  blocos.push(h('div', { flexDirection: 'column', gap: 6, borderTop: `4px solid ${COR.tinta}`, paddingTop: 14 }, totais));

  return h('div', { flexDirection: 'column', width: LARGURA, background: COR.papel, color: COR.tinta, fontFamily: 'Barlow' }, [
    cabecalho,
    h('div', { flexDirection: 'column', gap: 22, padding: '26px 32px 12px' }, blocos),
    txt(confirmado ? 'Obrigado pela preferência!' : 'Aguarde a confirmação da nossa equipe', { alignSelf: 'center', fontSize: 22, color: COR.suave, padding: '8px 0 26px' }),
  ]);
}

export async function gerarImagemPedido(dados: DadosImagem): Promise<Uint8Array> {
  const [fontes] = await Promise.all([carregarFontes(), iniciarWasm()]);
  // Sem altura fixa: o satori calcula pela quantidade de itens.
  const svg = await satori(montarCartao(dados) as never, { width: LARGURA, fonts: fontes });
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: LARGURA } });
  return resvg.render().asPng();
}
