import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import MascoteCoxinha from '@/components/cardapio/MascoteCoxinha';

// Pesquisa de experiência na tela "Pedido enviado!": nota de 1 a 5 e comentário opcional.
// No máximo uma vez a cada 30 dias por aparelho (localStorage); nunca aparece no balcão nem no checkout.
const CARINHAS = [
  { nota: 1, emoji: '😡', rotulo: 'Péssimo' },
  { nota: 2, emoji: '🙁', rotulo: 'Ruim' },
  { nota: 3, emoji: '😐', rotulo: 'Regular' },
  { nota: 4, emoji: '🙂', rotulo: 'Bom' },
  { nota: 5, emoji: '😍', rotulo: 'Ótimo' },
];
const DIAS_ENTRE_PERGUNTAS = 30;

export default function PesquisaExperiencia({ pedidoId, empresaId, supabase }) {
  const chave = `pesquisa_exp_${empresaId || ''}`;
  const [visivel, setVisivel] = useState(false);
  const [nota, setNota] = useState(null);
  const [comentario, setComentario] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [agradecido, setAgradecido] = useState(false);

  useEffect(() => {
    if (!pedidoId || !empresaId) return;
    try {
      const ultima = Number(localStorage.getItem(chave) || 0);
      if (ultima && Date.now() - ultima < DIAS_ENTRE_PERGUNTAS * 86400000) return;
    } catch { /* sem localStorage: pergunta mesmo assim */ }
    setVisivel(true);
  }, [pedidoId, empresaId, chave]);

  const marcar = () => { try { localStorage.setItem(chave, String(Date.now())); } catch { /* ignora */ } };
  const dispensar = () => { marcar(); setVisivel(false); };

  const enviar = async () => {
    if (!nota || enviando) return;
    setEnviando(true);
    try {
      await supabase.rpc('rpc_enviar_pesquisa_cardapio', {
        p_pedido_id: pedidoId, p_nota: nota, p_comentario: comentario.trim() || null,
      });
    } catch (e) {
      console.error('Erro ao enviar a pesquisa:', e);
    } finally {
      marcar();
      setEnviando(false);
      setAgradecido(true);
    }
  };

  if (!visivel) return null;

  if (agradecido) {
    return (
      <div className="mt-5 w-full max-w-xs rounded-2xl border-2 border-amber-300 bg-white p-4 text-center shadow-sm" data-testid="pesquisa-agradecimento">
        <MascoteCoxinha estado="entregue" style={{ width: 72, height: 'auto', margin: '0 auto' }} />
        <p className="mt-1 text-base font-bold text-gray-900">Obrigado pela opinião! ❤️</p>
        <p className="text-sm text-gray-500">Ela vai direto para a nossa equipe.</p>
      </div>
    );
  }

  const baixa = nota !== null && nota <= 2;
  return (
    <div className="mt-5 w-full max-w-xs rounded-2xl border-2 border-amber-300 bg-white p-3 text-left shadow-sm" data-testid="pesquisa-experiencia">
      <div className="flex items-center gap-2">
        <MascoteCoxinha estado="confirmado" style={{ width: 44, height: 'auto', flex: 'none' }} />
        <div className="text-sm">
          <b className="text-gray-900">{baixa ? 'Que pena! O que podemos melhorar?' : 'Como foi fazer seu pedido?'}</b>
          <p className="text-xs text-gray-500">{baixa ? 'Sua opinião vai direto para a equipe.' : 'Leva 10 segundos e nos ajuda a melhorar o cardápio.'}</p>
        </div>
      </div>
      <div className="mt-3 flex gap-1" role="radiogroup" aria-label="Nota de 1 a 5">
        {CARINHAS.map((c) => (
          <button
            key={c.nota} type="button" role="radio" aria-checked={nota === c.nota}
            onClick={() => setNota(c.nota)}
            className={`flex flex-1 flex-col items-center rounded-xl border-[1.5px] py-1.5 transition ${nota === c.nota ? 'scale-105 border-amber-500 bg-amber-50 shadow' : 'border-gray-200 bg-white'}`}
            data-testid={`pesquisa-nota-${c.nota}`}
          >
            <span className="text-2xl leading-none">{c.emoji}</span>
            <span className="mt-0.5 text-[9px] text-gray-500">{c.rotulo}</span>
          </button>
        ))}
      </div>
      {nota !== null && (
        <>
          <textarea
            value={comentario} onChange={(e) => setComentario(e.target.value.slice(0, 500))}
            placeholder={baixa ? 'Conte o que aconteceu (opcional)' : 'Quer contar mais? (opcional)'}
            className="mt-2 h-16 w-full resize-none rounded-xl border border-gray-300 p-2 text-sm"
            data-testid="pesquisa-comentario"
          />
          <Button type="button" className="mt-2 w-full bg-green-600 font-bold hover:bg-green-700" onClick={enviar} disabled={enviando} data-testid="pesquisa-enviar">
            {enviando ? 'Enviando...' : 'Enviar opinião'}
          </Button>
        </>
      )}
      <button type="button" onClick={dispensar} className="mt-2 block w-full text-center text-xs text-gray-500 underline" data-testid="pesquisa-agora-nao">
        Agora não
      </button>
    </div>
  );
}
