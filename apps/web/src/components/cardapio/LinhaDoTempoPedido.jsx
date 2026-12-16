import React from 'react';
import MascoteCoxinha from '@/components/cardapio/MascoteCoxinha';

// Linha do tempo do pedido no cardápio digital, com o mascote em cada etapa.
// Usa os mesmos status do sistema: PENDENTE, CONFIRMADO, EM_PREPARO, PRONTO e ENTREGUE.
// Etapas que o pedido pulou aparecem como concluídas, só que sem horário.
const ETAPAS = [
  { status: 'PENDENTE', mascote: 'recebido', nome: 'Recebido', sub: 'Anotei tudo aqui!' },
  { status: 'CONFIRMADO', mascote: 'confirmado', nome: 'Confirmado', sub: 'Pedido aceito pela loja.' },
  { status: 'EM_PREPARO', mascote: 'preparando', nome: 'Em preparo', sub: 'Mão na massa, já já fica pronto.' },
  { status: 'PRONTO', mascote: 'pronto', nome: 'Pronto', sub: 'Sua sacola está pronta.' },
  { status: 'ENTREGUE', mascote: 'entregue', nome: 'Entregue', sub: 'Pedido na sua mão. Aproveite!' },
];

export default function LinhaDoTempoPedido({ status, tipoEntrega, historico = [], formatHora, cor = '#dc2626' }) {
  const atual = Math.max(0, ETAPAS.findIndex((e) => e.status === status));
  const retirada = tipoEntrega !== 'entrega';

  const horaDa = (st) => {
    const h = [...historico].reverse().find((x) => x.status === st);
    return h?.criado_em ? formatHora(h.criado_em) : null;
  };

  return (
    <ol className="list-none m-0 p-0 flex flex-col">
      <style>{`
        @keyframes mascote-pula { 0%,100% { transform: translateY(0) rotate(-1.5deg); } 50% { transform: translateY(-4px) rotate(1.5deg); } }
        .mascote-atual { animation: mascote-pula 1.1s ease-in-out infinite; transform-origin: 50% 100%; }
        @media (prefers-reduced-motion: reduce) { .mascote-atual { animation: none; } }
      `}</style>
      {ETAPAS.map((etapa, i) => {
        const feito = i < atual;
        const ativo = i === atual;
        const nome = etapa.status === 'PRONTO' ? (retirada ? 'Pronto para retirar' : 'Pronto') : etapa.nome;
        const sub = etapa.status === 'PRONTO'
          ? (retirada ? 'Sua sacola está separada no balcão.' : 'Sua sacola está pronta e já vai sair.')
          : etapa.sub;
        const hora = feito || ativo ? horaDa(etapa.status) : null;
        return (
          <li
            key={etapa.status}
            aria-current={ativo ? 'step' : undefined}
            className={`relative grid items-center gap-3 py-1 ${ativo ? 'rounded-xl px-2 -mx-2 my-1' : ''}`}
            style={{ gridTemplateColumns: '64px minmax(0, 1fr)', background: ativo ? '#fff7f0' : undefined }}
          >
            {i > 0 && <span className="absolute w-[3px] top-0 h-1/2" style={{ left: ativo ? 39 : 31, background: i <= atual ? '#16a34a' : '#e5e7eb' }} />}
            {i < ETAPAS.length - 1 && <span className="absolute w-[3px] bottom-0 h-1/2" style={{ left: ativo ? 39 : 31, background: i < atual ? '#16a34a' : '#e5e7eb' }} />}
            <div className="relative z-10 flex justify-center">
              <MascoteCoxinha
                estado={etapa.mascote}
                className={ativo ? 'mascote-atual' : ''}
                style={{
                  width: ativo ? 60 : 40,
                  height: 'auto',
                  opacity: !feito && !ativo ? 0.28 : 1,
                  filter: !feito && !ativo ? 'grayscale(1)' : undefined,
                }}
              />
            </div>
            <div className="min-w-0 leading-tight">
              <p className="text-sm font-bold" style={{ color: ativo ? cor : !feito ? '#9ca3af' : '#111827' }}>
                {feito ? '✓ ' : ''}{nome}
              </p>
              {(feito || ativo) && <p className="text-xs text-gray-500 mt-0.5">{sub}</p>}
              {hora && <p className="text-xs text-gray-400 mt-0.5 tabular-nums">{hora}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
