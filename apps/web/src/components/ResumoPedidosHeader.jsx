import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '@/lib/customSupabaseClient';

// Resumo dos pedidos no cabeçalho de TODAS as telas: Novos · Preparo · Prontos · Agendados.
// Cada bloco só aparece se o perfil tem acesso à tela correspondente; blocos zerados ficam esmaecidos.
// Pedido novo ainda não visto: "Novos" pisca em vermelho e repete um beep curto até alguém clicar
// (ou abrir a tela de pedidos). Pedidos agendados / do Balcão pendentes não entram em "Novos" —
// têm a própria tela (mesmo critério do quadro e do menu).

const ROTA_PEDIDOS = '/dashboard/cardapio/pedidos';
const ROTA_AGENDADOS = '/dashboard/pedidos-agendados';
const ROTA_PDV = '/dashboard/pdv-rapido'; // lá já existe a faixa grande (com o próprio beep)
const STATUS_ATIVOS = ['PENDENTE', 'CONFIRMADO', 'EM_PREPARO', 'PRONTO'];

// Cada tela monta o layout de novo ao navegar; o que já foi visto precisa sobreviver a isso.
const memoria = { conhecidos: null, novos: new Set(), empresaId: null, ativoPorEmpresa: {}, ultimoBeep: 0 };

const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const diaBR = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

// O layout monta o resumo duas vezes (desktop e celular): o som é um só.
const beep = () => {
  const agora = Date.now();
  if (agora - memoria.ultimoBeep < 3000) return;
  memoria.ultimoBeep = agora;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((t, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = i ? 1180 : 880;
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.22);
      o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22);
    });
    setTimeout(() => { try { ctx.close(); } catch (e) { /* ignore */ } }, 900);
  } catch (e) { /* áudio ainda não liberado pelo navegador */ }
};

const ehAgendado = (p) => !!p.data_agendamento || p.origem === 'balcao';

// Conta o que cada bloco mostra. Exportado para teste.
export function resumirPedidos(lista, hoje = hojeBR()) {
  // Agendados = tudo que a tela Pedidos Agendados mostra: pendentes agendados/do Balcão, tanto
  // "aguardando aceite" quanto "aceitos" (esperando a hora de produzir). Ao iniciar a produção
  // o pedido passa a contar em "Preparo".
  const r = { novos: 0, preparo: 0, prontos: 0, agendados: 0, aguardandoAceite: 0, agendadosHoje: 0, idsNovos: [] };
  for (const p of lista) {
    if (p.status === 'PENDENTE') {
      if (ehAgendado(p)) {
        r.agendados += 1;
        if (!p.aceito_em) r.aguardandoAceite += 1;
        if (p.data_agendamento && diaBR(p.data_agendamento) === hoje) r.agendadosHoje += 1;
      } else { r.novos += 1; r.idsNovos.push(p.id); }
    } else if (p.status === 'CONFIRMADO' || p.status === 'EM_PREPARO') r.preparo += 1;
    else if (p.status === 'PRONTO') r.prontos += 1;
  }
  return r;
}

export default function ResumoPedidosHeader({ empresaId, podePedidos, podeAgendados, compacto = false }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [ativo, setAtivo] = useState(() => memoria.ativoPorEmpresa[empresaId] ?? false);
  const [r, setR] = useState(null);
  // O layout monta o cabeçalho do desktop e o do celular ao mesmo tempo (um escondido por CSS): cada instância
  // precisa do seu próprio canal, senão a segunda tenta assinar um canal que já existe e a página quebra.
  const idCanal = useRef(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  const [temNovoNaoVisto, setTemNovoNaoVisto] = useState(() => memoria.novos.size > 0);
  const naTelaDePedidos = location.pathname.startsWith(ROTA_PEDIDOS);
  const naPdv = location.pathname.startsWith(ROTA_PDV);
  const habilitado = !!empresaId && (podePedidos || podeAgendados) && !naPdv;

  useEffect(() => {
    if (!habilitado) return undefined;
    if (memoria.empresaId !== empresaId) {
      Object.assign(memoria, { conhecidos: null, novos: new Set(), empresaId });
      setTemNovoNaoVisto(false);
    }
    let vivo = true;
    supabase.from('empresas').select('cardapio_ativo').eq('id', empresaId).maybeSingle().then(({ data }) => {
      memoria.ativoPorEmpresa[empresaId] = !!data?.cardapio_ativo;
      if (vivo) setAtivo(!!data?.cardapio_ativo);
    });
    return () => { vivo = false; };
  }, [habilitado, empresaId]);

  const buscar = useCallback(async () => {
    const { data, error } = await supabase.from('pedidos_cardapio')
      .select('id, status, origem, data_agendamento, aceito_em')
      .eq('empresa_id', empresaId).eq('arquivado', false).in('status', STATUS_ATIVOS);
    if (error) return;
    const resumo = resumirPedidos(data || []);
    const ids = new Set(resumo.idsNovos);
    if (memoria.conhecidos !== null) {
      for (const id of ids) if (!memoria.conhecidos.has(id)) memoria.novos.add(id);
    }
    memoria.conhecidos = ids;
    memoria.novos = new Set([...memoria.novos].filter((id) => ids.has(id)));
    setTemNovoNaoVisto(memoria.novos.size > 0);
    setR(resumo);
  }, [empresaId]);

  const rodando = habilitado && ativo;
  useEffect(() => {
    if (!rodando) return undefined;
    buscar();
    const t = setInterval(buscar, 15000);
    // Tempo real é um bônus (o resumo também atualiza a cada 15 s): se falhar, nunca pode derrubar a tela.
    let canal = null;
    try {
      canal = supabase.channel(`resumo_pedidos_header_${empresaId}_${idCanal.current}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos_cardapio', filter: `empresa_id=eq.${empresaId}` }, () => buscar())
        .subscribe();
    } catch (e) { console.warn('Resumo de pedidos: tempo real indisponível', e?.message); }
    return () => { clearInterval(t); try { if (canal) supabase.removeChannel(canal); } catch (e) { /* ignore */ } };
  }, [rodando, buscar, empresaId]);

  // quem já está olhando a tela de pedidos viu os novos
  useEffect(() => {
    if (naTelaDePedidos && memoria.novos.size > 0) { memoria.novos = new Set(); setTemNovoNaoVisto(false); }
  }, [naTelaDePedidos, r]);

  // beep repetido até ver (o primeiro aviso, com toast, já é dado pelo layout na chegada)
  const alertando = temNovoNaoVisto && podePedidos && !naTelaDePedidos;
  useEffect(() => {
    if (!alertando) return undefined;
    const t = setInterval(beep, 6000);
    return () => clearInterval(t);
  }, [alertando]);

  if (!rodando || !r) return null;

  const ir = (rota, vistoNovos) => () => {
    if (vistoNovos) { memoria.novos = new Set(); setTemNovoNaoVisto(false); }
    navigate(rota);
  };

  const blocos = [];
  if (podePedidos) {
    blocos.push(
      { chave: 'novos', rotulo: 'Novos', icone: '🔔', n: r.novos, cor: 'amber', alerta: alertando, rota: ROTA_PEDIDOS, visto: true },
      { chave: 'preparo', rotulo: 'Preparo', icone: '👨‍🍳', n: r.preparo, cor: 'blue', rota: ROTA_PEDIDOS },
      { chave: 'prontos', rotulo: 'Prontos', icone: '✅', n: r.prontos, cor: 'green', rota: ROTA_PEDIDOS },
    );
  }
  if (podeAgendados) {
    blocos.push({ chave: 'agendados', rotulo: 'Agendados', icone: '📅', n: r.agendados, cor: r.aguardandoAceite > 0 ? 'amber' : 'violet', rota: ROTA_AGENDADOS, aguardando: r.aguardandoAceite, extra: [r.aguardandoAceite > 0 && `${r.aguardandoAceite} p/ aceitar`, r.agendadosHoje > 0 && `${r.agendadosHoje} hoje`].filter(Boolean).map((t) => `· ${t}`).join(' ') || null });
  }
  if (compacto && blocos.every((b) => b.n === 0 && !b.extra)) return null; // no celular só aparece quando há algo

  const CORES = {
    amber: ['bg-amber-50 border-amber-200 text-amber-800', 'bg-amber-500'],
    blue: ['bg-blue-50 border-blue-200 text-blue-800', 'bg-blue-500'],
    green: ['bg-emerald-50 border-emerald-200 text-emerald-800', 'bg-emerald-500'],
    violet: ['bg-violet-50 border-violet-200 text-violet-800', 'bg-violet-500'],
  };

  return (
    <div className="flex items-center gap-1 rounded-xl border border-gray-200 bg-gray-50 p-0.5" data-testid="resumo-pedidos" role="group" aria-label="Resumo de pedidos">
      {blocos.map((b, i) => {
        const zero = b.n === 0;
        const cls = b.alerta ? 'bg-red-50 border-red-300 text-red-700 animate-pulse' : zero ? 'bg-white border-gray-200 text-gray-400' : CORES[b.cor][0];
        const badge = b.alerta ? 'bg-red-500' : zero ? 'bg-gray-300' : CORES[b.cor][1];
        if (compacto && zero && !b.extra) return null;
        return (
          <React.Fragment key={b.chave}>
            {b.chave === 'agendados' && i > 0 && !compacto && <span className="mx-0.5 h-5 w-px bg-gray-200" aria-hidden="true" />}
            <button
              type="button" onClick={ir(b.rota, b.visto)} data-testid={`resumo-${b.chave}`}
              title={`${b.rotulo}: ${b.n}${b.extra ? ` ${b.extra}` : ''}`}
              aria-label={`${b.rotulo}: ${b.n}${b.extra ? ` ${b.extra.replace(/· /g, '')}` : ''}`}
              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-bold whitespace-nowrap transition-colors hover:brightness-95 ${cls}`}
            >
              <span aria-hidden="true">{b.icone}</span>
              {!compacto && <span>{b.rotulo}</span>}
              <span className={`rounded-full px-1.5 min-w-[1.25rem] text-center text-[11px] font-black text-white ${badge}`}>{b.n}</span>
              {b.extra && !compacto && <span className="text-[11px] font-semibold opacity-80">{b.extra}</span>}
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
}
